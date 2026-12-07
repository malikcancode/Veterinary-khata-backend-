import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
import { env } from "../config/env.js";

/**
 * One linked WhatsApp account (like WhatsApp Web) used to send the farm's
 * reminder messages. Unofficial: WhatsApp may restrict numbers it sees as
 * automated, so a spare farm number should be linked, not a personal one.
 */
export type LinkStatus =
  | "DISCONNECTED"
  | "INITIALIZING"
  | "QR_READY"
  | "CODE_READY"
  | "AUTHENTICATING"
  | "CONNECTED"
  | "FAILED";

type LinkState = {
  status: LinkStatus;
  qr: string | null; // data URL image
  pairingCode: string | null; // "ABCD-1234"
  phone: string | null; // linked number, digits
  name: string | null;
  error: string | null;
};

const logger = pino({ level: "silent" });
const WATCHDOG_MS = 45_000;

let sock: WASocket | null = null;
let watchdog: NodeJS.Timeout | null = null;
let starting: Promise<void> | null = null;
const state: LinkState = {
  status: "DISCONNECTED",
  qr: null,
  pairingCode: null,
  phone: null,
  name: null,
  error: null,
};

const sessionDir = () => path.resolve(env.whatsapp.sessionDir);
const hasSavedLogin = () => existsSync(path.join(sessionDir(), "creds.json"));

export function linkStatus(): LinkState {
  return { ...state };
}

export function linkConnected() {
  return state.status === "CONNECTED" && sock !== null;
}

function set(patch: Partial<LinkState>) {
  Object.assign(state, patch);
}

function clearWatchdog() {
  if (watchdog) clearTimeout(watchdog);
  watchdog = null;
}

function closeSocket() {
  clearWatchdog();
  if (!sock) return;
  sock.ev.removeAllListeners("connection.update");
  sock.ev.removeAllListeners("creds.update");
  try {
    sock.end(undefined);
  } catch {
    /* already closed */
  }
  sock = null;
}

/** Uses the current WhatsApp Web version; falls back to the bundled one after 5 s. */
async function latestVersion() {
  try {
    const { version } = await fetchLatestBaileysVersion({
      signal: AbortSignal.timeout(5_000),
    });
    return version;
  } catch {
    return undefined;
  }
}

async function open() {
  closeSocket();
  set({ status: "INITIALIZING", qr: null, pairingCode: null, error: null });
  const { state: auth, saveCreds } = await useMultiFileAuthState(sessionDir());
  const version = await latestVersion();

  const socket = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: auth.creds,
      keys: makeCacheableSignalKeyStore(auth.keys, logger),
    },
    logger,
    browser: Browsers.macOS("Chrome"),
    syncFullHistory: false,
    // Without this the phone can stay on "Couldn't connect" while linking.
    shouldSyncHistoryMessage: () => true,
    // Stay "offline" so the linked phone keeps getting its own notifications.
    markOnlineOnConnect: false,
    connectTimeoutMs: 60_000,
    keepAliveIntervalMs: 25_000,
  });
  sock = socket;

  // If startup hangs (bad network), fail instead of waiting forever.
  watchdog = setTimeout(() => {
    if (
      sock === socket &&
      !["CONNECTED", "QR_READY", "CODE_READY"].includes(state.status)
    ) {
      closeSocket();
      set({
        status: "FAILED",
        error: "WhatsApp did not respond in time. Try again.",
      });
    }
  }, WATCHDOG_MS);
  watchdog.unref();

  socket.ev.on("creds.update", async () => {
    await saveCreds();
    if (socket.authState.creds.registered && state.status !== "CONNECTED") {
      set({ status: "AUTHENTICATING", qr: null, pairingCode: null });
    }
  });

  socket.ev.on("connection.update", async (update) => {
    if (sock !== socket) return;
    if (update.qr && state.status !== "CODE_READY") {
      clearWatchdog();
      set({
        status: "QR_READY",
        qr: await QRCode.toDataURL(update.qr, { margin: 1, width: 280 }),
      });
    }
    if (update.connection === "open") {
      clearWatchdog();
      const id = socket.user?.id ?? "";
      set({
        status: "CONNECTED",
        qr: null,
        pairingCode: null,
        error: null,
        phone: id.split(":")[0]?.split("@")[0] || null,
        name: socket.user?.name ?? null,
      });
    }
    if (update.connection === "close") {
      const code = (
        update.lastDisconnect?.error as
          { output?: { statusCode?: number } } | undefined
      )?.output?.statusCode;
      sock = null;
      clearWatchdog();
      if (code === DisconnectReason.loggedOut) {
        // Unlinked from the phone: forget the saved login.
        await rm(sessionDir(), { recursive: true, force: true });
        set({
          status: "DISCONNECTED",
          phone: null,
          name: null,
          qr: null,
          pairingCode: null,
          error: "Logged out from the phone.",
        });
      } else if (code === DisconnectReason.restartRequired || hasSavedLogin()) {
        // 515 right after linking is normal; a dropped linked session also reconnects.
        setTimeout(
          () => void connectLink().catch(() => undefined),
          1_000,
        ).unref();
      } else {
        set({
          status: "DISCONNECTED",
          qr: null,
          pairingCode: null,
          error: update.lastDisconnect?.error?.message ?? null,
        });
      }
    }
  });
}

/** Starts (or resumes) the session. Returns at once; poll linkStatus() for the QR. */
export async function connectLink(force = false) {
  if (
    !force &&
    ["CONNECTED", "QR_READY", "CODE_READY", "AUTHENTICATING"].includes(
      state.status,
    ) &&
    sock
  )
    return;
  if (starting) return starting;
  if (force && !hasSavedLogin())
    await rm(sessionDir(), { recursive: true, force: true });
  starting = open()
    .catch((error: unknown) => {
      closeSocket();
      set({ status: "FAILED", error: (error as Error).message });
    })
    .finally(() => {
      starting = null;
    });
  return starting;
}

/** 8-character code to type in WhatsApp → Linked devices → Link with phone number. */
export async function requestLinkCode(phoneDigits: string) {
  if (hasSavedLogin() && state.status === "CONNECTED")
    throw new Error("A WhatsApp number is already linked");
  await connectLink(true);
  if (!sock) throw new Error(state.error ?? "Could not start WhatsApp");
  // The socket must be up before a code can be requested.
  await new Promise((r) => setTimeout(r, 1_500));
  const code = await sock.requestPairingCode(phoneDigits);
  const pretty = code.match(/.{1,4}/g)?.join("-") ?? code;
  clearWatchdog();
  set({ status: "CODE_READY", pairingCode: pretty, qr: null });
  return pretty;
}

export async function sendLinkedText(toDigits: string, text: string) {
  if (!sock || state.status !== "CONNECTED")
    throw new Error("No WhatsApp number is linked");
  await sock.sendMessage(`${toDigits}@s.whatsapp.net`, { text });
}

/** Logs out on WhatsApp and deletes the saved login. */
export async function disconnectLink() {
  const current = sock;
  if (current) {
    try {
      await current.logout();
    } catch {
      /* the phone may already have unlinked it */
    }
  }
  closeSocket();
  await rm(sessionDir(), { recursive: true, force: true });
  set({
    status: "DISCONNECTED",
    qr: null,
    pairingCode: null,
    phone: null,
    name: null,
    error: null,
  });
}

/** Brings a previously linked account back online after a restart. */
export async function restoreLink() {
  if (env.whatsapp.provider === "linked" && hasSavedLogin())
    await connectLink();
}

export function stopLink() {
  closeSocket();
}
