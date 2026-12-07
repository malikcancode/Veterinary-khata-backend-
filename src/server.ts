import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { disconnectDb } from "./config/db.js";
import { ensureReady } from "./config/ready.js";
import {
  startReminderScheduler,
  stopReminderScheduler,
} from "./jobs/reminder-scheduler.js";
import { restoreLink, stopLink } from "./services/whatsapp-link.service.js";

const isServerless = Boolean(process.env.VERCEL);

const app = createApp();

// Vercel expects a default export (or listen). Export the Express app.
export default app;

async function main() {
  await ensureReady();
  const server = app.listen(env.port, () => {
    console.log(`API listening on http://127.0.0.1:${env.port}`);
  });

  if (env.schedulerEnabled) {
    startReminderScheduler(env.schedulerIntervalMinutes);
  }

  // Persistent WhatsApp Web sessions need a long-lived host, not serverless.
  void restoreLink().catch((error: unknown) =>
    console.warn("WhatsApp restore failed", error),
  );

  const shutdown = (signal: string) => {
    console.log(`${signal} received, shutting down`);
    stopReminderScheduler();
    stopLink();
    server.close(() => {
      void disconnectDb().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (!isServerless) {
  main().catch((error: unknown) => {
    console.error("Failed to start API", error);
    process.exit(1);
  });
}
