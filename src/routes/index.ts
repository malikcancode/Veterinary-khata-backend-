import express, { Router } from "express";
import rateLimit from "express-rate-limit";
import * as auth from "../controllers/auth.controller.js";
import * as animals from "../controllers/animals.controller.js";
import * as breeding from "../controllers/breeding.controller.js";
import { getDashboard } from "../controllers/dashboard.controller.js";
import { exportCsv } from "../controllers/export.controller.js";
import * as health from "../controllers/health.controller.js";
import * as milk from "../controllers/milk.controller.js";
import * as finance from "../controllers/finance.controller.js";
import * as notifications from "../controllers/notifications.controller.js";
import { catchUpReminders, cronReminders } from "../controllers/cron.controller.js";
import * as reminders from "../controllers/reminders.controller.js";
import * as reports from "../controllers/reports.controller.js";
import * as settings from "../controllers/settings.controller.js";
import {
  photoUpload,
  uploadPhoto,
  uploadRoot,
} from "../controllers/upload.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { validateBody, validateQuery } from "../middleware/validate.js";
import * as s from "../validators/schemas.js";

export const api = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: {
    error: { message: "Too many sign-in attempts. Try again in 15 minutes." },
  },
});

/* ---------- public ---------- */
api.post("/auth/login", loginLimiter, validateBody(s.loginSchema), auth.login);
api.post("/auth/logout", auth.logout);
// Scheduled alerts; protected by CRON_SECRET instead of a session.
api.get("/cron/reminders", cronReminders);

/* ---------- everything below requires a session ---------- */
api.use(requireAuth);
api.use(catchUpReminders);

api.get("/auth/me", auth.me);
api.post(
  "/auth/change-password",
  validateBody(s.changePasswordSchema),
  auth.changePassword,
);

api.get("/dashboard", getDashboard);

api.get("/animals", validateQuery(s.listAnimalsQuery), animals.listAnimals);
api.post("/animals", validateBody(s.createAnimalSchema), animals.createAnimal);
api.get("/animals/tag-available", animals.tagAvailable);
api.get("/animals/:id", animals.getAnimal);
api.get("/animals/:id/overview", animals.getAnimalOverview);
api.patch(
  "/animals/:id",
  validateBody(s.updateAnimalSchema),
  animals.updateAnimal,
);
api.delete("/animals/:id", animals.deleteAnimal);

api.get("/health", health.listHealth);
api.get("/health/summary", health.healthSummary);
api.post("/health", validateBody(s.createHealthSchema), health.createHealth);
api.patch(
  "/health/:id",
  validateBody(s.updateHealthSchema),
  health.updateHealth,
);
api.delete("/health/:id", health.deleteHealth);

api.get("/breeding", breeding.listBreeding);
api.get("/breeding/summary", breeding.breedingSummary);
api.post(
  "/breeding",
  validateBody(s.createBreedingSchema),
  breeding.createBreeding,
);
api.patch(
  "/breeding/:id",
  validateBody(s.updateBreedingSchema),
  breeding.updateBreeding,
);
api.delete("/breeding/:id", breeding.deleteBreeding);

api.get(
  "/schedule/suggest",
  validateQuery(s.suggestQuery),
  breeding.suggestDates,
);

api.get("/milk", milk.listMilk);
api.get("/milk/stats", validateQuery(s.milkStatsQuery), milk.milkStats);
api.post("/milk", validateBody(s.upsertMilkSchema), milk.upsertMilk);
api.post("/milk/bulk", validateBody(s.bulkMilkSchema), milk.bulkMilk);
api.delete("/milk/:id", milk.deleteMilk);

api.get(
  "/finance/summary",
  validateQuery(s.financeSummaryQuery),
  finance.financeSummary,
);
// POST so a price set offline can wait in the app's sync queue.
api.post(
  "/finance/milk-price",
  validateBody(s.milkPriceSchema),
  finance.setMilkPrice,
);
api.get("/expenses", validateQuery(s.listExpensesQuery), finance.listExpenses);
api.post("/expenses", validateBody(s.createExpenseSchema), finance.createExpense);
api.patch(
  "/expenses/:id",
  validateBody(s.updateExpenseSchema),
  finance.updateExpense,
);
api.delete("/expenses/:id", finance.deleteExpense);

api.get(
  "/reminders",
  validateQuery(s.listRemindersQuery),
  reminders.listReminders,
);
api.post(
  "/reminders",
  validateBody(s.createReminderSchema),
  reminders.createManualReminder,
);
api.patch(
  "/reminders/:id",
  validateBody(s.updateReminderSchema),
  reminders.updateReminder,
);
api.post("/reminders/:id/complete", reminders.completeReminderHandler);
api.post("/reminders/:id/reopen", reminders.reopenReminderHandler);
api.post("/reminders/:id/cancel", reminders.cancelReminder);
api.delete("/reminders/:id", reminders.deleteReminder);

api.get("/notifications", notifications.listNotifications);
api.post("/notifications/read-all", notifications.markAllRead);
api.post("/notifications/:id/read", notifications.markRead);
api.post("/notifications/run-check", notifications.runCheck);
api.post("/notifications/test-email", notifications.testEmail);
api.post("/notifications/test-whatsapp", notifications.testWhatsApp);
api.get("/whatsapp/link", notifications.whatsappLinkStatus);
api.post("/whatsapp/link/connect", notifications.whatsappLinkConnect);
api.post("/whatsapp/link/pair-code", notifications.whatsappLinkCode);
api.post("/whatsapp/link/disconnect", notifications.whatsappLinkDisconnect);

api.get("/push/public-key", notifications.pushPublicKey);
api.post(
  "/push/subscribe",
  validateBody(s.pushSubscribeSchema),
  notifications.subscribePush,
);
api.post(
  "/push/unsubscribe",
  validateBody(s.pushUnsubscribeSchema),
  notifications.unsubscribePush,
);
api.post("/push/test", notifications.testPush);

api.get("/settings", settings.getSettingsHandler);
api.patch(
  "/settings",
  validateBody(s.updateSettingsSchema),
  settings.updateSettings,
);

api.get("/export/:entity", exportCsv);

api.get("/reports/period", reports.periodReport);
api.get("/reports/animals", reports.animalsReport);
api.get("/reports/breeding", reports.breedingReport);
api.get("/reports/medical", reports.medicalReport);

api.post("/uploads/photo", photoUpload, uploadPhoto);
api.use(
  "/uploads",
  express.static(uploadRoot, {
    maxAge: "30d",
    immutable: true,
    index: false,
    fallthrough: false,
  }),
);
