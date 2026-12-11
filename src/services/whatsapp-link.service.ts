import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  type WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
import { env } from "../config/env.js";
import {
  clearSavedLogin,
  beginLinkState,
  hasSavedLogin,
  readLinkState,
  savedLoginInfo,
  updateLinkState,
  useMongoAuthState,
} from "./whatsapp-auth.store.js";
import { randomUUID } from "node:crypto";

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
  // The login lives in MongoDB, so it survives redeploys (no disk needed).
  const { state: auth, saveCreds } = await useMongoAuthState();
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
        await clearSavedLogin();
        set({
          status: "DISCONNECTED",
          phone: null,
          name: null,
          qr: null,
          pairingCode: null,
          error: "Logged out from the phone.",
        });
      } else if (
        code === DisconnectReason.restartRequired ||
        (await hasSavedLogin())
      ) {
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
  if (force && !(await hasSavedLogin())) await clearSavedLogin();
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
  if (state.status === "CONNECTED" && (await hasSavedLogin()))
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
  const jid = `${toDigits}@s.whatsapp.net`;
  if (sock && state.status === "CONNECTED") {
    await sock.sendMessage(jid, { text });
    return;
  }
  // Serverless (Vercel): no socket stays open between requests.
  if (env.isVercel) return sendOnce(jid, text);
  throw new Error("No WhatsApp number is linked");
}

/** Ready to send: a live session, or (on Vercel) a saved login to connect with. */
export async function linkReady() {
  return env.isVercel ? hasSavedLogin() : linkConnected();
}

/** Linked number as stored in MongoDB, for hosts with no live session. */
export function savedLink() {
  return savedLoginInfo();
}

/* ---- linking on Vercel (serverless) ---- */

/**
 * How long one linking try may run. A Vercel function keeps going after its
 * response (waitUntil) until maxDuration (300 s in vercel.json), so stay under it.
 */
const LINK_WINDOW_MS = 240_000;
const LINKING_STATUSES = ["INITIALIZING", "QR_READY", "CODE_READY", "AUTHENTICATING"];

/** Link state for the admin, read from MongoDB (any instance can answer). */
export async function serverlessLinkState(): Promise<LinkState> {
  const saved = await savedLoginInfo();
  if (saved)
    return {
      status: "CONNECTED",
      qr: null,
      pairingCode: null,
      phone: saved.phone,
      name: saved.name,
      error: null,
    };
  const shared = await readLinkState();
  const blank: LinkState = {
    status: "DISCONNECTED",
    qr: null,
    pairingCode: null,
    phone: null,
    name: null,
    error: null,
  };
  if (!shared) return blank;
  // A try whose function was stopped never reports back: treat it as over.
  const stale =
    LINKING_STATUSES.includes(shared.status) &&
    Date.now() - new Date(shared.updatedAt).getTime() > LINK_WINDOW_MS + 30_000;
  if (stale)
    return { ...blank, error: "Linking took too long. Try again." };
  if (shared.status === "CONNECTED") return blank; // login was since removed
  return {
    ...blank,
    status: shared.status as LinkStatus,
    qr: shared.qr,
    pairingCode: shared.pairingCode,
    error: shared.error,
  };
}

/**
 * Starts linking inside a serverless function. Returns `done`, which the
 * caller hands to waitUntil so the function stays alive until the phone has
 * linked (or the try fails, times out or is cancelled). With a phone number
 * it links by pairing code and also returns that code.
 */
