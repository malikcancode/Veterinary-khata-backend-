/**
 * Links the farm's WhatsApp number once, from a computer, and saves the
 * login in MongoDB. Needed when the backend runs on Vercel, which cannot keep
 * a linking session open. Afterwards every send on Vercel reuses this login.
 *
 *   npm run wa:link                  → shows a QR code to scan
 *   npm run wa:link -- 923001234567  → shows an 8-character pairing code
 *
 * Uses MONGODB_URI from .env: it must be the same database Vercel uses.
 */
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} from "@whiskeysockets/baileys";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import QRCode from "qrcode";
import { env } from "../config/env.js";
import { connectDb, disconnectDb } from "../config/db.js";
import {
  clearSavedLogin,
  hasSavedLogin,
  savedLoginInfo,
  useMongoAuthState,
} from "../services/whatsapp-auth.store.js";

const logger = pino({ level: "silent" });
const phoneArg = (process.argv[2] ?? "").replace(/[^\d]/g, "");
const QR_FILE = path.join(os.tmpdir(), "whatsapp-link-qr.png");
let qrOpened = false;
let rounds = 0;

/** Opens a file in the system's default viewer. */
function openFile(file: string) {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", file]]
      : process.platform === "darwin"
        ? ["open", [file]]
        : ["xdg-open", [file]];
  spawn(cmd, args as string[], { detached: true, stdio: "ignore" }).unref();
}

async function finish(code: number) {
  await disconnectDb().catch(() => undefined);
  process.exit(code);
}

async function open(firstRun: boolean) {
  const { state, saveCreds } = await useMongoAuthState();
  const { version } = await fetchLatestBaileysVersion().catch(() => ({
    version: undefined,
  }));
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    logger,
    browser: Browsers.macOS("Chrome"),
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => true,
    markOnlineOnConnect: false,
  });
  sock.ev.on("creds.update", saveCreds);

  if (firstRun && phoneArg && !state.creds.registered) {
    await new Promise((r) => setTimeout(r, 2_000));
    const code = await sock.requestPairingCode(phoneArg);
    console.log(
      `\nPairing code: ${code.match(/.{1,4}/g)?.join("-") ?? code}\n` +
        "On the phone: WhatsApp → Linked devices → Link a device → Link with phone number instead.\n",
    );
  }

  sock.ev.on("connection.update", async (update) => {
    if (update.qr && !phoneArg) {
      // The terminal QR is often too dense to scan, so also open it as a picture.
      await QRCode.toFile(QR_FILE, update.qr, { width: 420, margin: 2 });
      if (!qrOpened) {
        qrOpened = true;
        openFile(QR_FILE);
      }
      console.log(
        "\nScan the QR with the farm phone: WhatsApp → Linked devices → Link a device" +
          `\n(QR picture: ${QR_FILE}. It changes every ~20 s: if the window does not update, reopen the file.)\n`,
      );
      console.log(await QRCode.toString(update.qr, { type: "terminal", small: true }));
    }
    if (update.connection === "open") {
      console.log("Linked. Saving the login…");
      // Let the first key updates reach MongoDB before closing.
      await new Promise((r) => setTimeout(r, 8_000));
      await saveCreds();
      const info = await savedLoginInfo();
      console.log(`Done: +${info?.phone ?? "?"} is linked. Vercel can now send.`);
      sock.end(undefined);
      await finish(0);
    }
    if (update.connection === "close") {
      const code = (
        update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
      )?.output?.statusCode;
      const message = update.lastDisconnect?.error?.message ?? "";
      if (code === DisconnectReason.restartRequired) {
        // Normal right after scanning: reconnect with the new login.
        void open(false);
      } else if (/QR refs attempts ended/i.test(message) && rounds < 5) {
        // Nobody scanned in time: start again with fresh QR codes.
        rounds++;
        console.log("QR codes ran out before a scan. Making new ones…");
        await clearSavedLogin();
        void open(false);
      } else if (code === DisconnectReason.loggedOut) {
        await clearSavedLogin();
        console.error("WhatsApp refused the link. Run the command again.");
        await finish(1);
      } else {
        console.error(
          "Connection closed:",
          update.lastDisconnect?.error?.message ?? "unknown reason",
        );
        await finish(1);
      }
    }
  });
}

await connectDb(env.mongoUri);
if (await hasSavedLogin()) {
  const info = await savedLoginInfo();
  console.log(
    `+${info?.phone ?? "?"} is already linked. To link another number, unlink it in the admin first.`,
  );
  await finish(0);
} else {
  await clearSavedLogin(); // drop any half-finished attempt
  await open(true);
}
