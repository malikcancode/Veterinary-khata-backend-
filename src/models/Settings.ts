import { Schema, model, type InferSchemaType } from "mongoose";
import { LANGUAGES, SPECIES, type Species } from "./constants.js";

export type SpeciesRule = {
  heatCycleDays: number;
  pregnancyCheckDays: number;
  gestationDays: number;
  milkTracking: boolean;
};

/** Species-based averages; the owner can override any of them in Settings. */
export const DEFAULT_SPECIES_RULES: Record<Species, SpeciesRule> = {
  cow: {
    heatCycleDays: 21,
    pregnancyCheckDays: 45,
    gestationDays: 283,
    milkTracking: true,
  },
  buffalo: {
    heatCycleDays: 21,
    pregnancyCheckDays: 45,
    gestationDays: 310,
    milkTracking: true,
  },
  goat: {
    heatCycleDays: 21,
    pregnancyCheckDays: 35,
    gestationDays: 150,
    milkTracking: true,
  },
  sheep: {
    heatCycleDays: 17,
    pregnancyCheckDays: 35,
    gestationDays: 147,
    milkTracking: true,
  },
  dog: {
    heatCycleDays: 180,
    pregnancyCheckDays: 28,
    gestationDays: 63,
    milkTracking: false,
  },
  cat: {
    heatCycleDays: 21,
    pregnancyCheckDays: 21,
    gestationDays: 65,
    milkTracking: false,
  },
  other: {
    heatCycleDays: 21,
    pregnancyCheckDays: 40,
    gestationDays: 150,
    milkTracking: false,
  },
};

const ruleSchema = new Schema(
  {
    heatCycleDays: { type: Number, min: 1, max: 730, required: true },
    pregnancyCheckDays: { type: Number, min: 1, max: 365, required: true },
    gestationDays: { type: Number, min: 1, max: 730, required: true },
    milkTracking: { type: Boolean, default: false },
  },
  { _id: false },
);

const speciesRulesDefinition = Object.fromEntries(
  SPECIES.map((s) => [
    s,
    { type: ruleSchema, default: () => ({ ...DEFAULT_SPECIES_RULES[s] }) },
  ]),
);

const settingsSchema = new Schema(
  {
    key: { type: String, default: "farm", unique: true },
    farmName: { type: String, default: "My Farm", trim: true, maxlength: 120 },
    timezone: { type: String, default: "Asia/Karachi" },
    language: { type: String, enum: LANGUAGES, default: "en" },
    speciesRules: {
      type: new Schema(speciesRulesDefinition, { _id: false }),
      default: () => ({}),
    },
    reminderLeadDays: {
      type: [Number],
      default: [3, 1],
      validate: {
        validator: (v: number[]) =>
          v.length >= 1 && v.length <= 5 && v.every((n) => n >= 1 && n <= 60),
        message: "Lead days must be 1-5 values between 1 and 60",
      },
    },
    milkDropPercent: { type: Number, default: 20, min: 5, max: 90 },
    milkBaselineDays: { type: Number, default: 7, min: 3, max: 30 },
    notifications: {
      inApp: { type: Boolean, default: true },
      push: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: false },
    },
    notificationEmail: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    /** Digits with country code, e.g. 923001234567. */
    whatsappNumber: { type: String, trim: true, default: "" },
    /**
     * Milk sale price per litre, as a history: each entry applies from its
     * date until the next one, so a new price never rewrites past income.
     */
    milkPrices: {
      type: [
        new Schema(
          {
            from: { type: Date, required: true },
            price: { type: Number, required: true, min: 0, max: 100_000 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    /** When the reminder check last ran (cron, timer or catch-up). */
    lastReminderRunAt: { type: Date },
  },
  { timestamps: true },
);

export type SettingsDoc = InferSchemaType<typeof settingsSchema>;
export const Settings = model("Settings", settingsSchema);
