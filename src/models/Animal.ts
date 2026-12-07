import { Schema, model, type InferSchemaType } from "mongoose";
import { ANIMAL_STATUSES, CYCLE_UNITS, GENDERS, SPECIES } from "./constants.js";

/** A length of time in days or calendar months. */
const span = new Schema(
  {
    value: { type: Number, min: 1, max: 730, required: true },
    unit: { type: String, enum: CYCLE_UNITS, default: "days" },
  },
  { _id: false },
);

const animalSchema = new Schema(
  {
    tag: { type: String, required: true, trim: true, maxlength: 40 },
    name: { type: String, trim: true, maxlength: 80, default: "" },
    species: { type: String, enum: SPECIES, required: true },
    breed: { type: String, trim: true, maxlength: 80, default: "" },
    gender: { type: String, enum: GENDERS, required: true },
    birthDate: { type: Date },
    mother: { type: Schema.Types.ObjectId, ref: "Animal" },
    motherTag: { type: String, trim: true, maxlength: 40, default: "" },
    photoUrl: { type: String, default: "" },
    notes: { type: String, maxlength: 2000, default: "" },
    status: { type: String, enum: ANIMAL_STATUSES, default: "active" },
    // This animal's own cycle lengths; an empty one uses the species default.
    ownCycle: {
      type: new Schema(
        {
          heat: { type: span, default: null },
          pregnancyCheck: { type: span, default: null },
          gestation: { type: span, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    // Owner-named cycles, e.g. "Hoof trimming every 3 months".
    customCycles: {
      type: [
        new Schema({
          name: { type: String, trim: true, maxlength: 60, required: true },
          value: { type: Number, min: 1, max: 730, required: true },
          unit: { type: String, enum: CYCLE_UNITS, default: "days" },
        }),
      ],
      default: [],
    },
    statusDate: { type: Date },
    birthRecord: { type: Schema.Types.ObjectId, ref: "BreedingRecord" },
    clientId: { type: String },
  },
  { timestamps: true },
);

animalSchema.index(
  { tag: 1 },
  { unique: true, collation: { locale: "en", strength: 2 } },
);
animalSchema.index({ clientId: 1 }, { unique: true, sparse: true });
animalSchema.index({ species: 1, status: 1 });
animalSchema.index({ mother: 1 });

export type AnimalDoc = InferSchemaType<typeof animalSchema>;
export const Animal = model("Animal", animalSchema);
