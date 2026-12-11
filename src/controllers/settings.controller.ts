import type { Request, Response } from "express";
import { env } from "../config/env.js";
import { DEFAULT_SPECIES_RULES } from "../models/Settings.js";
import { SPECIES } from "../models/constants.js";
import {
  emailConfigured,
  pushConfigured,
} from "../services/notification.service.js";
import { whatsappConfigured } from "../services/whatsapp.service.js";
import { getSettings, ruleFor } from "../services/settings.service.js";
import { toApi } from "../utils/serialize.js";

async function present() {
  const settings = await getSettings();
  const obj = toApi<Record<string, unknown>>(settings);
  obj.speciesRules = Object.fromEntries(
    SPECIES.map((s) => [s, ruleFor(settings, s)]),
  );
  return {
    settings: obj,
    defaults: { speciesRules: DEFAULT_SPECIES_RULES },
    server: {
      emailConfigured: emailConfigured(),
      pushConfigured: pushConfigured(),
      whatsappConfigured: await whatsappConfigured(),
      whatsappProvider: env.whatsapp.provider,
    },
  };
}

export async function getSettingsHandler(_req: Request, res: Response) {
  res.json(await present());
}

export async function updateSettings(req: Request, res: Response) {
  const settings = await getSettings();
  const { speciesRules, notifications, ...rest } = req.body as {
    speciesRules?: Record<string, Record<string, unknown>>;
    notifications?: Record<string, boolean>;
    reminderLeadDays?: number[];
  };
  if (rest.reminderLeadDays) {
    rest.reminderLeadDays = [...new Set(rest.reminderLeadDays)].sort(
      (a, b) => b - a,
    );
  }
  settings.set(rest);
  if (speciesRules) {
    for (const [species, patch] of Object.entries(speciesRules)) {
      settings.set(`speciesRules.${species}`, {
        ...ruleFor(settings, species),
        ...patch,
      });
    }
  }
  if (notifications) {
    for (const [key, value] of Object.entries(notifications)) {
      settings.set(`notifications.${key}`, value);
    }
  }
  await settings.save();
  res.json(await present());
}
