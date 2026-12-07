/**
 * Uploads animal photos to Cloudinary (signed upload over its REST API), so
 * they are kept on hosts without a persistent disk. Large photos are scaled
 * down to 1600 px on the longest side when stored.
 */
import crypto from "node:crypto";
import { env } from "../config/env.js";

export function cloudinaryConfigured() {
  const c = env.cloudinary;
  return Boolean(c.cloudName && c.apiKey && c.apiSecret);
}

export async function uploadToCloudinary(
  file: { buffer: Buffer; mimetype: string; originalname: string },
): Promise<string> {
  const { cloudName, apiKey, apiSecret, folder } = env.cloudinary;
  const params: Record<string, string> = {
    folder,
    timestamp: String(Math.floor(Date.now() / 1000)),
    transformation: "c_limit,w_1600,h_1600",
  };
  // Signature: the parameters sorted by name, joined as a query string, plus the secret.
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  const signature = crypto
    .createHash("sha1")
    .update(toSign + apiSecret)
    .digest("hex");

  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }),
    file.originalname || "photo",
  );
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append("api_key", apiKey);
  form.append("signature", signature);

  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
    { method: "POST", body: form, signal: AbortSignal.timeout(30_000) },
  );
  const body = (await res.json().catch(() => ({}))) as {
    secure_url?: string;
    error?: { message?: string };
  };
  if (!res.ok || !body.secure_url) {
    throw new Error(body.error?.message ?? `Photo upload failed (${res.status})`);
  }
  return body.secure_url;
}