export async function startServerlessLink(phone?: string) {
  if (await hasSavedLogin())
    throw new Error("A WhatsApp number is already linked");
  await clearSavedLogin(); // drop any half-finished try
  const attempt = randomUUID();
  await beginLinkState(attempt);
  const report = (patch: Parameters<typeof updateLinkState>[1]) =>
    updateLinkState(attempt, patch).catch(() => undefined);

  let codeResolve: (code: string) => void = () => undefined;
  let codeReject: (error: Error) => void = () => undefined;
  const codeReady = new Promise<string>((resolve, reject) => {
    codeResolve = resolve;
    codeReject = reject;
  });
  codeReady.catch(() => undefined);

  const done = new Promise<void>((resolveDone) => {
    let current: WASocket | null = null;
    let finished = false;

    const deadline = setTimeout(
      () => void finish("Time ran out before the phone linked. Try again."),
      LINK_WINDOW_MS,
    );
    // Cancel (or a newer try) replaces the attempt id: stop this one.
    const cancelWatch = setInterval(() => {
      void readLinkState().then((s) => {
        if (s?.attempt !== attempt) void finish(null, true);
      });
    }, 3_000);

    async function finish(error: string | null, cancelled = false) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      clearInterval(cancelWatch);
      try {
        current?.end(undefined);
      } catch {
        /* already closed */
      }
      codeReject(new Error(error ?? "Linking was cancelled"));
      if (error && !cancelled) {
        await report({ status: "FAILED", error, qr: null, pairingCode: null });
        if (!(await hasSavedLogin())) await clearSavedLogin();
      }
      resolveDone();
    }

    async function openSocket(first: boolean) {
      const { state: auth, saveCreds } = await useMongoAuthState();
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
        shouldSyncHistoryMessage: () => true,
        markOnlineOnConnect: false,
        connectTimeoutMs: 60_000,
      });
      current = socket;

      socket.ev.on("creds.update", async () => {
        await saveCreds();
        if (socket.authState.creds.registered && !finished)
          await report({ status: "AUTHENTICATING", qr: null, pairingCode: null });
      });

      if (first && phone) {
        setTimeout(() => {
          void socket
            .requestPairingCode(phone)
            .then(async (code) => {
              const pretty = code.match(/.{1,4}/g)?.join("-") ?? code;
              await report({ status: "CODE_READY", pairingCode: pretty, qr: null });
              codeResolve(pretty);
            })
            .catch((error: unknown) => void finish((error as Error).message));
        }, 1_500);
      }

      socket.ev.on("connection.update", async (update) => {
        if (finished || current !== socket) return;
        if (update.qr && !phone) {
          await report({
            status: "QR_READY",
            qr: await QRCode.toDataURL(update.qr, { margin: 1, width: 280 }),
          });
        }
        if (update.connection === "open") {
          // Let the first key updates reach MongoDB before closing.
          await new Promise((r) => setTimeout(r, 6_000));
          await saveCreds();
          await report({ status: "CONNECTED", qr: null, pairingCode: null, error: null });
          await finish(null);
        }
        if (update.connection === "close") {
          const code = (
            update.lastDisconnect?.error as
              { output?: { statusCode?: number } } | undefined
          )?.output?.statusCode;
          const message = update.lastDisconnect?.error?.message ?? "";
          if (code === DisconnectReason.restartRequired) {
            // Normal right after scanning: reconnect with the new login.
            void openSocket(false).catch((e: unknown) => void finish((e as Error).message));
          } else if (/QR refs attempts ended/i.test(message)) {
            await finish("The QR code expired before it was scanned. Press Show QR again.");
          } else {
            await finish(message || "WhatsApp closed the connection. Try again.");
          }
        }
      });
    }

    openSocket(true).catch((e: unknown) => void finish((e as Error).message));
  });

  return { done, pairingCode: phone ? await codeReady : null };
}

/**
 * Serverless send: connects with the login saved in MongoDB, sends one
 * message and closes again, all inside one function run. The number itself
 * is linked once from a computer with `npm run wa:link`.
 */
async function sendOnce(jid: string, text: string) {
  if (!(await hasSavedLogin()))
    throw new Error("No WhatsApp number is linked");
  const { state: auth, saveCreds } = await useMongoAuthState();
  const version = await latestVersion();
  const pending: Promise<unknown>[] = [];

  const socket = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: auth.creds,
      keys: makeCacheableSignalKeyStore(auth.keys, logger),
    },
    logger,
    browser: Browsers.macOS("Chrome"),
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    markOnlineOnConnect: false,
    connectTimeoutMs: 20_000,
  });
  socket.ev.on("creds.update", () => {
    pending.push(saveCreds());
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("WhatsApp did not connect in time")),
        25_000,
      );
      socket.ev.on("connection.update", (update) => {
        if (update.connection === "open") {
          clearTimeout(timer);
          resolve();
        } else if (update.qr) {
          clearTimeout(timer);
          reject(new Error("No WhatsApp number is linked"));
        } else if (update.connection === "close") {
          clearTimeout(timer);
          const code = (
            update.lastDisconnect?.error as
              { output?: { statusCode?: number } } | undefined
          )?.output?.statusCode;
          if (code === DisconnectReason.loggedOut) {
            pending.push(clearSavedLogin());
            reject(
              new Error(
                "The number was unlinked from the phone. Link it again with npm run wa:link.",
              ),
            );
          } else {
            reject(
              new Error(
                update.lastDisconnect?.error?.message ??
                  "WhatsApp closed the connection",
              ),
            );
          }
        }
      });
    });
    await socket.sendMessage(jid, { text });
    // Give WhatsApp a moment to take the message and the keys time to save.
    await new Promise((r) => setTimeout(r, 3_000));
  } finally {
    socket.ev.removeAllListeners("connection.update");
    try {
      socket.end(undefined);
    } catch {
      /* already closed */
    }
    await Promise.allSettled(pending);
  }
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
  await clearSavedLogin();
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
  if (env.whatsapp.provider === "linked" && (await hasSavedLogin()))
    await connectLink();
}

export function stopLink() {
  closeSocket();
}
