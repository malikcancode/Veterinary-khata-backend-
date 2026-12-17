import type { Request, Response } from "express";
import { Expense } from "../models/Expense.js";
import { MilkRecord } from "../models/MilkRecord.js";
import { getSettings, type FarmSettings } from "../services/settings.service.js";
import { addDays, formatDay, todayInZone } from "../utils/dates.js";
import { badRequest, notFound } from "../utils/http-error.js";
import { parsePaging } from "../utils/pagination.js";
import { toApi } from "../utils/serialize.js";

/**
 * Income & expenses. Income is not typed in: it is the milk already recorded
 * in the Milk module times the sale price per litre in effect on that day.
 */

type PricePoint = { from: Date; price: number };

const money = (n: number) => Math.round(n * 100) / 100;

function priceHistory(settings: FarmSettings): PricePoint[] {
  return [...((settings.milkPrices ?? []) as PricePoint[])]
    .map((p) => ({ from: new Date(p.from), price: p.price }))
    .sort((a, b) => a.from.getTime() - b.from.getTime());
}

/**
 * Price on a day: the latest entry starting on or before it. Days before the
 * first entry use the first price, so milk recorded before a price was ever
 * set still counts as income.
 */
function priceOn(prices: PricePoint[], day: Date): number {
  if (!prices.length) return 0;
  let price = prices[0]!.price;
  for (const p of prices) {
    if (p.from.getTime() <= day.getTime()) price = p.price;
    else break;
  }
  return price;
}

function monthKey(day: Date) {
  return formatDay(day).slice(0, 7); // YYYY-MM
}

/** GET /finance/summary — totals, chart series and costs by category. */
export async function financeSummary(_req: Request, res: Response) {
  const q = res.locals.query as { from?: Date; to?: Date; group?: "day" | "month" };
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  const to = q.to ?? today;
  const from = q.from ?? addDays(to, -29);
  if (from > to) throw badRequest("`from` must be before `to`");
  const spanDays = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  if (spanDays > 1100) throw badRequest("Choose a period of 3 years or less");
  // Long periods read better month by month.
  const group = q.group ?? (spanDays > 62 ? "month" : "day");
  const range = { $gte: from, $lte: to };

  const [milkDaily, expenseDaily, byCategory] = await Promise.all([
    MilkRecord.aggregate<{ _id: Date; litres: number }>([
      { $match: { date: range } },
      { $group: { _id: "$date", litres: { $sum: "$total" } } },
    ]),
    Expense.aggregate<{ _id: Date; total: number }>([
      { $match: { date: range } },
      { $group: { _id: "$date", total: { $sum: "$amount" } } },
    ]),
    Expense.aggregate<{ _id: string; total: number; count: number }>([
      { $match: { date: range } },
      { $group: { _id: "$category", total: { $sum: "$amount" }, count: { $sum: 1 } } },
      { $sort: { total: -1 } },
    ]),
  ]);

  const prices = priceHistory(settings);
  const litresByDay = new Map(milkDaily.map((d) => [formatDay(d._id), d.litres]));
  const costByDay = new Map(expenseDaily.map((d) => [formatDay(d._id), d.total]));

  // Walk every day so the chart has a continuous axis.
  type Bucket = { date: string; litres: number; income: number; expenses: number };
  const buckets = new Map<string, Bucket>();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const key = group === "month" ? monthKey(d) : formatDay(d);
    const bucket =
      buckets.get(key) ??
      { date: group === "month" ? `${key}-01` : key, litres: 0, income: 0, expenses: 0 };
    const litres = litresByDay.get(formatDay(d)) ?? 0;
    bucket.litres += litres;
    bucket.income += litres * priceOn(prices, d);
    bucket.expenses += costByDay.get(formatDay(d)) ?? 0;
    buckets.set(key, bucket);
  }
  const series = [...buckets.values()].map((b) => ({
    date: b.date,
    litres: money(b.litres),
    income: money(b.income),
    expenses: money(b.expenses),
    profit: money(b.income - b.expenses),
  }));

  const totals = series.reduce(
    (t, b) => ({
      litres: t.litres + b.litres,
      income: t.income + b.income,
      expenses: t.expenses + b.expenses,
    }),
    { litres: 0, income: 0, expenses: 0 },
  );

  res.json({
    from: formatDay(from),
    to: formatDay(to),
    group,
    price: prices.length ? priceOn(prices, today) : null,
    prices: prices.map((p) => ({ from: formatDay(p.from), price: p.price })),
    totals: {
      litres: money(totals.litres),
      income: money(totals.income),
      expenses: money(totals.expenses),
      profit: money(totals.income - totals.expenses),
    },
    series,
    byCategory: byCategory.map((c) => ({
      category: c._id,
      total: money(c.total),
      count: c.count,
    })),
  });
}

/** PUT /finance/milk-price — sets the price per litre from a day onward. */
export async function setMilkPrice(req: Request, res: Response) {
  const { price, from } = req.body as { price: number; from?: Date };
  const settings = await getSettings();
  const start = from ?? todayInZone(settings.timezone);
  // One entry per start day: setting the same day again replaces it.
  const kept = priceHistory(settings).filter(
    (p) => p.from.getTime() !== start.getTime(),
  );
  settings.set("milkPrices", [...kept, { from: start, price }]);
  await settings.save();
  res.json({
    price: priceOn(priceHistory(settings), todayInZone(settings.timezone)),
    prices: priceHistory(settings).map((p) => ({ from: formatDay(p.from), price: p.price })),
  });
}

/* ---- expenses ---- */

export async function listExpenses(_req: Request, res: Response) {
  const q = res.locals.query as {
    from?: Date;
    to?: Date;
    category?: string;
    page?: number;
    limit?: number;
  };
  const { page, limit, skip } = parsePaging(q, 500);
  const filter: Record<string, unknown> = {};
  if (q.from || q.to) {
    filter.date = {
      ...(q.from ? { $gte: q.from } : {}),
      ...(q.to ? { $lte: q.to } : {}),
    };
  }
  if (q.category) filter.category = q.category;
  const [items, total, sum] = await Promise.all([
    Expense.find(filter).sort({ date: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
    Expense.countDocuments(filter),
    Expense.aggregate<{ total: number }>([
      { $match: filter },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
  ]);
  res.json({ items: toApi(items), total, page, limit, sum: money(sum[0]?.total ?? 0) });
}

export async function createExpense(req: Request, res: Response) {
  const { clientId, ...data } = req.body as {
    clientId?: string;
    date: Date;
    category: string;
    amount: number;
    notes?: string;
  };
  // An offline entry replayed twice must not be saved twice.
  if (clientId) {
    const existing = await Expense.findOne({ clientId }).lean();
    if (existing) return res.status(200).json({ record: toApi(existing) });
  }
  const record = await Expense.create({ ...data, clientId });
  res.status(201).json({ record: toApi(record) });
}

export async function updateExpense(req: Request, res: Response) {
  const record = await Expense.findById(req.params.id);
  if (!record) throw notFound("Expense not found");
  record.set(req.body as Record<string, unknown>);
  await record.save();
  res.json({ record: toApi(record) });
}

export async function deleteExpense(req: Request, res: Response) {
  const record = await Expense.findById(req.params.id);
  if (!record) throw notFound("Expense not found");
  await record.deleteOne();
  res.status(204).end();
}
