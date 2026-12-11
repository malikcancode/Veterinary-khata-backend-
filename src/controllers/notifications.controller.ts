import type { Request, Response } from "express";
import { env } from "../config/env.js";
import { runNow } from "../jobs/reminder-scheduler.js";
import { Notification } from "../models/Notification.js";
import { PushSubscriptionModel } from "../models/PushSubscription.js";
import {
  pushConfigured,
  recipientEmail,
  sendEmail,
  sendPushToAll,
} from "../services/notification.service.js";
import { getSettings } from "../services/settings.service.js";
import { badRequest } from "../utils/http-error.js";
import {
  normalizeWhatsAppNumber,
  sendWhatsAppTest,
} from "../services/whatsapp.service.js";
import {
  connectLink,
  disconnectLink,
  linkStatus,
  requestLinkCode,
  serverlessLinkState,
  startServerlessLink,
} from "../services/whatsapp-link.service.js";
import {
  clearSavedLogin,
  resetLinkState,
} from "../services/whatsapp-auth.store.js";
import { waitUntil } from "@vercel/functions";
import { toApi } from "../utils/serialize.js";

export async function listNotifications(req: Request, res: Response) {
  const unreadOnly = req.query.unread === "true";
  const limit = Math.min(100, Number(req.query.limit) || 30);
  const [items, unread] = await Promise.all([
    Notification.find(unreadOnly ? { read: false } : {})
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    Notification.countDocuments({ read: false }),
  ]);
  res.json({ items: toApi(items), unread });
}

export async function markRead(req: Request, res: Response) {
  await Notification.updateOne({ _id: req.params.id }, { read: true });
  res.status(204).end();
}

export async function markAllRead(_req: Request, res: Response) {
  await Notification.updateMany({ read: false }, { read: true });
  res.status(204).end();
}

export function pushPublicKey(_req: Request, res: Response) {
  res.json({
    publicKey: env.vapid.publicKey || null,
    configured: pushConfigured(),
  });
}

export async function subscribePush(req: Request, res: Response) {
  const { endpoint, keys } = req.body as {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  await PushSubscriptionModel.updateOne(
    { endpoint },
    {
      endpoint,
      keys,
      userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300),
    },
    { upsert: true },
  );
  res.status(201).json({ ok: true });
}

export async function unsubscribePush(req: Request, res: Response) {
  await PushSubscriptionModel.deleteOne({
    endpoint: (req.body as { endpoint: string }).endpoint,
  });
  res.status(204).end();
}

export async function testPush(_req: Request, res: Response) {
  if (!pushConfigured())
    throw badRequest("Push is not configured on the server (VAPID keys)");
  const delivered = await sendPushToAll({
    title: "Test notification",
    body: "Push notifications are working on this device.",
    url: "/settings",
  });
  if (delivered === 0)
    throw badRequest("No subscribed device accepted the notification");
  res.json({ delivered });
}

export async function testEmail(_req: Request, res: Response) {
  const settings = await getSettings();
  const to = await recipientEmail(settings);
  try {
    await sendEmail(
      to,
      `${settings.farmName}: test email`,
      "Summary emails from Veterinary Khata are working.",
      "<p>Summary emails from <strong>Veterinary Khata</strong> are working.</p>",
    );
  } catch (error) {
    throw badRequest((error as Error).message);
  }
  res.json({ sentTo: to });
}

export async function testWhatsApp(_req: Request, res: Response) {
  const settings = await getSettings();
  try {
    await sendWhatsAppTest(
      settings.whatsappNumber ?? "",
      settings.farmName || "Your farm",
    );
  } catch (error) {
    throw badRequest((error as Error).message);
  }
  res.json({ sentTo: settings.whatsappNumber });
}

/* ---- linked WhatsApp number (QR / pairing code) ---- */

/**
 * On an always-on server the session lives in this process. On Vercel each
 * request is short, so linking runs in the background of one function
 * (waitUntil) with its progress in MongoDB, and every send later connects
 * briefly from the saved login.
 */
const serverless = env.isVercel;

async function linkPayload() {
  return {
    provider: env.whatsapp.provider,
    supported: true,
    ...(serverless ? await serverlessLinkState() : linkStatus()),
  };
}

export async function whatsappLinkStatus(_req: Request, res: Response) {
  res.json(await linkPayload());
}

export async function whatsappLinkConnect(req: Request, res: Response) {
  if (env.whatsapp.provider !== "linked")
    throw badRequest("WhatsApp uses the Cloud API on this server");
  if (serverless) {
    try {
      const { done } = await startServerlessLink();
      waitUntil(done); // keeps the function alive until the phone links
    } catch (error) {
      throw badRequest((error as Error).message);
    }
    res.json(await linkPayload());
    return;
  }
  // Non-blocking: the QR arrives a moment later through the status endpoint.
  void connectLink(
    (req.body as { force?: boolean } | undefined)?.force === true,
  );
  res.json({ provider: env.whatsapp.provider, ...linkStatus() });
}

export async function whatsappLinkCode(req: Request, res: Response) {
  if (env.whatsapp.provider !== "linked")
    throw badRequest("WhatsApp uses the Cloud API on this server");
  const phone = normalizeWhatsAppNumber(
    String((req.body as { phone?: string } | undefined)?.phone ?? ""),
  );
  if (!phone)
    throw badRequest(
      "Enter the sender number with country code, e.g. 92 300 1234567",
    );
  if (serverless) {
    let result: Awaited<ReturnType<typeof startServerlessLink>>;
    try {
      result = await startServerlessLink(phone);
    } catch (error) {
      throw badRequest((error as Error).message);
    }
    waitUntil(result.done);
    res.json({ ...(await linkPayload()), pairingCode: result.pairingCode });
    return;
  }
  try {
    const code = await requestLinkCode(phone);
    res.json({
      provider: env.whatsapp.provider,
      ...linkStatus(),
      pairingCode: code,
    });
  } catch (error) {
    throw badRequest((error as Error).message);
  }
}

export async function whatsappLinkDisconnect(_req: Request, res: Response) {
  if (serverless) {
    // Stops a linking try in progress and forgets the saved login. A linked
    // phone also keeps the device listed until removed there
    // (WhatsApp → Linked devices).
    await resetLinkState();
    await clearSavedLogin();
  } else {
    await disconnectLink();
  }
  res.json(await linkPayload());
}

export async function runCheck(_req: Request, res: Response) {
  res.json(await runNow());
}
