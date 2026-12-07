/**
 * Smart scheduling: turns a recorded activity into the follow-up reminders
 * described in the product spec (section 4). Suggested dates come from the
 * farm's species-based averages; any date the owner edited before saving
 * is used instead of the computed one.
 */
import type { Types } from "mongoose";
import { BreedingRecord } from "../models/BreedingRecord.js";
import type { HealthType } from "../models/constants.js";
import { addDays, addSpan, diffDays, spanDays, toDay } from "../utils/dates.js";
import {
  cancelPending,
  completePending,
  completeReminder,
  createReminder,
} from "./reminder.service.js";
import {
  cycleFor,
  getSettings,
  type FarmSettings,
  type OwnCycle,
} from "./settings.service.js";
import { Reminder } from "../models/Reminder.js";

type AnimalLike = { _id: Types.ObjectId; species: string; ownCycle?: OwnCycle };

export type BreedingSuggestions = {
  nextHeatDate?: Date;
  pregnancyCheckDate?: Date;
  expectedBirthDate?: Date;
};

async function latestInsemination(
  animalId: Types.ObjectId | string,
  onOrBefore: Date,
) {
  return BreedingRecord.findOne({
    animal: animalId,
    type: "insemination",
    date: { $lte: onOrBefore },
  }).sort({ date: -1, createdAt: -1 });
}

/** First projected heat strictly after `after`, counting whole cycles from `from`. */
function projectHeat(from: Date, after: Date, cycleDays: number): Date {
  const elapsed = Math.max(0, diffDays(after, from));
  const cycles = Math.floor(elapsed / cycleDays) + 1;
  return addDays(from, cycles * cycleDays);
}

export async function suggestBreeding(
  animal: AnimalLike,
  type: string,
  date: Date,
  pregnancyResult?: string,
  settings?: FarmSettings,
): Promise<BreedingSuggestions> {
  const s = settings ?? (await getSettings());
  const cycle = cycleFor(s, animal.species, animal.ownCycle);
  switch (type) {
    case "heat":
      return { nextHeatDate: addSpan(date, cycle.heat) };
    case "insemination":
      return {
        pregnancyCheckDate: addSpan(date, cycle.pregnancyCheck),
        expectedBirthDate: addSpan(date, cycle.gestation),
      };
    case "pregnancy_check": {
      const insem = await latestInsemination(animal._id, date);
      if (pregnancyResult === "not_pregnant") {
        return {
          nextHeatDate: insem
            ? projectHeat(insem.date, date, spanDays(cycle.heat))
            : addSpan(date, cycle.heat),
        };
      }
      if (pregnancyResult === "pregnant" && insem) {
        return { expectedBirthDate: addSpan(insem.date, cycle.gestation) };
      }
      return {};
    }
    default:
      return {};
  }
}

export function suggestHealthNextDue(
  date: Date,
  repeatEveryDays?: number,
): Date | undefined {
  return repeatEveryDays ? addDays(date, repeatEveryDays) : undefined;
}

type BreedingRecordDoc = InstanceType<typeof BreedingRecord>;

