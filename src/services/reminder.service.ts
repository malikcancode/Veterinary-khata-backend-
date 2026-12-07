import type { Types } from "mongoose";
import { Reminder } from "../models/Reminder.js";
import type { ReminderType } from "../models/constants.js";
import { addDays, addSpan, todayInZone, type Span } from "../utils/dates.js";
import { notFound, badRequest } from "../utils/http-error.js";
import { getSettings } from "./settings.service.js";

type Id = Types.ObjectId | string;

export const REMINDER_TITLES: Record<ReminderType, string> = {
  heat: "Expected heat",
  pregnancy_check: "Pregnancy check",
  birth: "Expected birth",
  vaccination: "Vaccination due",
  treatment: "Treatment follow-up",
  checkup: "Checkup due",
  deworming: "Deworming due",
  milk_check: "Milk drop follow-up",
  custom: "Task",
};

export type CreateReminderInput = {
  animal?: Id;
  type: ReminderType;
  title?: string;
  notes?: string;
  dueDate: Date;
  sourceType?: "health" | "breeding" | "milk" | "manual" | "cycle";
  sourceId?: Id;
  repeatEveryDays?: number;
  repeatSpan?: Span;
  clientId?: string;
};

export async function createReminder(input: CreateReminderInput) {
  return Reminder.create({
    ...input,
    title: input.title?.trim() || REMINDER_TITLES[input.type],
    sourceType: input.sourceType ?? "manual",
  });
}

/** Marks pending reminders matching the filter as done (e.g. the activity was logged). */
export async function completePending(filter: {
  animal: Id;
  types: ReminderType[];
  dueOnOrBefore?: Date;
}) {
  const query: Record<string, unknown> = {
    animal: filter.animal,
    type: { $in: filter.types },
    status: "pending",
  };
  if (filter.dueOnOrBefore) query.dueDate = { $lte: filter.dueOnOrBefore };
  const result = await Reminder.updateMany(query, {
    $set: { status: "done", completedAt: new Date() },
  });
  return result.modifiedCount;
}

export async function cancelPending(
  filter: { animal: Id; types?: ReminderType[] },
  reason: string,
) {
  const query: Record<string, unknown> = { animal: filter.animal, status: "pending" };
  if (filter.types) query.type = { $in: filter.types };
  const result = await Reminder.updateMany(query, {
    $set: { status: "cancelled", cancelledAt: new Date(), cancelReason: reason },
  });
  return result.modifiedCount;
}

/**
 * Completes one reminder. If it repeats, the following reminder is due
 * `repeatEveryDays` after the later of its due date and the completion day:
 * finishing early never re-creates the same date, finishing late does not
 * pile up overdue copies. `skipRepeat` is used when the logged activity
 * already scheduled its own follow-up.
 */
export async function completeReminder(id: Id, options: { skipRepeat?: boolean } = {}) {
  const reminder = await Reminder.findById(id);
  if (!reminder) throw notFound("Reminder not found");
  // Idempotent: a replayed offline "done" must not fail.
  if (reminder.status === "done") return { reminder, next: null };
  if (reminder.status !== "pending") throw badRequest(`Reminder is already ${reminder.status}`);

  reminder.status = "done";
  reminder.completedAt = new Date();

  let next = null;
  const span = reminder.repeatSpan as Span | null | undefined;
  if ((span?.value || reminder.repeatEveryDays) && !options.skipRepeat) {
    const settings = await getSettings();
    const today = todayInZone(settings.timezone);
    const base = reminder.dueDate > today ? reminder.dueDate : today;
    next = await Reminder.create({
      animal: reminder.animal,
      type: reminder.type,
      title: reminder.title,
      notes: reminder.notes,
      dueDate: span?.value
        ? addSpan(base, span)
        : addDays(base, reminder.repeatEveryDays!),
      sourceType: reminder.sourceType,
      sourceId: reminder.sourceId,
      repeatEveryDays: reminder.repeatEveryDays,
      repeatSpan: span?.value ? { value: span.value, unit: span.unit } : undefined,
    });
    reminder.nextReminder = next._id;
  }
  await reminder.save();
  return { reminder, next };
}

export async function reopenReminder(id: Id) {
  const reminder = await Reminder.findById(id);
  if (!reminder) throw notFound("Reminder not found");
  reminder.status = "pending";
  reminder.completedAt = undefined;
  reminder.cancelledAt = undefined;
  reminder.cancelReason = "";
  await reminder.save();
  return reminder;
}
