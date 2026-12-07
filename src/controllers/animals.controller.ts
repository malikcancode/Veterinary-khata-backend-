import type { Request, Response } from "express";
import { Animal } from "../models/Animal.js";
import { BreedingRecord } from "../models/BreedingRecord.js";
import { HealthRecord } from "../models/HealthRecord.js";
import { MilkRecord } from "../models/MilkRecord.js";
import { Notification } from "../models/Notification.js";
import { Reminder } from "../models/Reminder.js";
import { SPECIES } from "../models/constants.js";
import { syncCycleReminders } from "../services/cycle-reminders.service.js";
import { cancelPending } from "../services/reminder.service.js";
import { getSettings, ruleFor } from "../services/settings.service.js";
import { addDays, todayInZone } from "../utils/dates.js";
import { badRequest, notFound } from "../utils/http-error.js";
import { escapeRegex, parsePaging } from "../utils/pagination.js";
import { toApi } from "../utils/serialize.js";

const TAG_COLLATION = { locale: "en", strength: 2, numericOrdering: true } as const;

export async function listAnimals(_req: Request, res: Response) {
  const q = res.locals.query as Record<string, string | number | undefined>;
  const { page, limit, skip } = parsePaging(q, 500);
  const filter: Record<string, unknown> = {};
  if (q.species) filter.species = q.species;
  if (q.status) filter.status = q.status;
  if (q.gender) filter.gender = q.gender;
  if (q.milkable === "true") {
    const settings = await getSettings();
    filter.species = { $in: SPECIES.filter((s) => ruleFor(settings, s).milkTracking) };
    filter.gender = "female";
    filter.status = "active";
  }
  if (q.q) {
    const rx = new RegExp(escapeRegex(String(q.q)), "i");
    filter.$or = [{ tag: rx }, { name: rx }, { breed: rx }];
  }
  const [items, total] = await Promise.all([
    Animal.find(filter).collation(TAG_COLLATION).sort({ tag: 1 }).skip(skip).limit(limit).lean(),
    Animal.countDocuments(filter),
  ]);
  res.json({ items: toApi(items), total, page, limit });
}

/** GET /animals/tag-available?tag=&exclude= — exact, case-insensitive tag lookup. */
export async function tagAvailable(req: Request, res: Response) {
  const tag = String(req.query.tag ?? "").trim();
  if (!tag) throw badRequest("tag is required");
  const exclude = String(req.query.exclude ?? "");
  const filter: Record<string, unknown> = { tag };
  if (/^[a-f\d]{24}$/i.test(exclude)) filter._id = { $ne: exclude };
  const existing = await Animal.findOne(filter).collation(TAG_COLLATION).select("tag name species").lean();
  res.json({ available: !existing, animal: existing ? toApi(existing) : null });
}

async function loadAnimal(id: string) {
  const animal = await Animal.findById(id);
  if (!animal) throw notFound("Animal not found");
  return animal;
}

export async function getAnimal(req: Request, res: Response) {
  const animal = await Animal.findById(req.params.id).populate("mother", "tag name species").lean();
  if (!animal) throw notFound("Animal not found");
  const offspring = await Animal.find({ mother: animal._id }).select("tag name species gender birthDate status").lean();
  res.json({ animal: toApi(animal), offspring: toApi(offspring) });
}

/** Everything the animal profile screen needs in one round trip (and one offline cache entry). */
export async function getAnimalOverview(req: Request, res: Response) {
  const animal = await Animal.findById(req.params.id).populate("mother", "tag name species").lean();
  if (!animal) throw notFound("Animal not found");
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  const [offspring, health, breeding, milk, reminders] = await Promise.all([
    Animal.find({ mother: animal._id }).select("tag name species gender birthDate status").lean(),
    HealthRecord.find({ animal: animal._id }).sort({ date: -1 }).limit(200).lean(),
    BreedingRecord.find({ animal: animal._id }).sort({ date: -1 }).limit(200).lean(),
    MilkRecord.find({ animal: animal._id, date: { $gte: addDays(today, -60) } }).sort({ date: 1 }).lean(),
    Reminder.find({ animal: animal._id }).sort({ status: -1, dueDate: 1 }).limit(200).lean(),
  ]);
  // Last date + count per activity type, over all records (not just the latest 200).
  const groupByType = [
    { $match: { animal: animal._id } },
    { $group: { _id: "$type", last: { $max: "$date" }, count: { $sum: 1 } } },
  ];
  const [healthGroups, breedingGroups] = await Promise.all([
    HealthRecord.aggregate<{ _id: string; last: Date; count: number }>(groupByType),
    BreedingRecord.aggregate<{ _id: string; last: Date; count: number }>(groupByType),
  ]);
  const activity = Object.fromEntries(
    [...healthGroups, ...breedingGroups].map((g) => [g._id, { last: g.last.toISOString(), count: g.count }]),
  );
  res.json({
    activity,
    animal: toApi(animal),
    offspring: toApi(offspring),
    health: toApi(health),
    breeding: toApi(breeding),
    milk: toApi(milk),
    reminders: toApi(reminders),
    milkTracking: ruleFor(settings, animal.species).milkTracking && animal.gender === "female",
  });
}

