import type { Request, Response } from "express";
import { Animal } from "../models/Animal.js";
import { HealthRecord } from "../models/HealthRecord.js";
import { Reminder } from "../models/Reminder.js";
import { HEALTH_TYPES } from "../models/constants.js";
import { applyHealthRules } from "../services/scheduling.service.js";
import { createReminder } from "../services/reminder.service.js";
import { getSettings } from "../services/settings.service.js";
import { addDays, todayInZone, toDay } from "../utils/dates.js";
import { badRequest, notFound } from "../utils/http-error.js";
import { parsePaging } from "../utils/pagination.js";
import { toApi } from "../utils/serialize.js";

export async function listHealth(req: Request, res: Response) {
  const q = req.query as Record<string, string | undefined>;
  const { page, limit, skip } = parsePaging(q, 500);
  const filter: Record<string, unknown> = {};
  if (q.animal) filter.animal = q.animal;
  if (q.type && (HEALTH_TYPES as readonly string[]).includes(q.type)) filter.type = q.type;
  if (q.from || q.to) {
    filter.date = {
      ...(q.from ? { $gte: toDay(q.from) } : {}),
      ...(q.to ? { $lte: toDay(q.to) } : {}),
    };
  }
  const [items, total] = await Promise.all([
    HealthRecord.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("animal", "tag name species")
      .lean(),
    HealthRecord.countDocuments(filter),
  ]);
  res.json({ items: toApi(items), total, page, limit });
}

export async function healthSummary(_req: Request, res: Response) {
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const [openFollowUps, loggedThisMonth, costAgg, byType] = await Promise.all([
    Reminder.countDocuments({ status: "pending", type: { $in: HEALTH_TYPES } }),
    HealthRecord.countDocuments({ date: { $gte: monthStart } }),
    HealthRecord.aggregate([
      { $match: { date: { $gte: monthStart } } },
      { $group: { _id: null, cost: { $sum: { $ifNull: ["$cost", 0] } } } },
    ]),
    HealthRecord.aggregate([
      { $match: { date: { $gte: addDays(today, -365) } } },
      { $group: { _id: "$type", count: { $sum: 1 } } },
    ]),
  ]);
  res.json({
    openFollowUps,
    loggedThisMonth,
    costThisMonth: costAgg[0]?.cost ?? 0,
    byType: Object.fromEntries(byType.map((r) => [r._id, r.count])),
  });
}

export async function createHealth(req: Request, res: Response) {
  const { clientId, completesReminderId, ...data } = req.body as Record<string, unknown> & {
    clientId?: string;
    completesReminderId?: string | null;
    animal: string;
    date: Date;
    repeatEveryDays?: number | null;
    nextDueDate?: Date | null;
  };
  if (clientId) {
    const existing = await HealthRecord.findOne({ clientId }).lean();
    if (existing) return res.status(200).json({ record: toApi(existing) });
  }
  const animal = await Animal.findById(data.animal).select("species status");
  if (!animal) throw badRequest("Selected animal was not found");
  if (!data.nextDueDate && data.repeatEveryDays) {
    data.nextDueDate = addDays(data.date, data.repeatEveryDays);
  }
  const record = await HealthRecord.create({ ...data, clientId });
  await applyHealthRules(record, animal, completesReminderId ?? undefined);
  res.status(201).json({ record: toApi(record) });
}

export async function updateHealth(req: Request, res: Response) {
  const record = await HealthRecord.findById(req.params.id);
  if (!record) throw notFound("Health record not found");
  const data = req.body as Record<string, unknown> & { nextDueDate?: Date | null };
  const dueChanged =
    "nextDueDate" in data &&
    (data.nextDueDate?.getTime() ?? null) !== (record.nextDueDate?.getTime() ?? null);
  record.set(data);
  await record.save();

  if (dueChanged) {
    const linked = record.followUpReminder
      ? await Reminder.findOne({ _id: record.followUpReminder, status: "pending" })
      : null;
    if (linked && record.nextDueDate) {
      linked.dueDate = record.nextDueDate;
      linked.set("stagesSent", []);
      if ("repeatEveryDays" in data) linked.repeatEveryDays = record.repeatEveryDays ?? undefined;
      await linked.save();
    } else if (linked && !record.nextDueDate) {
      linked.status = "cancelled";
      linked.cancelledAt = new Date();
      linked.cancelReason = "Next due date removed";
      await linked.save();
    } else if (!linked && record.nextDueDate) {
      const reminder = await createReminder({
        animal: record.animal,
        type: record.type,
        dueDate: record.nextDueDate,
        sourceType: "health",
        sourceId: record._id,
        repeatEveryDays: record.repeatEveryDays ?? undefined,
      });
      record.followUpReminder = reminder._id;
      await record.save();
    }
  }
  res.json({ record: toApi(record) });
}

export async function deleteHealth(req: Request, res: Response) {
  const record = await HealthRecord.findById(req.params.id);
  if (!record) throw notFound("Health record not found");
  await Reminder.updateMany(
    { sourceType: "health", sourceId: record._id, status: "pending" },
    { $set: { status: "cancelled", cancelledAt: new Date(), cancelReason: "Source record deleted" } },
  );
  await record.deleteOne();
  res.status(204).end();
}
