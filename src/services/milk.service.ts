import type { Types } from "mongoose";
import { MilkRecord } from "../models/MilkRecord.js";
import { addDays } from "../utils/dates.js";
import { notify } from "./notification.service.js";
import type { FarmSettings } from "./settings.service.js";

type MilkDoc = InstanceType<typeof MilkRecord>;

/** Average daily total over the baseline window before `date`, or null if too little history. */
export async function baselineFor(animal: Types.ObjectId | string, date: Date, days: number) {
  const rows = await MilkRecord.find({
    animal,
    date: { $gte: addDays(date, -days), $lt: date },
    total: { $gt: 0 },
  })
    .select("total")
    .lean();
  if (rows.length < 3) return null;
  return rows.reduce((sum, r) => sum + (r.total ?? 0), 0) / rows.length;
}

/**
 * Flags an unusual drop: the day's total is below the recent baseline by more
 * than the farm's configured percentage. Only evaluated once both sessions are in.
 */
export async function evaluateDrop(
  record: MilkDoc,
  animal: { _id: Types.ObjectId; name?: string | null; tag: string },
  settings: FarmSettings,
) {
  const complete = (record.morning ?? 0) > 0 && (record.evening ?? 0) > 0;
  const hadAlert = Boolean(record.dropAlert?.percent);
  if (!complete) {
    if (hadAlert) {
      record.dropAlert = undefined;
      await record.save();
    }
    return null;
  }
  const baseline = await baselineFor(animal._id, record.date, settings.milkBaselineDays ?? 7);
  if (!baseline) return null;
  const threshold = (settings.milkDropPercent ?? 20) / 100;
  const dropRatio = (baseline - (record.total ?? 0)) / baseline;

  if (dropRatio >= threshold) {
    const percent = Math.round(dropRatio * 100);
    record.dropAlert = { percent, baseline: Math.round(baseline * 10) / 10 };
    await record.save();
    if (!hadAlert) {
      const label = animal.name ? `${animal.name} (Tag ${animal.tag})` : `Tag ${animal.tag}`;
      await notify(
        {
          kind: "milk_drop",
          title: `Milk drop: ${label}`,
          body: `${record.total} L vs ${record.dropAlert.baseline} L average (-${percent}%).`,
          link: `/animals/${String(animal._id)}`,
          animal: animal._id,
        },
        settings,
      );
    }
    return record.dropAlert;
  }
  if (hadAlert) {
    record.dropAlert = undefined;
    await record.save();
  }
  return null;
}
