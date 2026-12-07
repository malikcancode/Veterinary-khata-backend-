export const SPECIES = ["cow", "buffalo", "goat", "sheep", "dog", "cat", "other"] as const;
export type Species = (typeof SPECIES)[number];

/** Species where milk tracking is relevant by default. */
export const DAIRY_SPECIES: Species[] = ["cow", "buffalo", "goat", "sheep"];

export const GENDERS = ["female", "male"] as const;
export const ANIMAL_STATUSES = ["active", "sold", "deceased"] as const;

/** Units an owner can use for an animal's cycle lengths. */
export const CYCLE_UNITS = ["days", "months"] as const;
export type CycleUnit = (typeof CYCLE_UNITS)[number];
/** Longest cycle allowed, per unit. */
export const CYCLE_MAX = { days: 730, months: 24 } as const;

export const HEALTH_TYPES = ["vaccination", "treatment", "checkup", "deworming"] as const;
export type HealthType = (typeof HEALTH_TYPES)[number];

export const BREEDING_TYPES = ["heat", "insemination", "pregnancy_check", "birth"] as const;
export type BreedingType = (typeof BREEDING_TYPES)[number];

export const PREGNANCY_RESULTS = ["pregnant", "not_pregnant", "inconclusive"] as const;
export const INSEMINATION_METHODS = ["natural", "artificial"] as const;

export const REMINDER_TYPES = [
  "heat",
  "pregnancy_check",
  "birth",
  "vaccination",
  "treatment",
  "checkup",
  "deworming",
  "milk_check",
  "custom",
] as const;
export type ReminderType = (typeof REMINDER_TYPES)[number];

export const REMINDER_STATUSES = ["pending", "done", "cancelled"] as const;
export const REMINDER_SOURCES = ["health", "breeding", "milk", "manual", "cycle"] as const;

export const NOTIFICATION_KINDS = ["reminder", "milk_drop", "system"] as const;
export const LANGUAGES = ["en", "ur"] as const;
