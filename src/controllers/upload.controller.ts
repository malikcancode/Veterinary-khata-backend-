import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import multer from "multer";
import { env } from "../config/env.js";
import {
  cloudinaryConfigured,
  uploadToCloudinary,
} from "../services/photo-storage.service.js";
import { badRequest } from "../utils/http-error.js";

export const uploadRoot = path.resolve(env.uploadDir);
try {
  fs.mkdirSync(uploadRoot, { recursive: true });
} catch (error) {
  // Never let a read-only disk stop the API from starting.
  console.warn("Upload folder unavailable:", (error as Error).message);
}

const ALLOWED: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

// With Cloudinary the photo is held in memory and sent on; otherwise it is
// written to the upload folder.
export const photoUpload = multer({
  storage: cloudinaryConfigured()
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: (_req, _file, cb) => {
          fs.mkdir(uploadRoot, { recursive: true }, (error) =>
            cb(error, uploadRoot),
          );
        },
        filename: (_req, file, cb) =>
          cb(null, `${crypto.randomUUID()}${ALLOWED[file.mimetype] ?? ""}`),
      }),
  limits: { fileSize: env.maxUploadMb * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED[file.mimetype]) cb(null, true);
    else cb(badRequest("Photo must be a JPG, PNG or WebP image"));
  },
}).single("photo");

export async function uploadPhoto(req: Request, res: Response) {
  if (!req.file) throw badRequest("Choose a photo to upload");
  if (cloudinaryConfigured()) {
    const url = await uploadToCloudinary(req.file);
    return res.status(201).json({ url });
  }
  res.status(201).json({ url: `/api/uploads/${req.file.filename}` });
}
