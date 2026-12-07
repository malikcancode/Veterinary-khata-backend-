import { Schema, model } from "mongoose";

const pushSubscriptionSchema = new Schema(
  {
    endpoint: { type: String, required: true, unique: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    userAgent: { type: String, default: "" },
    lastSuccessAt: Date,
  },
  { timestamps: true },
);

export const PushSubscriptionModel = model("PushSubscription", pushSubscriptionSchema);
