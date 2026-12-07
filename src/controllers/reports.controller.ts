import type { Request, Response } from "express";
import type { Types } from "mongoose";
import { Animal } from "../models/Animal.js";
import { BreedingRecord } from "../models/BreedingRecord.js";
import { HEALTH_TYPES, SPECIES } from "../models/constants.js";
import { HealthRecord } from "../models/HealthRecord.js";
import { MilkRecord } from "../models/MilkRecord.js";
import { Reminder } from "../models/Reminder.js";
import { getSettings } from "../services/settings.service.js";
import { toCsv } from "../utils/csv.js";
import { addDays, diffDays, formatDay, todayInZone, toDay } from "../utils/dates.js";
import { badRequest } from "../utils/http-error.js";

/** Thresholds used by the breeding and medical reports. */
export const REPORT_RULES = {
  repeatBreederInseminations: 3,
  openDays: 60,
  dueSoonDays: 30,
  vaccinationGapDays: 365,
  dewormingGapDays: 120,
} as const;

type AnimalRef = { id: string; tag: string; name: string; species: string };
type Lean = Record<string, unknown> & { _id: Types.ObjectId };

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function ref(a: unknown): AnimalRef | null {
  const x = a as (Lean & { tag?: string; name?: string; species?: string }) | null;
  if (!x || !x._id) return null;
  return { id: String(x._id), tag: x.tag ?? "", name: x.name ?? "", species: x.species ?? "" };
}

const label = (a: AnimalRef | null) => (a ? [a.tag, a.name].filter(Boolean).join(" ") : "");

async function readRange(req: Request) {
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  const q = req.query as Record<string, string | undefined>;
  let from: Date;
  let to: Date;
  try {
    from = q.from ? toDay(q.from) : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    to = q.to ? toDay(q.to) : today;
  } catch {
    throw badRequest("Invalid date range");
  }
  if (to < from) throw badRequest("The end date is before the start date");
  if (diffDays(to, from) > 366 * 3) throw badRequest("Pick a range of three years or less");
  const days = diffDays(to, from) + 1;
  return { from, to, today, days, span: { $gte: from, $lte: to }, csv: q.format === "csv" };
}

function sendCsv(res: Response, name: string, from: Date, to: Date, headers: string[], rows: unknown[][]) {
  const file = `${name}-${formatDay(from)}-to-${formatDay(to)}.csv`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${file}"`);
  res.send(toCsv(headers, rows as never));
}

/* ------------------------------------------------------------ breeding state */

type BreedRec = {
  type: string;
  date: Date;
  pregnancyResult?: string;
  expectedBirthDate?: Date;
  pregnancyCheckDate?: Date;
  offspringCount?: number;
};

export type BreedingState = {
  status: "open" | "inseminated" | "pregnant";
  expectedBirth: Date | null;
  checkDate: Date | null;
  inseminatedOn: Date | null;
  failedInseminations: number;
  lastEvent: { type: string; date: Date } | null;
};

/** Walks an animal's breeding records (oldest first) to its current state. */
function breedingState(records: BreedRec[]): BreedingState {
  const s: BreedingState = {
    status: "open",
    expectedBirth: null,
    checkDate: null,
    inseminatedOn: null,
    failedInseminations: 0,
    lastEvent: null,
  };
  let pendingInseminations = 0;
  for (const r of records) {
    s.lastEvent = { type: r.type, date: r.date };
    if (r.type === "insemination") {
      s.status = "inseminated";
      s.inseminatedOn = r.date;
      s.expectedBirth = r.expectedBirthDate ?? null;
      s.checkDate = r.pregnancyCheckDate ?? null;
      pendingInseminations += 1;
    } else if (r.type === "pregnancy_check") {
      if (r.pregnancyResult === "pregnant") {
        s.status = "pregnant";
        s.expectedBirth = r.expectedBirthDate ?? s.expectedBirth;
        pendingInseminations = 0;
        s.failedInseminations = 0;
      } else if (r.pregnancyResult === "not_pregnant") {
        s.status = "open";
        s.failedInseminations += pendingInseminations;
        pendingInseminations = 0;
        s.expectedBirth = null;
      }
    } else if (r.type === "birth") {
      s.status = "open";
      s.expectedBirth = null;
      s.checkDate = null;
      s.failedInseminations = 0;
      pendingInseminations = 0;
    } else if (r.type === "heat" && s.status === "inseminated") {
      // A heat after insemination means it did not take.
      s.status = "open";
      s.failedInseminations += pendingInseminations;
      pendingInseminations = 0;
      s.expectedBirth = null;
    }
  }
  return s;
}

