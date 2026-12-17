import { z } from "zod";
import {
  ANIMAL_STATUSES,
  BREEDING_TYPES,
  CYCLE_MAX,
  CYCLE_UNITS,
  GENDERS,
  HEALTH_TYPES,
  INSEMINATION_METHODS,
  LANGUAGES,
  PREGNANCY_RESULTS,
  REMINDER_TYPES,
  SPECIES,
} from "../models/constants.js";
import { isValidTimeZone } from "../utils/dates.js";
import {
  clientId,
  day,
  objectId,
  optionalDay,
  optionalId,
  optionalNumber,
  text,
} from "./common.js";

/* ---------- auth ---------- */
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(1, "Password is required").max(200),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z
    .string()
    .min(8, "New password must be at least 8 characters")
    .max(200),
});

/* ---------- animals ---------- */
/** A cycle length: up to 730 days or 24 months. */
const cycleSpan = z
  .object({
    value: z.coerce.number().int("Whole numbers only").min(1, "At least 1"),
    unit: z.enum(CYCLE_UNITS).default("days"),
  })
  .refine((s) => s.value <= CYCLE_MAX[s.unit], {
    message: "Up to 730 days or 24 months",
    path: ["value"],
  });

const animalFields = {
  tag: text(40).min(1, "Tag number is required"),
  name: text(80).optional(),
  species: z.enum(SPECIES, { message: "Choose a species" }),
  breed: text(80).optional(),
  gender: z.enum(GENDERS, { message: "Choose a gender" }),
  birthDate: optionalDay,
  mother: optionalId,
  motherTag: text(40).optional(),
  photoUrl: text(300).optional(),
  notes: text(2000).optional(),
  status: z.enum(ANIMAL_STATUSES).optional(),
  statusDate: optionalDay,
  ownCycle: z
    .object({
      heat: cycleSpan.nullable().optional(),
      pregnancyCheck: cycleSpan.nullable().optional(),
      gestation: cycleSpan.nullable().optional(),
    })
    .optional(),
  customCycles: z
    .array(
      cycleSpan.and(
        z.object({
          id: optionalId,
          name: text(60).min(1, "Name the cycle"),
          /** First reminder date for a new cycle; defaults to today + the cycle. */
          startDate: optionalDay,
        }),
      ),
    )
    .max(20, "Up to 20 custom cycles")
    .optional(),
};

export const createAnimalSchema = z.object({
  ...animalFields,
  birthRecordId: optionalId,
  clientId,
});

export const updateAnimalSchema = z.object(animalFields).partial();

export const listAnimalsQuery = z.object({
  q: z.string().trim().max(80).optional(),
  species: z.enum(SPECIES).optional(),
  status: z.enum(ANIMAL_STATUSES).optional(),
  gender: z.enum(GENDERS).optional(),
  milkable: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/* ---------- health ---------- */
const healthFields = {
  animal: objectId,
  type: z.enum(HEALTH_TYPES, { message: "Choose a care type" }),
  date: day,
  title: text(120).optional(),
  medicine: text(120).optional(),
  dose: text(60).optional(),
  vet: text(120).optional(),
  cost: optionalNumber(0, 100_000_000),
  nextDueDate: optionalDay,
  repeatEveryDays: optionalNumber(1, 3650),
  notes: text(2000).optional(),
};

export const createHealthSchema = z
  .object({ ...healthFields, completesReminderId: optionalId, clientId })
  .refine((v) => !v.nextDueDate || v.nextDueDate >= v.date, {
    message: "Next due date must be on or after the record date",
    path: ["nextDueDate"],
  });

export const updateHealthSchema = z
  .object(healthFields)
  .omit({ animal: true })
  .partial();

/* ---------- breeding ---------- */
const breedingFields = {
  animal: objectId,
  type: z.enum(BREEDING_TYPES, { message: "Choose a breeding event" }),
  date: day,
  method: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(INSEMINATION_METHODS).optional(),
  ),
  sire: text(120).optional(),
  technician: text(120).optional(),
  pregnancyResult: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(PREGNANCY_RESULTS).optional(),
  ),
  offspringCount: optionalNumber(0, 20),
  notes: text(2000).optional(),
  nextHeatDate: optionalDay,
  pregnancyCheckDate: optionalDay,
  expectedBirthDate: optionalDay,
};

export const createBreedingSchema = z
  .object({
    ...breedingFields,
    clientId,
    // Follow-up reminders the owner chose not to set.
    skipFollowUps: z
      .array(
        z.enum(["nextHeatDate", "pregnancyCheckDate", "expectedBirthDate"]),
      )
      .max(3)
      .optional(),
  })
  .refine((v) => v.type !== "pregnancy_check" || Boolean(v.pregnancyResult), {
    message: "Pregnancy check needs a result",
    path: ["pregnancyResult"],
  });

export const updateBreedingSchema = z
  .object(breedingFields)
  .pick({
    date: true,
    method: true,
    sire: true,
    technician: true,
    offspringCount: true,
    notes: true,
  })
  .partial();