type CycleInput = {
  id?: string | null;
  name: string;
  value: number;
  unit: "days" | "months";
  startDate?: Date | null;
};

/**
 * Splits the form's custom cycles into what is stored on the animal (keeping
 * each existing cycle's id, so its reminder stays linked) and the first
 * reminder dates chosen for them, by position.
 */
function takeCycles(data: Record<string, unknown>) {
  const input = data.customCycles as CycleInput[] | undefined;
  if (!input) return [];
  data.customCycles = input.map(({ id, name, value, unit }) => ({
    ...(id ? { _id: id } : {}),
    name,
    value,
    unit,
  }));
  return input.map((c) => c.startDate ?? null);
}

function startMap(
  cycles: Array<{ _id: unknown }> | null | undefined,
  starts: Array<Date | null>,
) {
  const map = new Map<string, Date>();
  (cycles ?? []).forEach((c, i) => {
    const start = starts[i];
    if (start) map.set(String(c._id), start);
  });
  return map;
}

export async function createAnimal(req: Request, res: Response) {
  const { birthRecordId, clientId, ...data } = req.body as Record<string, unknown> & {
    birthRecordId?: string | null;
    clientId?: string;
    mother?: string | null;
  };
  if (clientId) {
    const existing = await Animal.findOne({ clientId }).lean();
    if (existing) return res.status(200).json({ animal: toApi(existing) });
  }
  if (data.mother) {
    const mother = await Animal.findById(data.mother).select("tag gender");
    if (!mother) throw badRequest("Selected mother was not found");
    if (mother.gender !== "female") throw badRequest("Mother must be a female animal");
    data.motherTag = mother.tag;
  }
  const starts = takeCycles(data);
  const animal = await Animal.create({
    ...data,
    clientId,
    birthRecord: birthRecordId ?? undefined,
  });
  await syncCycleReminders(animal, startMap(animal.customCycles, starts));
  if (birthRecordId) {
    await BreedingRecord.updateOne({ _id: birthRecordId }, { $addToSet: { offspring: animal._id } });
  }
  res.status(201).json({ animal: toApi(animal) });
}

export async function updateAnimal(req: Request, res: Response) {
  const animal = await loadAnimal(String(req.params.id));
  const data = req.body as Record<string, unknown> & { mother?: string | null; status?: string };
  if (data.mother) {
    if (data.mother === String(animal._id)) throw badRequest("An animal cannot be its own mother");
    const mother = await Animal.findById(data.mother).select("tag gender");
    if (!mother) throw badRequest("Selected mother was not found");
    if (mother.gender !== "female") throw badRequest("Mother must be a female animal");
    data.motherTag = mother.tag;
  } else if (data.mother === null) {
    data.motherTag = data.motherTag ?? "";
  }
  const wasActive = animal.status === "active";
  const starts = takeCycles(data);
  animal.set(data);
  if (data.status && data.status !== "active" && !data.statusDate) animal.statusDate = new Date();
  await animal.save();
  if (wasActive && animal.status !== "active") {
    await cancelPending({ animal: animal._id }, `Animal marked ${animal.status}`);
  }
  await syncCycleReminders(animal, startMap(animal.customCycles, starts));
  res.json({ animal: toApi(animal) });
}

export async function deleteAnimal(req: Request, res: Response) {
  const animal = await loadAnimal(String(req.params.id));
  await Promise.all([
    HealthRecord.deleteMany({ animal: animal._id }),
    BreedingRecord.deleteMany({ animal: animal._id }),
    MilkRecord.deleteMany({ animal: animal._id }),
    Reminder.deleteMany({ animal: animal._id }),
    Notification.deleteMany({ animal: animal._id }),
    Animal.updateMany({ mother: animal._id }, { $unset: { mother: 1 } }),
  ]);
  await animal.deleteOne();
  res.status(204).end();
}