/** Applies section-4 rules for a freshly saved breeding record. */
export async function applyBreedingRules(
  record: BreedingRecordDoc,
  animal: AnimalLike,
  overrides: BreedingSuggestions,
  /** Follow-ups the owner chose not to turn into reminders. */
  skip: ReadonlySet<keyof BreedingSuggestions> = new Set(),
) {
  const settings = await getSettings();
  const suggested = await suggestBreeding(
    animal,
    record.type,
    record.date,
    record.pregnancyResult ?? undefined,
    settings,
  );
  const pick = <K extends keyof BreedingSuggestions>(key: K) =>
    skip.has(key) ? undefined : (overrides[key] ?? suggested[key]);
  const base = {
    animal: animal._id,
    sourceType: "breeding" as const,
    sourceId: record._id,
  };

  switch (record.type) {
    case "heat": {
      // The observed heat satisfies any expected-heat reminder.
      await completePending({ animal: animal._id, types: ["heat"] });
      const next = pick("nextHeatDate");
      if (next) {
        record.nextHeatDate = next;
        await createReminder({ ...base, type: "heat", dueDate: next });
      }
      break;
    }
    case "insemination": {
      await completePending({ animal: animal._id, types: ["heat"] });
      // A new insemination supersedes any earlier, still-open pregnancy plan.
      await cancelPending(
        { animal: animal._id, types: ["pregnancy_check", "birth"] },
        "Superseded by a newer insemination",
      );
      const check = pick("pregnancyCheckDate");
      const birth = pick("expectedBirthDate");
      if (check) {
        record.pregnancyCheckDate = check;
        await createReminder({
          ...base,
          type: "pregnancy_check",
          dueDate: check,
        });
      }
      if (birth) {
        record.expectedBirthDate = birth;
        await createReminder({ ...base, type: "birth", dueDate: birth });
      }
      break;
    }
    case "pregnancy_check": {
      const insem = await latestInsemination(animal._id, record.date);
      if (insem) record.relatedInsemination = insem._id;
      await completePending({ animal: animal._id, types: ["pregnancy_check"] });

      if (record.pregnancyResult === "not_pregnant") {
        await cancelPending(
          { animal: animal._id, types: ["birth"] },
          "Pregnancy check: not pregnant",
        );
        const next = pick("nextHeatDate");
        if (next) {
          record.nextHeatDate = next;
          await cancelPending(
            { animal: animal._id, types: ["heat"] },
            "Rescheduled after pregnancy check",
          );
          await createReminder({ ...base, type: "heat", dueDate: next });
        }
      } else if (record.pregnancyResult === "pregnant") {
        const birth = pick("expectedBirthDate");
        if (birth) {
          record.expectedBirthDate = birth;
          const pendingBirth = await Reminder.findOne({
            animal: animal._id,
            type: "birth",
            status: "pending",
          });
          if (pendingBirth) {
            pendingBirth.dueDate = birth;
            pendingBirth.set("stagesSent", []);
            await pendingBirth.save();
          } else {
            await createReminder({ ...base, type: "birth", dueDate: birth });
          }
        }
        // A confirmed pregnancy means no heat is expected.
        await cancelPending(
          { animal: animal._id, types: ["heat"] },
          "Animal confirmed pregnant",
        );
      }
      break;
    }
    case "birth": {
      await completePending({
        animal: animal._id,
        types: ["birth", "pregnancy_check"],
      });
      break;
    }
  }
  await record.save();
  return record;
}

type HealthRecordLike = {
  _id: Types.ObjectId;
  type: HealthType;
  date: Date;
  title?: string | null;
  medicine?: string | null;
  nextDueDate?: Date | null;
  repeatEveryDays?: number | null;
  followUpReminder?: Types.ObjectId | null;
  save: () => Promise<unknown>;
};

/**
 * Health rules: the logged activity completes the matching open reminder
 * (explicitly passed, or any of the same type due within a week), and a
 * follow-up reminder is created when a next-due date is provided.
 */
export async function applyHealthRules(
  record: HealthRecordLike,
  animal: AnimalLike,
  completesReminderId?: string,
) {
  const createsFollowUp = Boolean(record.nextDueDate);
  // Collect targets first so a repeat spawned below is never auto-completed.
  const matches = await Reminder.find({
    animal: animal._id,
    type: record.type,
    status: "pending",
    dueDate: { $lte: addDays(toDay(record.date), 7) },
  }).select("_id");
  const ids = new Set(matches.map((m) => String(m._id)));
  if (completesReminderId) {
    const target =
      await Reminder.findById(completesReminderId).select("_id status");
    if (target?.status === "pending") ids.add(String(target._id));
  }
  for (const id of ids) {
    await completeReminder(id, { skipRepeat: createsFollowUp });
  }

  if (record.nextDueDate) {
    const label = record.title || record.medicine;
    const reminder = await createReminder({
      animal: animal._id,
      type: record.type,
      title: label ? `${titleFor(record.type)} · ${label}` : undefined,
      dueDate: record.nextDueDate,
      sourceType: "health",
      sourceId: record._id,
      repeatEveryDays: record.repeatEveryDays ?? undefined,
    });
    record.followUpReminder = reminder._id;
    await record.save();
  }
}

function titleFor(type: HealthType): string {
  return {
    vaccination: "Vaccination due",
    treatment: "Treatment follow-up",
    checkup: "Checkup due",
    deworming: "Deworming due",
  }[type];
}
