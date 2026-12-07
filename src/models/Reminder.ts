import { Schema, model, type InferSchemaType } from "mongoose";
import {
  CYCLE_UNITS,
  REMINDER_SOURCES,
  REMINDER_STATUSES,
  REMINDER_TYPES,
} from "./constants.js";

const stageSchema = new Schema(
  {
    lead: { type: Number, required: true },
    sentAt: { type: Date, required: true },
    channels: [{ type: String }],
  },
  { _id: false },
);

/** Repeat length for cycle reminders, which may be counted in calendar months. */
const repeatSpanSchema = new Schema(
  {
    value: { type: Number, min: 1, max: 730, required: true },
    unit: { type: String, enum: CYCLE_UNITS, default: "days" },
  },
  { _id: false },
);

const reminderSchema = new Schema(
  {
    animal: { type: Schema.Types.ObjectId, ref: "Animal" },
    type: { type: String, enum: REMINDER_TYPES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    notes: { type: String, maxlength: 2000, default: "" },
    dueDate: { type: Date, required: true },
    status: { type: String, enum: REMINDER_STATUSES, default: "pending" },
    completedAt: { type: Date },
    cancelledAt: { type: Date },
    cancelReason: { type: String, default: "" },
    sourceType: { type: String, enum: REMINDER_SOURCES, default: "manual" },
    sourceId: { type: Schema.Types.ObjectId },
    repeatEveryDays: { type: Number, min: 1, max: 3650 },
    repeatSpan: { type: repeatSpanSchema, default: undefined },
    nextReminder: { type: Schema.Types.ObjectId, ref: "Reminder" },
    stagesSent: { type: [stageSchema], default: [] },
    clientId: { type: String },
  },
  { timestamps: true },
);

reminderSchema.index({ status: 1, dueDate: 1 });
reminderSchema.index({ animal: 1, status: 1, type: 1 });
reminderSchema.index({ sourceType: 1, sourceId: 1 });
reminderSchema.index({ clientId: 1 }, { unique: true, sparse: true });

export type ReminderDoc = InferSchemaType<typeof reminderSchema>;
export const Reminder = model("Reminder", reminderSchema);
