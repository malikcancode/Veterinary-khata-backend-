import { Schema, model, type InferSchemaType } from "mongoose";
import { NOTIFICATION_KINDS } from "./constants.js";

const notificationSchema = new Schema(
  {
    kind: { type: String, enum: NOTIFICATION_KINDS, required: true },
    title: { type: String, required: true },
    body: { type: String, default: "" },
    link: { type: String, default: "" },
    reminder: { type: Schema.Types.ObjectId, ref: "Reminder" },
    animal: { type: Schema.Types.ObjectId, ref: "Animal" },
    lead: { type: Number },
    read: { type: Boolean, default: false },
  },
  { timestamps: true },
);

notificationSchema.index({ read: 1, createdAt: -1 });
// Keep the in-app feed bounded: drop notifications after 180 days.
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 3600 });

export type NotificationDoc = InferSchemaType<typeof notificationSchema>;
export const Notification = model("Notification", notificationSchema);
