import { Schema, model, type InferSchemaType } from "mongoose";

const milkSchema = new Schema(
  {
    animal: { type: Schema.Types.ObjectId, ref: "Animal", required: true },
    date: { type: Date, required: true },
    morning: { type: Number, min: 0, max: 200, default: 0 },
    evening: { type: Number, min: 0, max: 200, default: 0 },
    total: { type: Number, min: 0, default: 0 },
    notes: { type: String, maxlength: 500, default: "" },
    dropAlert: {
      percent: Number,
      baseline: Number,
    },
    clientId: { type: String },
  },
  { timestamps: true },
);

milkSchema.pre("validate", function () {
  this.total = Math.round(((this.morning ?? 0) + (this.evening ?? 0)) * 100) / 100;
});

milkSchema.index({ animal: 1, date: 1 }, { unique: true });
milkSchema.index({ date: -1 });
milkSchema.index({ clientId: 1 }, { unique: true, sparse: true });

export type MilkRecordDoc = InferSchemaType<typeof milkSchema>;
export const MilkRecord = model("MilkRecord", milkSchema);
