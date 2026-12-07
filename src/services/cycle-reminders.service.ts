/**
 * Custom cycles ("Hoof trimming every 3 months") become repeating reminders,
 * so they flow through the same in-app, push, email and WhatsApp alerts as
 * every other farm task. Each cycle keeps exactly one pending reminder,
 * linked by `sourceType: "cycle"` and the cycle's id; marking it done
 * schedules the next one a full cycle later.
 */
import type { Types } from "mongoose";
import { Animal } from "../models/Animal.js";
import { Reminder } from "../models/Reminder.js";
import { addSpan, todayInZone, type Span } from "../utils/dates.js";
import { createReminder } from "./reminder.service.js";
import { getSettings } from "./settings.service.js";

type CycleLike = {
  _id: Types.ObjectId;
  name: string;
  value: number;
  unit: "days" | "months";
};

type AnimalLike = {
  _id: Types.ObjectId;
  status: string;
  customCycles?: CycleLike[] | null;
};

/** Reverses a span, for re-anchoring a due date when the cycle length changes. */
const minus = (span: Span): Span => ({ value: -span.value, unit: span.unit });

/**
 * Brings an animal's cycle reminders in line with its cycles: creates missing
 * ones, renames and re-times edited ones, and cancels those whose cycle was
 * removed. `startDates` holds the owner's chosen first date for new cycles,
 * keyed by cycle id.
 */
export async function syncCycleReminders(
  animal: AnimalLike,
  startDates: Map<string, Date> = new Map(),
) {
  const cycles = animal.status === "active" ? (animal.customCycles ?? []) : [];
  const ids = cycles.map((c) => c._id);

  const settings = await getSettings();
  const today = todayInZone(settings.timezone);

  // Removed cycles (or an animal no longer active) stop reminding. Past
  // dates are history and stay as they were.
  await Reminder.updateMany(
    {
      animal: animal._id,
      sourceType: "cycle",
      status: "pending",
      dueDate: { $gte: today },
      sourceId: { $nin: ids },
    },
    {
      $set: {
        status: "cancelled",
        cancelledAt: new Date(),
        cancelReason: "Cycle removed",
      },
    },
  );
  if (!cycles.length) return;

  const pending = await Reminder.find({
    animal: animal._id,
    sourceType: "cycle",
    status: "pending",
    dueDate: { $gte: today },
    sourceId: { $in: ids },
  });
  const byCycle = new Map(pending.map((r) => [String(r.sourceId), r]));

  for (const cycle of cycles) {
    const span: Span = { value: cycle.value, unit: cycle.unit };
    const start = startDates.get(String(cycle._id));
    const existing = byCycle.get(String(cycle._id));

    if (!existing) {
      await createReminder({
        animal: animal._id,
        type: "custom",
        title: cycle.name,
        dueDate: start ?? addSpan(today, span),
        sourceType: "cycle",
        sourceId: cycle._id,
        repeatSpan: span,
      });
      continue;
    }

    const old = existing.repeatSpan as Span | null | undefined;
    let dueDate = existing.dueDate;
    if (start) {
      dueDate = start;
    } else if (old && (old.value !== span.value || old.unit !== span.unit)) {
      // Keep the same starting point, apply the new length, never in the past.
      const moved = addSpan(addSpan(existing.dueDate, minus(old)), span);
      dueDate = moved < today ? today : moved;
    }
    const retimed = dueDate.getTime() !== existing.dueDate.getTime();
    existing.title = cycle.name;
    existing.set("repeatSpan", span);
    existing.dueDate = dueDate;
    // A new date earns fresh alerts.
    if (retimed) existing.set("stagesSent", []);
    await existing.save();
  }
}

/**
 * A reminder expires once its date passes, so a cycle reminder that rang
 * books the next one itself: one cycle after the last date, skipping ahead
 * whole cycles if the server was down, so the rhythm never drifts.
 */
export async function rollOverCycleReminders(today: Date) {
  const expired = await Reminder.find({
    sourceType: "cycle",
    status: "pending",
    dueDate: { $lt: today },
    nextReminder: { $exists: false },
    "repeatSpan.value": { $gte: 1 },
  });
  let created = 0;
  for (const reminder of expired) {
    const span = reminder.repeatSpan as Span;
    // Only cycles still on an active animal keep going.
    const live = await Animal.exists({
      _id: reminder.animal,
      status: "active",
      "customCycles._id": reminder.sourceId,
    });
    if (!live) {
      await Reminder.updateOne({ _id: reminder._id }, { $set: { nextReminder: null } });
      continue;
    }
    // Already booked (e.g. the cycle was saved again after it rang).
    const ahead = await Reminder.findOne({
      sourceType: "cycle",
      sourceId: reminder.sourceId,
      status: "pending",
      dueDate: { $gte: today },
    }).select("_id");
    let nextId = ahead?._id;
    if (!ahead) {
      let due = addSpan(reminder.dueDate, span);
      for (let i = 0; due < today && i < 1000; i += 1) due = addSpan(due, span);
      const next = await createReminder({
        animal: reminder.animal ?? undefined,
        type: reminder.type,
        title: reminder.title,
        notes: reminder.notes,
        dueDate: due,
        sourceType: "cycle",
        sourceId: reminder.sourceId ?? undefined,
        repeatSpan: { value: span.value, unit: span.unit },
      });
      nextId = next._id;
      created += 1;
    }
    await Reminder.updateOne(
      { _id: reminder._id },
      { $set: { nextReminder: nextId } },
    );
  }
  return created;
}
