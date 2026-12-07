import { Types } from "mongoose";

type Plain = Record<string, unknown>;

/** Converts Mongoose docs / lean objects into API shape: `_id` -> `id`, no `__v`. */
export function toApi<T = Plain>(input: unknown): T {
  return transform(
    input && typeof (input as { toObject?: unknown }).toObject === "function"
      ? (input as { toObject: () => unknown }).toObject()
      : input,
  ) as T;
}

function transform(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Types.ObjectId) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(transform);
  if (typeof value === "object") {
    if (typeof (value as { toHexString?: unknown }).toHexString === "function") {
      return (value as { toHexString: () => string }).toHexString();
    }
    const out: Plain = {};
    for (const [key, v] of Object.entries(value as Plain)) {
      if (key === "__v") continue;
      if (key === "_id") out.id = transform(v);
      else out[key] = transform(v);
    }
    return out;
  }
  return value;
}