async function statesFor(animalIds: Types.ObjectId[]) {
  const records = await BreedingRecord.find({ animal: { $in: animalIds } })
    .sort({ date: 1, createdAt: 1 })
    .select("animal type date pregnancyResult expectedBirthDate pregnancyCheckDate offspringCount")
    .lean();
  const byAnimal = new Map<string, BreedRec[]>();
  for (const r of records) {
    const key = String(r.animal);
    const list = byAnimal.get(key) ?? [];
    list.push(r as unknown as BreedRec);
    byAnimal.set(key, list);
  }
  const states = new Map<string, BreedingState>();
  for (const id of animalIds) states.set(String(id), breedingState(byAnimal.get(String(id)) ?? []));
  return states;
}

/* ------------------------------------------------------- period (daily/monthly) */

export async function periodReport(req: Request, res: Response) {
  const r = await readRange(req);
  const prevTo = addDays(r.from, -1);
  const prevFrom = addDays(r.from, -r.days);
  const populate = "tag name species";

  const [milkDays, milkAnimals, prevMilk, health, breeding, added, left, active, reminders] = await Promise.all([
    MilkRecord.aggregate<{ _id: Date; morning: number; evening: number; total: number; animals: number }>([
      { $match: { date: r.span } },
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
    MilkRecord.aggregate<{ _id: Types.ObjectId; total: number; morning: number; evening: number; days: number; drops: number; a: Lean }>([
      { $match: { date: r.span } },
      {
        $group: {
          _id: "$animal",
          total: { $sum: "$total" },
          morning: { $sum: "$morning" },
          evening: { $sum: "$evening" },
          days: { $sum: 1 },
          drops: { $sum: { $cond: [{ $gt: ["$dropAlert.percent", 0] }, 1, 0] } },
        },
      },
      { $sort: { total: -1 } },
      { $lookup: { from: Animal.collection.name, localField: "_id", foreignField: "_id", as: "a" } },
      { $unwind: "$a" },
    ]),
    MilkRecord.aggregate<{ total: number }>([
      { $match: { date: { $gte: prevFrom, $lte: prevTo } } },
      { $group: { _id: null, total: { $sum: "$total" } } },
    ]),
    HealthRecord.find({ date: r.span }).sort({ date: -1 }).populate("animal", populate).lean(),
    BreedingRecord.find({ date: r.span }).sort({ date: -1 }).populate("animal", populate).lean(),
    Animal.countDocuments({ createdAt: { $gte: r.from, $lt: addDays(r.to, 1) } }),
    Animal.aggregate<{ _id: string; count: number }>([
      { $match: { status: { $in: ["sold", "deceased"] }, statusDate: r.span } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    Animal.countDocuments({ status: "active" }),
    Reminder.find({ dueDate: r.span, status: { $ne: "cancelled" } })
      .sort({ dueDate: 1 })
      .limit(200)
      .populate("animal", populate)
      .lean(),
  ]);

  // One point per calendar day so the chart shows gaps as zero.
  const byDay = new Map(milkDays.map((d) => [formatDay(d._id), d]));
  const series = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) {
    const key = formatDay(d);
    const p = byDay.get(key);
    series.push({
      date: key,
      morning: round(p?.morning ?? 0),
      evening: round(p?.evening ?? 0),
      total: round(p?.total ?? 0),
      animals: p?.animals ?? 0,
    });
  }
  const milkTotal = milkDays.reduce((s, d) => s + d.total, 0);
  const milk = {
    total: round(milkTotal),
    morning: round(milkDays.reduce((s, d) => s + d.morning, 0)),
    evening: round(milkDays.reduce((s, d) => s + d.evening, 0)),
    recordedDays: milkDays.length,
    avgPerDay: milkDays.length ? round(milkTotal / milkDays.length) : 0,
    prevTotal: round(prevMilk[0]?.total ?? 0),
    series,
    perAnimal: milkAnimals.map((m) => ({
      animal: ref(m.a),
      total: round(m.total),
      morning: round(m.morning),
      evening: round(m.evening),
      days: m.days,
      avg: round(m.total / Math.max(1, m.days)),
      drops: m.drops,
    })),
  };

  const byType = Object.fromEntries(HEALTH_TYPES.map((t) => [t, { count: 0, cost: 0 }])) as Record<
    string,
    { count: number; cost: number }
  >;
  for (const h of health) {
    byType[h.type]!.count += 1;
    byType[h.type]!.cost += h.cost ?? 0;
  }

  const counts = { heat: 0, insemination: 0, pregnant: 0, notPregnant: 0, births: 0, offspring: 0 };
  for (const b of breeding) {
    if (b.type === "heat") counts.heat += 1;
    if (b.type === "insemination") counts.insemination += 1;
    if (b.type === "pregnancy_check" && b.pregnancyResult === "pregnant") counts.pregnant += 1;
    if (b.type === "pregnancy_check" && b.pregnancyResult === "not_pregnant") counts.notPregnant += 1;
    if (b.type === "birth") {
      counts.births += 1;
      counts.offspring += b.offspringCount ?? 0;
    }
  }

  const herd = {
    active,
    added,
    sold: left.find((x) => x._id === "sold")?.count ?? 0,
    deceased: left.find((x) => x._id === "deceased")?.count ?? 0,
  };

  const healthRows = health.map((h) => ({
    id: String(h._id),
    date: formatDay(h.date),
    type: h.type,
    title: h.title,
    medicine: h.medicine,
    vet: h.vet,
    cost: h.cost ?? null,
    animal: ref(h.animal),
  }));
  const breedingRows = breeding.map((b) => ({
    id: String(b._id),
    date: formatDay(b.date),
    type: b.type,
    pregnancyResult: b.pregnancyResult ?? null,
    offspringCount: b.offspringCount ?? null,
    expectedBirthDate: formatDay(b.expectedBirthDate) || null,
    animal: ref(b.animal),
  }));
  const reminderRows = reminders.map((m) => ({
    id: String(m._id),
    dueDate: formatDay(m.dueDate),
    type: m.type,
    title: m.title,
    status: m.status,
    animal: ref(m.animal),
  }));

  if (r.csv) {
    const rows: unknown[][] = [
      ["Summary", "Milk total (L)", milk.total, ""],
      ["Summary", "Milk morning (L)", milk.morning, ""],
      ["Summary", "Milk evening (L)", milk.evening, ""],
      ["Summary", "Milk average per day (L)", milk.avgPerDay, ""],
      ["Summary", "Milk previous period (L)", milk.prevTotal, ""],
      ...HEALTH_TYPES.map((t) => ["Summary", `Health: ${t}`, byType[t]!.count, byType[t]!.cost]),
      ["Summary", "Heats observed", counts.heat, ""],
      ["Summary", "Inseminations", counts.insemination, ""],
      ["Summary", "Pregnancies confirmed", counts.pregnant, ""],
      ["Summary", "Not pregnant", counts.notPregnant, ""],
      ["Summary", "Births", counts.births, counts.offspring],
      ["Summary", "Animals added", herd.added, ""],
      ["Summary", "Animals sold", herd.sold, ""],
      ["Summary", "Animals inactive", herd.deceased, ""],
      ...milk.perAnimal.map((m) => ["Milk by animal", label(m.animal), m.total, m.days]),
      ...series.map((d) => ["Milk by day", d.date, d.total, d.animals]),
      ...healthRows.map((h) => ["Health", `${h.date} ${label(h.animal)} ${h.type} ${h.title}`.trim(), h.medicine, h.cost]),
      ...breedingRows.map((b) => ["Breeding", `${b.date} ${label(b.animal)} ${b.type}`, b.pregnancyResult ?? "", b.offspringCount ?? ""]),
    ];
    return sendCsv(res, "farm-report", r.from, r.to, ["Section", "Item", "Value", "Extra"], rows);
  }

  res.json({
    range: { from: formatDay(r.from), to: formatDay(r.to), days: r.days },
    milk,
    health: {
      count: health.length,
      cost: round(health.reduce((s, h) => s + (h.cost ?? 0), 0), 2),
      byType,
      records: healthRows,
    },
    breeding: { counts, records: breedingRows },
    herd,
    reminders: reminderRows,
  });
}

/* ------------------------------------------------------------- animal-wise */

export async function animalsReport(req: Request, res: Response) {
  const r = await readRange(req);
  const q = req.query as Record<string, string | undefined>;
  const filter: Record<string, unknown> = {};
  if (q.species && (SPECIES as readonly string[]).includes(q.species)) filter.species = q.species;
  if (q.status !== "all") filter.status = "active";

  const animals = await Animal.find(filter).sort({ tag: 1 }).lean();
  const ids = animals.map((a) => a._id);
  const [milk, health, states] = await Promise.all([
    MilkRecord.aggregate<{ _id: Types.ObjectId; total: number; days: number; drops: number }>([
      { $match: { animal: { $in: ids }, date: r.span } },
      {
        $group: {
          _id: "$animal",
          total: { $sum: "$total" },
          days: { $sum: 1 },
          drops: { $sum: { $cond: [{ $gt: ["$dropAlert.percent", 0] }, 1, 0] } },
        },
      },
    ]),
    HealthRecord.aggregate<{ _id: Types.ObjectId; count: number; cost: number; last: Date }>([
      { $match: { animal: { $in: ids }, date: r.span } },
      { $group: { _id: "$animal", count: { $sum: 1 }, cost: { $sum: { $ifNull: ["$cost", 0] } }, last: { $max: "$date" } } },
    ]),
    statesFor(ids),
  ]);
  const milkOf = new Map(milk.map((m) => [String(m._id), m]));
  const healthOf = new Map(health.map((h) => [String(h._id), h]));

  const rows = animals.map((a) => {
    const id = String(a._id);
    const m = milkOf.get(id);
    const h = healthOf.get(id);
    const s = states.get(id)!;
    return {
      animal: ref(a)!,
      gender: a.gender,
      status: a.status,
      milkTotal: round(m?.total ?? 0),
      milkDays: m?.days ?? 0,
      milkAvg: m ? round(m.total / Math.max(1, m.days)) : 0,
      milkDrops: m?.drops ?? 0,
      healthCount: h?.count ?? 0,
      healthCost: round(h?.cost ?? 0, 2),
      lastHealth: formatDay(h?.last) || null,
      breeding: a.gender === "female" ? s.status : null,
      expectedBirth: a.gender === "female" ? formatDay(s.expectedBirth) || null : null,
      lastBreeding: s.lastEvent ? { type: s.lastEvent.type, date: formatDay(s.lastEvent.date) } : null,
    };
  });

  if (r.csv) {
    return sendCsv(
      res,
      "animal-report",
      r.from,
      r.to,
      ["Tag", "Name", "Species", "Gender", "Status", "Milk total (L)", "Milk days", "Milk avg (L/day)", "Milk drops", "Health records", "Health cost", "Last health", "Breeding status", "Expected birth", "Last breeding event", "Last breeding date"],
      rows.map((x) => [
        x.animal.tag, x.animal.name, x.animal.species, x.gender, x.status, x.milkTotal, x.milkDays, x.milkAvg,
        x.milkDrops, x.healthCount, x.healthCost, x.lastHealth, x.breeding, x.expectedBirth,
        x.lastBreeding?.type, x.lastBreeding?.date,
      ]),
    );
  }

  res.json({
    range: { from: formatDay(r.from), to: formatDay(r.to), days: r.days },
    totals: {
      animals: rows.length,
      milk: round(rows.reduce((s, x) => s + x.milkTotal, 0)),
      healthCost: round(rows.reduce((s, x) => s + x.healthCost, 0), 2),
      pregnant: rows.filter((x) => x.breeding === "pregnant").length,
    },
    rows,
  });
}

/* ---------------------------------------------------------------- breeding */

export async function breedingReport(req: Request, res: Response) {
  const r = await readRange(req);
  const females = await Animal.find({ status: "active", gender: "female" }).sort({ tag: 1 }).lean();
  const [states, inRange] = await Promise.all([
    statesFor(females.map((a) => a._id)),
    BreedingRecord.find({ date: r.span }).sort({ date: -1 }).populate("animal", "tag name species").lean(),
  ]);

  const counts = { heat: 0, insemination: 0, pregnant: 0, notPregnant: 0, births: 0, offspring: 0 };
  const births = [];
  for (const b of inRange) {
    if (b.type === "heat") counts.heat += 1;
    if (b.type === "insemination") counts.insemination += 1;
    if (b.type === "pregnancy_check" && b.pregnancyResult === "pregnant") counts.pregnant += 1;
    if (b.type === "pregnancy_check" && b.pregnancyResult === "not_pregnant") counts.notPregnant += 1;
    if (b.type === "birth") {
      counts.births += 1;
      counts.offspring += b.offspringCount ?? 0;
      births.push({ animal: ref(b.animal), date: formatDay(b.date), offspring: b.offspringCount ?? null });
    }
  }
  const checks = counts.pregnant + counts.notPregnant;

  const pregnant = [];
  const awaitingCheck = [];
  const repeatBreeders = [];
  const open = [];
  for (const a of females) {
    const s = states.get(String(a._id))!;
    const animal = ref(a);
    if (s.status === "pregnant") {
      pregnant.push({
        animal,
        expectedBirth: formatDay(s.expectedBirth) || null,
        daysToBirth: s.expectedBirth ? diffDays(s.expectedBirth, r.today) : null,
      });
    } else if (s.status === "inseminated") {
      awaitingCheck.push({
        animal,
        inseminatedOn: formatDay(s.inseminatedOn) || null,
        checkDate: formatDay(s.checkDate) || null,
      });
    }
    if (s.status !== "pregnant" && s.failedInseminations >= REPORT_RULES.repeatBreederInseminations) {
      repeatBreeders.push({ animal, failedInseminations: s.failedInseminations, lastDate: formatDay(s.lastEvent?.date) || null });
    }
    if (s.status === "open") {
      const idle = s.lastEvent ? diffDays(r.today, s.lastEvent.date) : null;
      if (idle === null || idle >= REPORT_RULES.openDays) {
        open.push({
          animal,
          lastEvent: s.lastEvent ? { type: s.lastEvent.type, date: formatDay(s.lastEvent.date) } : null,
          daysOpen: idle,
        });
      }
    }
  }
  pregnant.sort((a, b) => (a.daysToBirth ?? 1e9) - (b.daysToBirth ?? 1e9));
  open.sort((a, b) => (b.daysOpen ?? 1e9) - (a.daysOpen ?? 1e9));
  const dueSoon = pregnant.filter((p) => p.daysToBirth !== null && p.daysToBirth <= REPORT_RULES.dueSoonDays).length;

  if (r.csv) {
    const rows: unknown[][] = [
      ...pregnant.map((p) => ["Pregnant", p.animal?.tag, p.animal?.name, p.animal?.species, p.expectedBirth, p.daysToBirth === null ? "" : `${p.daysToBirth} days to birth`]),
      ...awaitingCheck.map((p) => ["Awaiting pregnancy check", p.animal?.tag, p.animal?.name, p.animal?.species, p.inseminatedOn, p.checkDate ? `check ${p.checkDate}` : ""]),
      ...repeatBreeders.map((p) => ["Repeat breeder", p.animal?.tag, p.animal?.name, p.animal?.species, p.lastDate, `${p.failedInseminations} failed inseminations`]),
      ...open.map((p) => ["Open", p.animal?.tag, p.animal?.name, p.animal?.species, p.lastEvent?.date ?? "", p.daysOpen === null ? "no breeding record" : `${p.daysOpen} days since ${p.lastEvent?.type}`]),
      ...births.map((p) => ["Birth", p.animal?.tag, p.animal?.name, p.animal?.species, p.date, p.offspring ?? ""]),
    ];
    return sendCsv(res, "breeding-report", r.from, r.to, ["Group", "Tag", "Name", "Species", "Date", "Detail"], rows);
  }

  res.json({
    range: { from: formatDay(r.from), to: formatDay(r.to), days: r.days },
    rules: REPORT_RULES,
    counts,
    conceptionRate: checks ? Math.round((counts.pregnant / checks) * 100) : null,
    dueSoon,
    pregnant,
    awaitingCheck,
    repeatBreeders,
    open,
    births,
  });
}

/* ----------------------------------------------------------------- medical */

export async function medicalReport(req: Request, res: Response) {
  const r = await readRange(req);
  const [records, active, lastVaccination, lastDeworming] = await Promise.all([
    HealthRecord.find({ date: r.span }).sort({ date: -1 }).populate("animal", "tag name species").lean(),
    Animal.find({ status: "active" }).sort({ tag: 1 }).lean(),
    HealthRecord.aggregate<{ _id: Types.ObjectId; last: Date }>([
      { $match: { type: "vaccination" } },
      { $group: { _id: "$animal", last: { $max: "$date" } } },
    ]),
    HealthRecord.aggregate<{ _id: Types.ObjectId; last: Date }>([
      { $match: { type: "deworming" } },
      { $group: { _id: "$animal", last: { $max: "$date" } } },
    ]),
  ]);

  const byType = Object.fromEntries(HEALTH_TYPES.map((t) => [t, { count: 0, cost: 0 }])) as Record<
    string,
    { count: number; cost: number }
  >;
  const byAnimal = new Map<string, { animal: AnimalRef | null; count: number; cost: number }>();
  const medicines = new Map<string, { name: string; count: number; cost: number }>();
  const vets = new Map<string, { name: string; count: number }>();
  for (const h of records) {
    const cost = h.cost ?? 0;
    byType[h.type]!.count += 1;
    byType[h.type]!.cost += cost;
    const animal = ref(h.animal);
    const key = animal?.id ?? "?";
    const entry = byAnimal.get(key) ?? { animal, count: 0, cost: 0 };
    entry.count += 1;
    entry.cost += cost;
    byAnimal.set(key, entry);
    const med = h.medicine?.trim();
    if (med) {
      const m = medicines.get(med.toLowerCase()) ?? { name: med, count: 0, cost: 0 };
      m.count += 1;
      m.cost += cost;
      medicines.set(med.toLowerCase(), m);
    }
    const vet = h.vet?.trim();
    if (vet) {
      const v = vets.get(vet.toLowerCase()) ?? { name: vet, count: 0 };
      v.count += 1;
      vets.set(vet.toLowerCase(), v);
    }
  }

  const gaps = (last: Array<{ _id: Types.ObjectId; last: Date }>, gapDays: number) => {
    const lastOf = new Map(last.map((x) => [String(x._id), x.last]));
    return active
      .map((a) => {
        const l = lastOf.get(String(a._id));
        return { animal: ref(a), last: formatDay(l) || null, days: l ? diffDays(r.today, l) : null };
      })
      .filter((x) => x.days === null || x.days >= gapDays)
      .sort((a, b) => (b.days ?? 1e9) - (a.days ?? 1e9));
  };

  const rows = records.map((h) => ({
    id: String(h._id),
    date: formatDay(h.date),
    type: h.type,
    title: h.title,
    medicine: h.medicine,
    dose: h.dose,
    vet: h.vet,
    cost: h.cost ?? null,
    nextDueDate: formatDay(h.nextDueDate) || null,
    animal: ref(h.animal),
  }));

  if (r.csv) {
    return sendCsv(
      res,
      "medical-report",
      r.from,
      r.to,
      ["Date", "Tag", "Animal", "Type", "Title", "Medicine", "Dose", "Vet", "Cost", "Next due"],
      rows.map((h) => [h.date, h.animal?.tag, h.animal?.name, h.type, h.title, h.medicine, h.dose, h.vet, h.cost, h.nextDueDate]),
    );
  }

  res.json({
    range: { from: formatDay(r.from), to: formatDay(r.to), days: r.days },
    rules: REPORT_RULES,
    count: records.length,
    cost: round(records.reduce((s, h) => s + (h.cost ?? 0), 0), 2),
    treatedAnimals: byAnimal.size,
    byType,
    byAnimal: [...byAnimal.values()]
      .map((x) => ({ ...x, cost: round(x.cost, 2) }))
      .sort((a, b) => b.cost - a.cost || b.count - a.count)
      .slice(0, 20),
    medicines: [...medicines.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    vets: [...vets.values()].sort((a, b) => b.count - a.count).slice(0, 10),
    noVaccination: gaps(lastVaccination, REPORT_RULES.vaccinationGapDays),
    noDeworming: gaps(lastDeworming, REPORT_RULES.dewormingGapDays),
    records: rows,
  });
}
