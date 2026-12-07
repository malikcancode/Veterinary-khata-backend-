import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { User } from "../models/User.js";
import { unauthorized } from "../utils/http-error.js";

export type AuthPayload = { sub: string; email: string; tv: number };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

export function readToken(req: Request): string | undefined {
  const cookieToken = req.cookies?.[env.cookieName] as string | undefined;
  if (cookieToken) return cookieToken;
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  return undefined;
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = readToken(req);
  if (!token) return next(unauthorized());
  let payload: AuthPayload;
  try {
    payload = jwt.verify(token, env.jwtSecret) as AuthPayload;
  } catch {
    return next(unauthorized("Session expired. Please sign in again."));
  }
  // tokenVersion lets a password change invalidate every existing session.
  const user = await User.findById(payload.sub).select("email tokenVersion").lean();
  if (!user || (user.tokenVersion ?? 0) !== payload.tv) {
    return next(unauthorized("Session expired. Please sign in again."));
  }
  req.user = { id: String(user._id), email: user.email };
  next();
}
