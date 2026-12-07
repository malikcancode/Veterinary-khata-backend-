import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import multer from "multer";
import { env } from "../config/env.js";
import { HttpError } from "../utils/http-error.js";

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { message: `Route ${req.method} ${req.path} not found` } });
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { message: err.message, details: err.details } });
  }
  if (err instanceof multer.MulterError) {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? `Photo must be smaller than ${env.maxUploadMb} MB`
        : err.message;
    return res.status(400).json({ error: { message } });
  }
  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({ path: e.path, message: e.message }));
    return res.status(400).json({ error: { message: details[0]?.message ?? "Invalid data", details } });
  }
  if (err instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: { message: `Invalid ${err.path}` } });
  }
  const mongoErr = err as { code?: number; keyValue?: Record<string, unknown> };
  if (mongoErr?.code === 11000) {
    const field = Object.keys(mongoErr.keyValue ?? {})[0] ?? "value";
    const message =
      field === "tag" ? "An animal with this tag already exists" : `Duplicate ${field}`;
    return res.status(409).json({ error: { message } });
  }
  if ((err as { type?: string })?.type === "entity.parse.failed") {
    return res.status(400).json({ error: { message: "Malformed JSON body" } });
  }

  console.error(err);
  res.status(500).json({
    error: {
      message: env.isProduction ? "Something went wrong" : String((err as Error)?.message ?? err),
    },
  });
}
