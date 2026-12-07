import { z } from "zod";
import { toDay } from "../utils/dates.js";

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");

export const day = z
  .union([z.string(), z.date()])
  .refine((v) => {
    try {
      toDay(v);
      return true;
    } catch {
      return false;
    }
  }, "Invalid date")
  .transform((v) => toDay(v));

const blankToNull = (v: unknown) => (v === "" ? null : v);

/** Optional date: "" or null clears it, missing leaves it untouched. */
export const optionalDay = z.preprocess(blankToNull, day.nullable().optional());
export const optionalId = z.preprocess(blankToNull, objectId.nullable().optional());
export const optionalNumber = (min: number, max: number) =>
  z.preprocess(blankToNull, z.coerce.number().min(min).max(max).nullable().optional());
export const text = (max: number) => z.string().trim().max(max);
export const clientId = z.string().trim().min(8).max(64).optional();
