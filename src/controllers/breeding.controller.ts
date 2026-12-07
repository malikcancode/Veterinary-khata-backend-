import type { Request, Response } from "express";
import { Animal } from "../models/Animal.js";
import { BreedingRecord } from "../models/BreedingRecord.js";
import { Reminder } from "../models/Reminder.js";
import { BREEDING_TYPES } from "../models/constants.js";
import {
  applyBreedingRules,
  suggestBreeding,
} from "../services/scheduling.service.js";
import { getSettings } from "../services/settings.service.js";
import { addDays, todayInZone, toDay } from "../utils/dates.js";
import { badRequest, notFound } from "../utils/http-error.js";
import { parsePaging } from "../utils/pagination.js";
import { toApi } from "../utils/serialize.js";

export async function listBreeding(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>;
  const { page, limit, skip } = parsePaging(q, 500);
  const filter: Record<string, unknown> = {};
  if (q.animal) filter.animal = q.animal;
  if (q.type && (BREEDING_TYPES as readonly string[]).includes(q.type))
    filter.type = q.type;
  if (q.from || q.to) {
    filter.date = {
      ...(q.from ? { $gte: toDay(q.from) } : {}),
      ...(q.to ? { $lte: toDay(q.to) } : {}),
    };
  }
  const [items, total] = await Promise.all([
    BreedingRecord.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("animal", "tag name species")
      .populate("offspring", "tag name gender")
      .lean(),
    BreedingRecord.countDocuments(filter),
  ]);
  res.json({ items: toApi(items), total, page, limit });
}

export async function breedingSummary(_req: Request, res: Response) {
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  const yearStart = new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
  const [expectedHeats, checksDue, expectedBirths, birthsThisYear] =
    await Promise.all([
      Reminder.countDocuments({ status: "pending", type: "heat" }),
      Reminder.countDocuments({
        status: "pending",
        type: "pregnancy_check",
        dueDate: { $lte: addDays(today, 7) },
      }),
      Reminder.countDocuments({ status: "pending", type: "birth" }),
      BreedingRecord.countDocuments({
        type: "birth",
        date: { $gte: yearStart },
      }),
    ]);
  res.json({ expectedHeats, checksDue, expectedBirths, birthsThisYear });
}

export async function createBreeding(req: Request, res: Response) {
  const {
    clientId,
    nextHeatDate,
    pregnancyCheckDate,
    expectedBirthDate,
    skipFollowUps,
    ...data
  } = req.body as Record<string, unknown> & {
    clientId?: string;
    skipFollowUps?: Array<
      "nextHeatDate" | "pregnancyCheckDate" | "expectedBirthDate"
    >;
    animal: string;
    type: string;
    nextHeatDate?: Date | null;
    pregnancyCheckDate?: Date | null;
    expectedBirthDate?: Date | null;
  };
  if (clientId) {
    const existing = await BreedingRecord.findOne({ clientId }).lean();
    if (existing) return res.status(200).json({ record: toApi(existing) });
  }
  const animal = await Animal.findById(data.animal).select(
    "species gender tag name ownCycle",
  );
  if (!animal) throw badRequest("Selected animal was not found");
  if (animal.gender !== "female")
    throw badRequest("Breeding events are recorded on female animals");

  const record = new BreedingRecord({ ...data, clientId });
  await record.validate();
  await applyBreedingRules(
    record,
    animal,
    {
      nextHeatDate: nextHeatDate ?? undefined,
      pregnancyCheckDate: pregnancyCheckDate ?? undefined,
      expectedBirthDate: expectedBirthDate ?? undefined,
    },
    new Set(skipFollowUps ?? []),
  );
  res.status(201).json({
    record: toApi(record),
    // Lets the UI offer "add newborn" pre-filled after a birth.
    newborn:
      record.type === "birth"
        ? {
            mother: String(animal._id),
            species: animal.species,
            birthDate: record.date,
            birthRecordId: String(record._id),
          }
        : undefined,
  });
}

export async function updateBreeding(req: Request, res: Response) {
  const record = await BreedingRecord.findById(req.params.id);
  if (!record) throw notFound("Breeding record not found");
  record.set(req.body);
  await record.save();
  res.json({ record: toApi(record) });
}

export async function deleteBreeding(req: Request, res: Response) {
  const record = await BreedingRecord.findById(req.params.id);
  if (!record) throw notFound("Breeding record not found");
  await Reminder.updateMany(
    { sourceType: "breeding", sourceId: record._id, status: "pending" },
    {
      $set: {
        status: "cancelled",
        cancelledAt: new Date(),
        cancelReason: "Source record deleted",
      },
    },
  );
  await record.deleteOne();
  res.status(204).end();
}

/** Suggested follow-up dates for the quick-add form; the owner can edit them before saving. */
export async function suggestDates(_req: Request, res: Response) {
  const q = res.locals.query as {
    animal: string;
    type: string;
    date: Date;
    pregnancyResult?: string;
    repeatEveryDays?: number;
  };
  const animal = await Animal.findById(q.animal).select(
    "species ownCycle",
  );
  if (!animal) throw notFound("Animal not found");
  if ((BREEDING_TYPES as readonly string[]).includes(q.type)) {
    const s = await suggestBreeding(animal, q.type, q.date, q.pregnancyResult);
    return res.json(toApi(s));
  }
  res.json(
    toApi({
      nextDueDate: q.repeatEveryDays
        ? addDays(q.date, q.repeatEveryDays)
        : undefined,
    }),
  );
}
