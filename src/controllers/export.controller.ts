import type { Request, Response } from "express";
import { Animal } from "../models/Animal.js";
import { BreedingRecord } from "../models/BreedingRecord.js";
import { HealthRecord } from "../models/HealthRecord.js";
import { MilkRecord } from "../models/MilkRecord.js";
import { Reminder } from "../models/Reminder.js";
import { toCsv } from "../utils/csv.js";
import { formatDay, toDay } from "../utils/dates.js";
import { badRequest } from "../utils/http-error.js";

type Ref = { tag?: string; name?: string } | null | undefined;
const tagOf = (a: unknown) => (a as Ref)?.tag ?? "";
const nameOf = (a: unknown) => (a as Ref)?.name ?? "";

function dateFilter(req: Request, field: string) {
  const { from, to } = req.query as { from?: string; to?: string };
  if (!from && !to) return {};
  try {
    return {
      [field]: {
        ...(from ? { $gte: toDay(from) } : {}),
        ...(to ? { $lte: toDay(to) } : {}),
      },
    };
  } catch {
    throw badRequest("Invalid date range");
  }
}

const exporters: Record<string, (req: Request) => Promise<{ headers: string[]; rows: unknown[][] }>> = {
  async animals() {
    const items = await Animal.find().sort({ tag: 1 }).populate("mother", "tag").lean();
    return {
      headers: ["Tag", "Name", "Species", "Breed", "Gender", "Birth date", "Mother tag", "Status", "Notes", "Created"],
      rows: items.map((a) => [
        a.tag, a.name, a.species, a.breed, a.gender, formatDay(a.birthDate),
        tagOf(a.mother) || a.motherTag, a.status, a.notes, formatDay(a.createdAt),
      ]),
    };
  },
  async health(req) {
    const items = await HealthRecord.find(dateFilter(req, "date")).sort({ date: -1 }).populate("animal", "tag name").lean();
    return {
      headers: ["Date", "Tag", "Animal", "Type", "Title", "Medicine", "Dose", "Vet", "Cost", "Next due", "Repeat days", "Notes"],
      rows: items.map((r) => [
        formatDay(r.date), tagOf(r.animal), nameOf(r.animal), r.type, r.title, r.medicine, r.dose,
        r.vet, r.cost, formatDay(r.nextDueDate), r.repeatEveryDays, r.notes,
      ]),
    };
  },
  async breeding(req) {
    const items = await BreedingRecord.find(dateFilter(req, "date")).sort({ date: -1 }).populate("animal", "tag name").lean();
    return {
      headers: ["Date", "Tag", "Animal", "Event", "Method", "Sire", "Result", "Offspring", "Next heat", "Pregnancy check", "Expected birth", "Notes"],
      rows: items.map((r) => [
        formatDay(r.date), tagOf(r.animal), nameOf(r.animal), r.type, r.method, r.sire, r.pregnancyResult,
        r.offspringCount, formatDay(r.nextHeatDate), formatDay(r.pregnancyCheckDate), formatDay(r.expectedBirthDate), r.notes,
      ]),
    };
  },
  async milk(req) {
    const items = await MilkRecord.find(dateFilter(req, "date")).sort({ date: -1 }).populate("animal", "tag name").lean();
    return {
      headers: ["Date", "Tag", "Animal", "Morning (L)", "Evening (L)", "Total (L)", "Drop alert %", "Notes"],
      rows: items.map((r) => [
        formatDay(r.date), tagOf(r.animal), nameOf(r.animal), r.morning, r.evening, r.total, r.dropAlert?.percent, r.notes,
      ]),
    };
  },
  async reminders(req) {
    const items = await Reminder.find(dateFilter(req, "dueDate")).sort({ dueDate: 1 }).populate("animal", "tag name").lean();
    return {
      headers: ["Due date", "Tag", "Animal", "Type", "Title", "Status", "Completed", "Repeat days", "Notes"],
      rows: items.map((r) => [
        formatDay(r.dueDate), tagOf(r.animal), nameOf(r.animal), r.type, r.title, r.status,
        formatDay(r.completedAt), r.repeatEveryDays, r.notes,
      ]),
    };
  },
};

export async function exportCsv(req: Request, res: Response) {
  const entity = String(req.params.entity);
  const exporter = exporters[entity];
  if (!exporter) throw badRequest(`Unknown export "${entity}"`);
  const { headers, rows } = await exporter(req);
  const filename = `${entity}-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(toCsv(headers, rows as never));
}
