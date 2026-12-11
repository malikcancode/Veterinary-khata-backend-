import { Reminder } from "../models/Reminder.js";
import { Settings } from "../models/Settings.js";
import { addDays, diffDays, formatDay, todayInZone } from "../utils/dates.js";
import {
  notify,
  sendSummaryEmail,
  type SummaryItem,
} from "../services/notification.service.js";
import { rollOverCycleReminders } from "../services/cycle-reminders.service.js";
import { getSettings, leadDays } from "../services/settings.service.js";
import {
  sendReminderWhatsApp,
  whatsappConfigured,
} from "../services/whatsapp.service.js";

/**
 * Which reminder stage a due date falls in. With leads [3, 1]:
 *   3-day stage: 1 < daysUntil <= 3     1-day stage: 0 <= daysUntil <= 1
 * A late run still catches a reminder inside its stage window; overdue items
 * are not re-notified (they stay visible on the dashboard).
 */
export function stageFor(daysUntil: number, leads: number[]): number | null {
  for (let i = 0; i < leads.length; i += 1) {
    const upper = leads[i]!;
    const lower = i === leads.length - 1 ? -1 : leads[i + 1]!;
    if (daysUntil <= upper && daysUntil > lower) return upper;
  }
  return null;
}

function dueLabel(daysUntil: number, due: Date) {
  if (daysUntil === 0) return `today (${formatDay(due)})`;
  if (daysUntil === 1) return `tomorrow (${formatDay(due)})`;
  return `in ${daysUntil} days (${formatDay(due)})`;
}

let running = false;

export async function runReminderStages(now = new Date()) {
  if (running) return { notified: 0, skipped: true };
  running = true;
  try {
    const settings = await getSettings();
    const leads = leadDays(settings);
    const today = todayInZone(settings.timezone, now);
    const horizon = addDays(today, leads[0]!);
    // Custom cycles keep repeating after each date passes.
    await rollOverCycleReminders(today);

    const candidates = await Reminder.find({
      status: "pending",
      dueDate: { $gte: today, $lte: horizon },
    }).populate<{
      animal: {
        _id: never;
        name?: string;
        tag: string;
        species: string;
      } | null;
    }>("animal", "name tag species");

    const summary: SummaryItem[] = [];
    for (const reminder of candidates) {
      const daysUntil = diffDays(reminder.dueDate, today);
      const lead = stageFor(daysUntil, leads);
      if (lead === null) continue;
      if (reminder.stagesSent.some((s) => s.lead === lead)) continue;

      // Claim the stage atomically so parallel runners never double-send.
      const claimed = await Reminder.updateOne(
        {
          _id: reminder._id,
          status: "pending",
          "stagesSent.lead": { $ne: lead },
        },
        { $push: { stagesSent: { lead, sentAt: new Date(), channels: [] } } },
      );
      if (claimed.modifiedCount === 0) continue;

      const animal = reminder.animal;
      const who = animal
        ? `${animal.name || "Tag " + animal.tag} · Tag ${animal.tag}`
        : "Farm task";
      const due = dueLabel(daysUntil, reminder.dueDate);
      const channels = await notify(
        {
          kind: "reminder",
          title: `${reminder.title} ${daysUntil <= 1 ? "soon" : "coming up"}`,
          body: `${who} — due ${due}`,
          link: "/reminders",
          reminder: reminder._id,
          animal: animal?._id,
          lead,
        },
        settings,
      );
      summary.push({ title: reminder.title, detail: who, due });
      await Reminder.updateOne(
        { _id: reminder._id, "stagesSent.lead": lead },
        { $set: { "stagesSent.$.channels": channels } },
      );
    }

    if (summary.length > 0) {
      const overdueCount = await Reminder.countDocuments({
        status: "pending",
        dueDate: { $lt: today },
      });
      const emailed = await sendSummaryEmail(
        settings,
        "These farm tasks are coming up:",
        summary,
        overdueCount,
      );
      if (emailed) {
        await Reminder.updateMany(
          {
            _id: { $in: candidates.map((c) => c._id) },
            "stagesSent.0": { $exists: true },
          },
          { $addToSet: { "stagesSent.$[s].channels": "email" } },
          {
            arrayFilters: [
              { "s.sentAt": { $gte: new Date(now.getTime() - 60_000) } },
            ],
          },
        );
      }
    }
    if (
      summary.length > 0 &&
      settings.notifications?.whatsapp &&
      (await whatsappConfigured()) &&
      settings.whatsappNumber
    ) {
      try {
        await sendReminderWhatsApp(
          settings.whatsappNumber,
          settings.farmName || "Your farm",
          summary,
        );
        await Reminder.updateMany(
          {
            _id: { $in: candidates.map((c) => c._id) },
            "stagesSent.0": { $exists: true },
          },
          { $addToSet: { "stagesSent.$[s].channels": "whatsapp" } },
          {
            arrayFilters: [
              { "s.sentAt": { $gte: new Date(now.getTime() - 60_000) } },
            ],
          },
        );
      } catch (error) {
        console.warn("WhatsApp reminder failed:", (error as Error).message);
      }
    }
    return { notified: summary.length, skipped: false };
  } finally {
    running = false;
  }
}

/**
 * Runs the reminder check unless one ran within `maxAgeMs`. The claim is a
 * single atomic update, so parallel serverless instances never both run it.
 * Used as a catch-up when the app is opened, in case a cron run was missed.
 */
export async function runIfDue(maxAgeMs: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - maxAgeMs);
  const claimed = await Settings.findOneAndUpdate(
    {
      key: "farm",
      $or: [
        { lastReminderRunAt: { $exists: false } },
        { lastReminderRunAt: null },
        { lastReminderRunAt: { $lt: cutoff } },
      ],
    },
    { $set: { lastReminderRunAt: now } },
  ).select("_id");
  if (!claimed) return null;
  return runReminderStages(now);
}

/** Always runs (cron, manual check) and records the time. */
export async function runNow(now = new Date()) {
  await Settings.updateOne(
    { key: "farm" },
    { $set: { lastReminderRunAt: now } },
  );
  return runReminderStages(now);
}

let timer: NodeJS.Timeout | null = null;

export function startReminderScheduler(intervalMinutes: number) {
  const tick = () =>
    runNow().catch((error) =>
      console.error("Reminder scheduler failed", error),
    );
  void tick();
  timer = setInterval(tick, intervalMinutes * 60_000);
  timer.unref();
  console.log(`Reminder scheduler running every ${intervalMinutes} min`);
}

export function stopReminderScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
