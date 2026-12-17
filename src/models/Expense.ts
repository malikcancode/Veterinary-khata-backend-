import { Schema, model, type InferSchemaType } from "mongoose";

/**
 * One farm expense (fodder, feed, medicine, labour…). `category` is one of
 * the preset keys the admin offers (see EXPENSE_PRESETS) or the owner's own
 * text, so new kinds of cost need no code change.
 */
const expenseSchema = new Schema(
  {
    date: { type: Date, required: true },
    category: { type: String, required: true, trim: true, maxlength: 40 },
    amount: { type: Number, required: true, min: 0, max: 100_000_000 },
    notes: { type: String, trim: true, maxlength: 300, default: "" },
    clientId: { type: String },
  },
  { timestamps: true },
);

expenseSchema.index({ date: -1 });
expenseSchema.index({ clientId: 1 }, { unique: true, sparse: true });

export type ExpenseDoc = InferSchemaType<typeof expenseSchema>;
export const Expense = model("Expense", expenseSchema);
