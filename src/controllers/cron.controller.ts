import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { waitUntil } from "@vercel/functions";
import { env } from "../config/env.js";
import { runIfDue, runNow } from "../jobs/reminder-scheduler.js";

/** How stale the last check may get before opening the app triggers one. */
const CATCH_UP_MS = 3 * 60 * 60 * 1000;

function sameSecret(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * GET /api/cron/reminders — called by Vercel Cron (see vercel.json) or any
 * outside cron service. Sends due reminder alerts on every channel and books
 * the next date of custom cycles. Protected by CRON_SECRET.
 */
export async function cronReminders(req: Request, res: Response) {
  if (!env.cronSecret) {
    return res
      .status(503)
      .json({ error: { message: "CRON_SECRET is not set on the server" } });
  }
  const header = req.get("authorization") ?? "";
  if (!sameSecret(header, `Bearer ${env.cronSecret}`)) {
    return res.status(401).json({ error: { message: "Not allowed" } });
  }
  const result = await runNow();
  res.json({ ok: true, ...result, ranAt: new Date().toISOString() });
}

/**
 * Safety net for serverless hosting: if no check has run for a few hours
 * (a cron run was skipped or failed), the next time the admin uses the app
 * one runs in the background, after the response is sent.
 */
export function catchUpReminders(_req: Request, _res: Response, next: NextFunction) {
  if (env.isVercel) {
    waitUntil(
      runIfDue(CATCH_UP_MS).catch((error: unknown) =>
        console.error("Catch-up reminder check failed", error),
      ),
    );
  }
  next();
}
