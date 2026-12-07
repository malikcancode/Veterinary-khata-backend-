import { Schema, model, type InferSchemaType } from "mongoose";
import { HEALTH_TYPES } from "./constants.js";

const healthSchema = new Schema(
  {
    animal: { type: Schema.Types.ObjectId, ref: "Animal", required: true },
    type: { type: String, enum: HEALTH_TYPES, required: true },
    date: { type: Date, required: true },
    title: { type: String, trim: true, maxlength: 120, default: "" },
    medicine: { type: String, trim: true, maxlength: 120, default: "" },
    dose: { type: String, trim: true, maxlength: 60, default: "" },
    vet: { type: String, trim: true, maxlength: 120, default: "" },
    cost: { type: Number, min: 0 },
    nextDueDate: { type: Date },
    repeatEveryDays: { type: Number, min: 1, max: 3650 },
    notes: { type: String, maxlength: 2000, default: "" },
    followUpReminder: { type: Schema.Types.ObjectId, ref: "Reminder" },
    clientId: { type: String },
  },
  { timestamps: true },
);

healthSchema.index({ animal: 1, date: -1 });
healthSchema.index({ type: 1, date: -1 });
healthSchema.index({ clientId: 1 }, { unique: true, sparse: true });

export type HealthRecordDoc = InferSchemaType<typeof healthSchema>;
export const HealthRecord = model("HealthRecord", healthSchema);
