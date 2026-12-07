import { Schema, model, type InferSchemaType } from "mongoose";
import { BREEDING_TYPES, INSEMINATION_METHODS, PREGNANCY_RESULTS } from "./constants.js";

const breedingSchema = new Schema(
  {
    animal: { type: Schema.Types.ObjectId, ref: "Animal", required: true },
    type: { type: String, enum: BREEDING_TYPES, required: true },
    date: { type: Date, required: true },
    // insemination
    method: { type: String, enum: INSEMINATION_METHODS },
    sire: { type: String, trim: true, maxlength: 120, default: "" },
    technician: { type: String, trim: true, maxlength: 120, default: "" },
    // pregnancy check
    pregnancyResult: { type: String, enum: PREGNANCY_RESULTS },
    // birth
    offspringCount: { type: Number, min: 0, max: 20 },
    offspring: [{ type: Schema.Types.ObjectId, ref: "Animal" }],
    // follow-up dates that were scheduled from this event
    nextHeatDate: { type: Date },
    pregnancyCheckDate: { type: Date },
    expectedBirthDate: { type: Date },
    relatedInsemination: { type: Schema.Types.ObjectId, ref: "BreedingRecord" },
    notes: { type: String, maxlength: 2000, default: "" },
    clientId: { type: String },
  },
  { timestamps: true },
);

breedingSchema.index({ animal: 1, date: -1 });
breedingSchema.index({ type: 1, date: -1 });
breedingSchema.index({ clientId: 1 }, { unique: true, sparse: true });

export type BreedingRecordDoc = InferSchemaType<typeof breedingSchema>;
export const BreedingRecord = model("BreedingRecord", breedingSchema);
