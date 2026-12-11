import { env } from "../config/env.js";
import { linkReady, sendLinkedText } from "./whatsapp-link.service.js";

/**
 * WhatsApp via Meta's official WhatsApp Business Cloud API.
 *
 * A business may only start a conversation with an approved message template,
 * so reminders go out as the template named in WHATSAPP_TEMPLATE, whose body
 * has two variables: {{1}} farm name, {{2}} the reminder list.
 */
function cloudConfigured() {
  return Boolean(
    env.whatsapp.token && env.whatsapp.phoneNumberId && env.whatsapp.template,
  );
}

/** Ready to send: Cloud API keys set, or a linked number (saved, on Vercel). */
export async function whatsappConfigured() {
  return env.whatsapp.provider === "cloud" ? cloudConfigured() : linkReady();
}

/** Digits only, country code first (e.g. 923001234567), or "" when invalid. */
export function normalizeWhatsAppNumber(raw: string): string {
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : "";
}

/** Template variables may not contain new lines, tabs or long runs of spaces. */
function cleanParam(text: string, max = 900) {
  const flat = text
    .replace(/[\r\n\t]+/g, " · ")
    .replace(/ {2,}/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat || "-";
}

type GraphError = {
  error?: { message?: string; error_data?: { details?: string } };
};

export async function sendWhatsAppTemplate(
  to: string,
  params: string[],
): Promise<void> {
  if (!cloudConfigured()) {
    throw new Error(
      "WhatsApp is not configured on the server (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID)",
    );
  }
  const number = normalizeWhatsAppNumber(to);
  if (!number) throw new Error("No valid WhatsApp number is set");

  const url = `https://graph.facebook.com/${env.whatsapp.apiVersion}/${env.whatsapp.phoneNumberId}/messages`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.whatsapp.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: number,
      type: "template",
      template: {
        name: env.whatsapp.template,
        language: { code: env.whatsapp.templateLanguage },
        components: params.length
          ? [
              {
                type: "body",
                parameters: params.map((p) => ({
                  type: "text",
                  text: cleanParam(p),
                })),
              },
            ]
          : [],
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as GraphError;
    const detail =
      body.error?.error_data?.details ||
      body.error?.message ||
      `HTTP ${response.status}`;
    throw new Error(`WhatsApp rejected the message: ${detail}`);
  }
}

export type WhatsAppItem = { title: string; detail: string; due: string };

/** One message listing every reminder in this alert run. */
export function reminderListText(items: WhatsAppItem[], max = 900) {
  const parts: string[] = [];
  let length = 0;
  for (const [i, item] of items.entries()) {
    const part = `${i + 1}) ${item.title}, ${item.detail}, due ${item.due}`;
    if (length + part.length + 3 > max - 20) {
      parts.push(`+${items.length - i} more`);
      break;
    }
    parts.push(part);
    length += part.length + 3;
  }
  return parts.join(" | ");
}

/** Reminder list sent through whichever provider is active. */
export async function sendReminderWhatsApp(
  to: string,
  farm: string,
  items: WhatsAppItem[],
) {
  const number = normalizeWhatsAppNumber(to);
  if (!number) throw new Error("No valid WhatsApp number is set");
  if (env.whatsapp.provider === "cloud") {
    return sendWhatsAppTemplate(number, [farm, reminderListText(items)]);
  }
  const lines = items.map(
    (item, i) =>
      `${i + 1}. *${item.title}*\n    ${item.detail} · due ${item.due}`,
  );
  await sendLinkedText(
    number,
    [
      `🔔 *${farm}*: reminders coming up`,
      "",
      ...lines,
      "",
      `Open the app: ${env.appUrl}/reminders`,
    ].join("\n"),
  );
}

export async function sendWhatsAppTest(to: string, farm: string) {
  const number = normalizeWhatsAppNumber(to);
  if (!number) throw new Error("No valid WhatsApp number is set");
  if (env.whatsapp.provider === "cloud") {
    return sendWhatsAppTemplate(number, [
      farm,
      "Test message. WhatsApp reminders are working.",
    ]);
  }
  await sendLinkedText(
    number,
    `✅ *${farm}*: test message. WhatsApp reminders are working.`,
  );
}
