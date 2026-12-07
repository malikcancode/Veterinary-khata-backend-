import mongoose from "mongoose";
import { connectDb } from "./db.js";
import { env } from "./env.js";
import { bootstrapData } from "../services/seed.service.js";

let ready: Promise<void> | null = null;

/** Connect DB + seed once (safe for serverless cold starts). */
export function ensureReady(): Promise<void> {
  if (env.configError) return Promise.reject(new Error(env.configError));
  if (mongoose.connection.readyState === 1) return Promise.resolve();
  if (!ready) {
    ready = (async () => {
      await connectDb(env.mongoUri);
      await bootstrapData();
    })().catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}
