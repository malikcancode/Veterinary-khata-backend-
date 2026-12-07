import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../config/env.js";
import { User } from "../models/User.js";
import { badRequest, unauthorized } from "../utils/http-error.js";
import { toApi } from "../utils/serialize.js";

const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
let dummyHash: string | undefined;

function issueSession(res: Response, user: { _id: unknown; email: string; tokenVersion?: number | null }) {
  const token = jwt.sign(
    { sub: String(user._id), email: user.email, tv: user.tokenVersion ?? 0 },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn as SignOptions["expiresIn"] },
  );
  res.cookie(env.cookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.cookieSecure,
    path: "/",
    maxAge: MAX_AGE_MS,
  });
}

function publicUser(user: { _id: unknown; email: string; name?: string | null; lastLoginAt?: Date | null }) {
  return toApi({ _id: user._id, email: user.email, name: user.name, lastLoginAt: user.lastLoginAt });
}

export async function login(req: Request, res: Response) {
  const { email, password } = req.body as { email: string; password: string };
  const user = await User.findOne({ email }).select("+passwordHash");
  // Compare against a dummy hash when the user is missing to keep timing uniform.
  dummyHash ??= await bcrypt.hash("timing-equaliser", 12);
  const hash = user?.passwordHash ?? dummyHash;
  const ok = await bcrypt.compare(password, hash);
  if (!user || !ok) throw unauthorized("That email or password is not correct.");

  user.lastLoginAt = new Date();
  await user.save();
  issueSession(res, user);
  res.json({ user: publicUser(user) });
}

export function logout(_req: Request, res: Response) {
  res.clearCookie(env.cookieName, { path: "/", sameSite: "lax", secure: env.cookieSecure });
  res.status(204).end();
}

export async function me(req: Request, res: Response) {
  const user = await User.findById(req.user!.id);
  if (!user) throw unauthorized();
  res.json({ user: publicUser(user) });
}

export async function changePassword(req: Request, res: Response) {
  const { currentPassword, newPassword } = req.body as { currentPassword: string; newPassword: string };
  const user = await User.findById(req.user!.id).select("+passwordHash");
  if (!user) throw unauthorized();
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw badRequest("Current password is not correct");
  }
  if (currentPassword === newPassword) throw badRequest("Choose a different new password");
  user.passwordHash = await bcrypt.hash(newPassword, 12);
  user.tokenVersion = (user.tokenVersion ?? 0) + 1; // signs out every other session
  await user.save();
  issueSession(res, user);
  res.json({ ok: true });
}