export const suggestQuery = z.object({
  animal: objectId,
  type: z.enum([...BREEDING_TYPES, ...HEALTH_TYPES] as [string, ...string[]]),
  date: day,
  pregnancyResult: z.enum(PREGNANCY_RESULTS).optional(),
  repeatEveryDays: z.coerce.number().int().min(1).max(3650).optional(),
});

/* ---------- milk ---------- */
const litres = z.preprocess(
  (v) => (v === "" || v === null ? 0 : v),
  z.coerce.number().min(0).max(200),
);

export const upsertMilkSchema = z.object({
  animal: objectId,
  date: day,
  morning: litres.optional(),
  evening: litres.optional(),
  notes: text(500).optional(),
  clientId,
});

export const bulkMilkSchema = z.object({
  date: day,
  entries: z
    .array(
      z.object({
        animal: objectId,
        morning: litres.optional(),
        evening: litres.optional(),
      }),
    )
    .min(1, "Add at least one entry")
    .max(500),
  clientId,
});

export const milkStatsQuery = z.object({
  from: day.optional(),
  to: day.optional(),
  animal: objectId.optional(),
});

/* ---------- reminders ---------- */
export const createReminderSchema = z.object({
  animal: optionalId,
  type: z.enum(REMINDER_TYPES).default("custom"),
  title: text(160).optional(),
  notes: text(2000).optional(),
  dueDate: day,
  repeatEveryDays: optionalNumber(1, 3650),
  clientId,
});

export const updateReminderSchema = z
  .object({
    title: text(160).min(1),
    notes: text(2000),
    dueDate: day,
    repeatEveryDays: optionalNumber(1, 3650),
  })
  .partial();

export const listRemindersQuery = z.object({
  status: z.enum(["pending", "done", "cancelled", "all"]).optional(),
  window: z
    .enum(["overdue", "today", "tomorrow", "week", "upcoming", "all"])
    .optional(),
  type: z.enum(REMINDER_TYPES).optional(),
  animal: objectId.optional(),
  from: day.optional(),
  to: day.optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  // active: due today or later; history: date passed (expired) or cancelled.
  view: z.enum(["active", "history"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
});

/* ---------- settings ---------- */
const speciesRule = z
  .object({
    heatCycleDays: z.coerce.number().int().min(1).max(730),
    pregnancyCheckDays: z.coerce.number().int().min(1).max(365),
    gestationDays: z.coerce.number().int().min(1).max(730),
    milkTracking: z.boolean(),
  })
  .partial();

export const updateSettingsSchema = z
  .object({
    farmName: text(120).min(1),
    timezone: z.string().refine(isValidTimeZone, "Unknown time zone"),
    language: z.enum(LANGUAGES),
    speciesRules: z.partialRecord(z.enum(SPECIES), speciesRule),
    reminderLeadDays: z
      .array(z.coerce.number().int().min(1).max(60))
      .min(1)
      .max(5),
    milkDropPercent: z.coerce.number().int().min(5).max(90),
    milkBaselineDays: z.coerce.number().int().min(3).max(30),
    notifications: z
      .object({
        inApp: z.boolean(),
        push: z.boolean(),
        email: z.boolean(),
        whatsapp: z.boolean(),
      })
      .partial(),
    notificationEmail: z.union([
      z.literal(""),
      z.string().trim().toLowerCase().email(),
    ]),
    whatsappNumber: z
      .string()
      .trim()
      .transform((v) => {
        let d = v.replace(/[^\d]/g, "");
        if (d.startsWith("00")) d = d.slice(2);
        return d;
      })
      .refine((d) => d === "" || /^[1-9]\d{7,14}$/.test(d), {
        message: "Enter the number with country code, e.g. 92 300 1234567",
      }),
  })
  .partial();

/* ---------- push ---------- */
export const pushSubscribeSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});

export const pushUnsubscribeSchema = z.object({ endpoint: z.string().url() });

/* ---------- income & expenses ---------- */
const money = z.coerce.number().min(0, "Amount cannot be negative").max(100_000_000);

export const createExpenseSchema = z.object({
  date: day,
  category: text(40).min(1, "Choose or type an expense type"),
  amount: money.refine((v) => v > 0, "Enter an amount above 0"),
  notes: text(300).optional(),
  clientId,
});

export const updateExpenseSchema = createExpenseSchema
  .omit({ clientId: true })
  .partial();

export const listExpensesQuery = z.object({
  from: day.optional(),
  to: day.optional(),
  category: text(40).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const financeSummaryQuery = z.object({
  from: day.optional(),
  to: day.optional(),
  group: z.enum(["day", "month"]).optional(),
});

export const milkPriceSchema = z.object({
  price: z.coerce.number().min(0, "Price cannot be negative").max(100_000),
  /** First day the price applies; defaults to today. */
  from: day.optional(),
});
