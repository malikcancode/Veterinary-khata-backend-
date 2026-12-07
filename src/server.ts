import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { connectDb, disconnectDb } from "./config/db.js";
import {
  startReminderScheduler,
  stopReminderScheduler,
} from "./jobs/reminder-scheduler.js";
import { bootstrapData } from "./services/seed.service.js";
import { restoreLink, stopLink } from "./services/whatsapp-link.service.js";

async function main() {
  await connectDb(env.mongoUri);
  await bootstrapData();
  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`API listening on http://127.0.0.1:${env.port}`);
  });
  if (env.schedulerEnabled)
    startReminderScheduler(env.schedulerIntervalMinutes);
  // A WhatsApp number linked before the restart comes back online by itself.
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

main().catch((error: unknown) => {
  console.error("Failed to start API", error);
  process.exit(1);
});
