import bcrypt from "bcryptjs";
import { env } from "../config/env.js";
import { User } from "../models/User.js";
import { getSettings } from "./settings.service.js";

/** v1 is single-owner: create the admin account on first boot from env. */
export async function ensureAdmin() {
  const count = await User.countDocuments();
  if (count > 0) return;
  await User.create({
    email: env.adminEmail,
    name: env.adminName,
    passwordHash: await bcrypt.hash(env.adminPassword, 12),
  });
  console.log(`Created admin account ${env.adminEmail}. Change the password in Settings.`);
}

export async function bootstrapData() {
  await ensureAdmin();
  const settings = await getSettings();
  if (!settings.notificationEmail) {
    settings.notificationEmail = env.adminEmail;
    await settings.save();
  }
}
