import type { Request, Response } from "express";
import { Types } from "mongoose";
import { Animal } from "../models/Animal.js";
import { MilkRecord } from "../models/MilkRecord.js";
import { evaluateDrop } from "../services/milk.service.js";
import { getSettings, ruleFor, type FarmSettings } from "../services/settings.service.js";
import { addDays, formatDay, todayInZone, toDay } from "../utils/dates.js";
import { badRequest, notFound } from "../utils/http-error.js";
import { parsePaging } from "../utils/pagination.js";
import { toApi } from "../utils/serialize.js";

type Entry = { animal: string; morning?: number; evening?: number; notes?: string };

async function upsertEntry(date: Date, entry: Entry, settings: FarmSettings, clientId?: string) {
  const animal = await Animal.findById(entry.animal).select("tag name species gender status");
  if (!animal) throw badRequest("Selected animal was not found");
  if (animal.gender !== "female") throw badRequest(`Tag ${animal.tag} is male; milk is recorded for females`);
  if (!ruleFor(settings, animal.species).milkTracking) {
    throw badRequest(`Milk tracking is off for ${animal.species} in Settings`);
  }
  let record = await MilkRecord.findOne({ animal: animal._id, date });
  if (!record) record = new MilkRecord({ animal: animal._id, date, clientId });
  if (entry.morning !== undefined) record.morning = entry.morning;
  if (entry.evening !== undefined) record.evening = entry.evening;
  if (entry.notes !== undefined) record.notes = entry.notes;
  await record.save();
  const dropAlert = await evaluateDrop(record, animal, settings);
  return { record, dropAlert };
}

export async function upsertMilk(req: Request, res: Response) {
  const { date, clientId, ...entry } = req.body as Entry & { date: Date; clientId?: string };
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  if (date > addDays(today, 1)) throw badRequest("Milk cannot be recorded for a future date");
  const { record, dropAlert } = await upsertEntry(date, entry, settings, clientId);
  res.json({ record: toApi(record), dropAlert: dropAlert ?? null });
}

export async function bulkMilk(req: Request, res: Response) {
  const { date, entries } = req.body as { date: Date; entries: Entry[] };
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  if (date > addDays(today, 1)) throw badRequest("Milk cannot be recorded for a future date");
  const results = [];
  for (const entry of entries) {
    const { record, dropAlert } = await upsertEntry(date, entry, settings);
    results.push({ record: toApi(record), dropAlert: dropAlert ?? null });
  }
  res.json({ results });
}

export async function listMilk(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>;
  const { page, limit, skip } = parsePaging(q, 1000);
  const filter: Record<string, unknown> = {};
  if (q.animal) filter.animal = q.animal;
  if (q.date) filter.date = toDay(q.date);
  else if (q.from || q.to) {
    filter.date = {
      ...(q.from ? { $gte: toDay(q.from) } : {}),
      ...(q.to ? { $lte: toDay(q.to) } : {}),
    };
  }
  const [items, total] = await Promise.all([
    MilkRecord.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("animal", "tag name species")
      .lean(),
    MilkRecord.countDocuments(filter),
  ]);
  res.json({ items: toApi(items), total, page, limit });
}

export async function deleteMilk(req: Request, res: Response) {
  const record = await MilkRecord.findById(req.params.id);
  if (!record) throw notFound("Milk record not found");
  await record.deleteOne();
  res.status(204).end();
}

export async function milkStats(_req: Request, res: Response) {
  const q = res.locals.query as { from?: Date; to?: Date; animal?: string };
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  const to = q.to ?? today;
  const from = q.from ?? addDays(to, -13);
  if (from > to) throw badRequest("`from` must be before `to`");
  const match: Record<string, unknown> = { date: { $gte: from, $lte: to } };
  if (q.animal) match.animal = new Types.ObjectId(q.animal);

  const [daily, perAnimal, todayAgg, yesterdayAgg, alerts] = await Promise.all([
    MilkRecord.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$date",
          morning: { $sum: "$morning" },
          evening: { $sum: "$evening" },
          total: { $sum: "$total" },
          animals: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    MilkRecord.aggregate([
      { $match: match },
      { $group: { _id: "$animal", total: { $sum: "$total" }, days: { $sum: 1 } } },
      { $sort: { total: -1 } },
      { $limit: 50 },
      { $lookup: { from: "animals", localField: "_id", foreignField: "_id", as: "animal" } },
      { $unwind: "$animal" },
      { $project: { total: 1, days: 1, "animal._id": 1, "animal.tag": 1, "animal.name": 1 } },
    ]),
    MilkRecord.aggregate([{ $match: { date: today } }, { $group: { _id: null, total: { $sum: "$total" }, animals: { $sum: 1 } } }]),
    MilkRecord.aggregate([{ $match: { date: addDays(today, -1) } }, { $group: { _id: null, total: { $sum: "$total" } } }]),
    MilkRecord.find({ "dropAlert.percent": { $gt: 0 }, date: { $gte: addDays(today, -7) } })
      .sort({ date: -1 })
      .populate("animal", "tag name species")
      .limit(50)
      .lean(),
  ]);

  // Fill missing days with zeros so charts have a continuous axis.
  const byDay = new Map(daily.map((d) => [formatDay(d._id as Date), d]));
  const series = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const row = byDay.get(formatDay(d));
    series.push({
      date: formatDay(d),
      morning: round(row?.morning ?? 0),
      evening: round(row?.evening ?? 0),
      total: round(row?.total ?? 0),
      animals: row?.animals ?? 0,
    });
  }
  const todayTotal = round(todayAgg[0]?.total ?? 0);
  const yesterdayTotal = round(yesterdayAgg[0]?.total ?? 0);
  // Only the latest alert per animal is relevant.
  const seen = new Set<string>();
  const latestAlerts = alerts.filter((a) => {
    const key = String((a.animal as { _id: unknown } | null)?._id ?? a.animal);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  res.json({
    from: formatDay(from),
    to: formatDay(to),
    series,
    perAnimal: toApi<Array<{ total: number; days: number; animal: unknown }>>(perAnimal).map((r) => ({
      animal: r.animal,
      total: round(r.total),
      days: r.days,
      average: r.days ? round(r.total / r.days) : 0,
    })),
    today: { total: todayTotal, animals: todayAgg[0]?.animals ?? 0 },
    yesterday: { total: yesterdayTotal },
    changePercent: yesterdayTotal > 0 ? Math.round(((todayTotal - yesterdayTotal) / yesterdayTotal) * 100) : null,
    rangeTotal: round(series.reduce((s, d) => s + d.total, 0)),
    alerts: toApi(latestAlerts),
  });
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}
