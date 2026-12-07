import type { Request, Response } from "express";
import { Animal } from "../models/Animal.js";
import { Reminder } from "../models/Reminder.js";
import {
  completeReminder,
  createReminder,
  reopenReminder,
} from "../services/reminder.service.js";
import { getSettings } from "../services/settings.service.js";
import { addDays, todayInZone } from "../utils/dates.js";
import { badRequest, notFound } from "../utils/http-error.js";
import { toApi } from "../utils/serialize.js";

export function windowRange(
  window: string,
  today: Date,
): Record<string, Date> | null {
  switch (window) {
    case "overdue":
      return { $lt: today };
    case "today":
      return { $gte: today, $lt: addDays(today, 1) };
    case "tomorrow":
      return { $gte: addDays(today, 1), $lt: addDays(today, 2) };
    case "week": // after tomorrow, within the next seven days
      return { $gte: addDays(today, 2), $lte: addDays(today, 7) };
    case "upcoming":
      return { $gte: addDays(today, 1) };
    default:
      return null;
  }
}

export async function listReminders(_req: Request, res: Response) {
  const q = res.locals.query as {
    status?: string;
    window?: string;
    type?: string;
    animal?: string;
    from?: Date;
    to?: Date;
    limit?: number;
    view?: "active" | "history";
    page?: number;
  };
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  if (q.view) return listByView(res, q.view, q, today);
  const filter: Record<string, unknown> = {};
  const status = q.status ?? "pending";
  if (status !== "all") filter.status = status;
  if (q.type) filter.type = q.type;
  if (q.animal) filter.animal = q.animal;
  const range = q.window ? windowRange(q.window, today) : null;
  if (range) filter.dueDate = range;
  if (q.from || q.to) {
    filter.dueDate = {
      ...(range ?? {}),
      ...(q.from ? { $gte: q.from } : {}),
      ...(q.to ? { $lte: q.to } : {}),
    };
  }
  const items = await Reminder.find(filter)
    .sort(status === "pending" ? { dueDate: 1 } : { updatedAt: -1 })
    .limit(q.limit ?? 500)
    .populate("animal", "tag name species")
    .lean();
  res.json({ items: toApi(items), today: today.toISOString().slice(0, 10) });
}

/**
 * A reminder rings on its due date and expires after it. Expired reminders are
 * kept as history, never removed.
 */
async function listByView(
  res: Response,
  view: "active" | "history",
  q: {
    type?: string;
    animal?: string;
    from?: Date;
    to?: Date;
    limit?: number;
    page?: number;
  },
  today: Date,
) {
  const filter: Record<string, unknown> = {};
  if (q.type) filter.type = q.type;
  if (q.animal) filter.animal = q.animal;
  const range: Record<string, Date> = {};
  if (q.from) range.$gte = q.from;
  if (q.to) range.$lte = q.to;

  if (view === "active") {
    filter.status = "pending";
    filter.dueDate = {
      $gte: q.from && q.from > today ? q.from : today,
      ...(q.to ? { $lte: q.to } : {}),
    };
  } else {
    filter.$or = [{ status: { $ne: "pending" } }, { dueDate: { $lt: today } }];
    if (q.from || q.to) filter.dueDate = range;
  }
  const limit = q.limit ?? (view === "active" ? 500 : 10);
  const page = q.page ?? 1;
  const [items, total] = await Promise.all([
    Reminder.find(filter)
      .sort(view === "active" ? { dueDate: 1 } : { dueDate: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("animal", "tag name species")
      .lean(),
    Reminder.countDocuments(filter),
  ]);
  res.json({
    items: toApi(items),
    total,
    page,
    limit,
    today: today.toISOString().slice(0, 10),
  });
}

export async function createManualReminder(req: Request, res: Response) {
  const { clientId, ...data } = req.body as {
    clientId?: string;
    animal?: string | null;
    type: "custom";
    title?: string;
    notes?: string;
    dueDate: Date;
    repeatEveryDays?: number | null;
  };
  if (clientId) {
    const existing = await Reminder.findOne({ clientId }).lean();
    if (existing) return res.status(200).json({ reminder: toApi(existing) });
  }
  if (data.animal && !(await Animal.exists({ _id: data.animal }))) {
    throw badRequest("Selected animal was not found");
  }
  if (data.type === "custom" && !data.title)
    throw badRequest("Give the task a title");
  const reminder = await createReminder({
    ...data,
    animal: data.animal ?? undefined,
    repeatEveryDays: data.repeatEveryDays ?? undefined,
    sourceType: "manual",
    clientId,
  });
  res.status(201).json({ reminder: toApi(reminder) });
}

export async function updateReminder(req: Request, res: Response) {
  const reminder = await Reminder.findById(req.params.id);
  if (!reminder) throw notFound("Reminder not found");
  const data = req.body as { dueDate?: Date; repeatEveryDays?: number | null };
  if (data.dueDate && data.dueDate.getTime() !== reminder.dueDate.getTime()) {
    reminder.set("stagesSent", []); // rescheduled: alert stages start over
  }
  reminder.set({
    ...data,
    repeatEveryDays:
      data.repeatEveryDays === null
        ? undefined
        : (data.repeatEveryDays ?? reminder.repeatEveryDays),
  });
  await reminder.save();
  res.json({ reminder: toApi(reminder) });
}

export async function completeReminderHandler(req: Request, res: Response) {
  const { reminder, next } = await completeReminder(String(req.params.id));
  res.json({ reminder: toApi(reminder), next: next ? toApi(next) : null });
}

export async function reopenReminderHandler(req: Request, res: Response) {
  const reminder = await reopenReminder(String(req.params.id));
  res.json({ reminder: toApi(reminder) });
}

export async function cancelReminder(req: Request, res: Response) {
  const reminder = await Reminder.findById(req.params.id);
  if (!reminder) throw notFound("Reminder not found");
  reminder.status = "cancelled";
  reminder.cancelledAt = new Date();
  reminder.cancelReason = "Cancelled by owner";
  await reminder.save();
  res.json({ reminder: toApi(reminder) });
}

export async function deleteReminder(req: Request, res: Response) {
  const result = await Reminder.deleteOne({ _id: req.params.id });
  if (result.deletedCount === 0) throw notFound("Reminder not found");
  res.status(204).end();
}
