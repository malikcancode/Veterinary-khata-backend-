import nodemailer, { type Transporter } from "nodemailer";
import * as webpush from "web-push";
import type { Types } from "mongoose";
import { env } from "../config/env.js";
import { Notification } from "../models/Notification.js";
import { PushSubscriptionModel } from "../models/PushSubscription.js";
import { User } from "../models/User.js";
import type { FarmSettings } from "./settings.service.js";

let transporter: Transporter | null = null;
let vapidReady = false;

export function emailConfigured() {
  return Boolean(env.smtp.host && env.smtp.from);
}

export function pushConfigured() {
  return Boolean(env.vapid.publicKey && env.vapid.privateKey);
}

function getTransporter(): Transporter | null {
  if (!emailConfigured()) return null;
  transporter ??= nodemailer.createTransport({
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.secure,
    auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
  });
  return transporter;
}

function ensureVapid(): boolean {
  if (!pushConfigured()) return false;
  if (!vapidReady) {
    webpush.setVapidDetails(env.vapid.subject, env.vapid.publicKey, env.vapid.privateKey);
    vapidReady = true;
  }
  return true;
}

export async function recipientEmail(settings: FarmSettings): Promise<string> {
  if (settings.notificationEmail) return settings.notificationEmail;
  const admin = await User.findOne().select("email").lean();
  return admin?.email ?? "";
}

export async function sendEmail(to: string, subject: string, text: string, html: string) {
  const tx = getTransporter();
  if (!tx) throw new Error("Email is not configured on the server (SMTP_HOST / MAIL_FROM)");
  if (!to) throw new Error("No notification email address is set");
  await tx.sendMail({ from: env.smtp.from, to, subject, text, html });
}

export type PushPayload = { title: string; body: string; url?: string; tag?: string };

/** Sends to every stored subscription; prunes subscriptions the push service rejects as gone. */
export async function sendPushToAll(payload: PushPayload): Promise<number> {
  if (!ensureVapid()) return 0;
  const subs = await PushSubscriptionModel.find().lean();
  let delivered = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.keys!.p256dh, auth: sub.keys!.auth } },
          JSON.stringify(payload),
          { TTL: 24 * 3600 },
        );
        delivered += 1;
        await PushSubscriptionModel.updateOne({ _id: sub._id }, { lastSuccessAt: new Date() });
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await PushSubscriptionModel.deleteOne({ _id: sub._id });
        } else {
          console.warn("Push delivery failed", status ?? (error as Error).message);
        }
      }
    }),
  );
  return delivered;
}

export type NotifyInput = {
  kind: "reminder" | "milk_drop" | "system";
  title: string;
  body: string;
  link?: string;
  reminder?: Types.ObjectId;
  animal?: Types.ObjectId;
  lead?: number;
};

/** In-app + push for a single event. Returns the channels used. Email is batched by callers. */
export async function notify(input: NotifyInput, settings: FarmSettings): Promise<string[]> {
  const channels: string[] = [];
  if (settings.notifications?.inApp !== false) {
    await Notification.create(input);
    channels.push("in_app");
  }
  if (settings.notifications?.push) {
    const sent = await sendPushToAll({
      title: input.title,
      body: input.body,
      url: input.link,
      tag: input.reminder ? `reminder-${String(input.reminder)}-${input.lead ?? ""}` : undefined,
    });
    if (sent > 0) channels.push("push");
  }
  return channels;
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export type SummaryItem = { title: string; detail: string; due: string };

export async function sendSummaryEmail(
  settings: FarmSettings,
  heading: string,
  items: SummaryItem[],
  overdueCount: number,
) {
  if (!settings.notifications?.email || !emailConfigured() || items.length === 0) return false;
  const to = await recipientEmail(settings);
  if (!to) return false;
  const farm = settings.farmName || "Your farm";
  const subject = `${farm}: ${items.length} upcoming task${items.length === 1 ? "" : "s"}`;
  const text = [
    heading,
    "",
    ...items.map((i) => `- ${i.title} (${i.detail}) - due ${i.due}`),
    "",
    overdueCount > 0 ? `${overdueCount} task(s) are overdue.` : "",
    `Open the app: ${env.appUrl}/reminders`,
  ].join("\n");
  const rows = items
    .map(
      (i) =>
        `<tr><td style="padding:8px;border-bottom:1px solid #eee"><strong>${escapeHtml(i.title)}</strong><br><span style="color:#555">${escapeHtml(i.detail)}</span></td><td style="padding:8px;border-bottom:1px solid #eee;white-space:nowrap">${escapeHtml(i.due)}</td></tr>`,
    )
    .join("");
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;color:#111;max-width:560px">
<h2 style="margin:0 0 4px">${escapeHtml(farm)}</h2><p style="margin:0 0 16px;color:#555">${escapeHtml(heading)}</p>
<table style="width:100%;border-collapse:collapse">${rows}</table>
${overdueCount > 0 ? `<p style="color:#c2410c;font-weight:600">${overdueCount} task(s) are overdue.</p>` : ""}
<p><a href="${env.appUrl}/reminders" style="background:#ff6b35;color:#111;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Open reminders</a></p></div>`;
  try {
    await sendEmail(to, subject, text, html);
    return true;
  } catch (error) {
    console.warn("Summary email failed:", (error as Error).message);
    return false;
  }
}
