import type { Request, Response } from "express";
import { Animal } from "../models/Animal.js";
import { MilkRecord } from "../models/MilkRecord.js";
import { Notification } from "../models/Notification.js";
import { Reminder } from "../models/Reminder.js";
import { getSettings } from "../services/settings.service.js";
import { addDays, formatDay, todayInZone } from "../utils/dates.js";
import { toApi } from "../utils/serialize.js";
import { windowRange } from "./reminders.controller.js";

export async function getDashboard(_req: Request, res: Response) {
  const settings = await getSettings();
  const today = todayInZone(settings.timezone);
  const pending = (window: string) =>
    Reminder.find({ status: "pending", dueDate: windowRange(window, today)! })
      .sort({ dueDate: 1 })
      .limit(100)
      .populate("animal", "tag name species")
      .lean();

  const [
    overdue,
    dueToday,
    tomorrow,
    week,
    species,
    milkWeek,
    unread,
    alerts,
    completedWeek,
    later,
  ] = await Promise.all([
    // Past-date reminders have expired and live in reminder history.
    Promise.resolve([] as Awaited<ReturnType<typeof pending>>),
    pending("today"),
    pending("tomorrow"),
    pending("week"),
    Animal.aggregate([
      { $match: { status: "active" } },
      { $group: { _id: "$species", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    MilkRecord.aggregate([
      { $match: { date: { $gte: addDays(today, -6), $lte: today } } },
      {
        $group: {
          _id: "$date",
          morning: { $sum: "$morning" },
          evening: { $sum: "$evening" },
          total: { $sum: "$total" },
        },
      },
    ]),
    Notification.countDocuments({ read: false }),
    MilkRecord.countDocuments({
      "dropAlert.percent": { $gt: 0 },
      date: { $gte: addDays(today, -2) },
    }),
    Reminder.countDocuments({
      status: "done",
      completedAt: { $gte: addDays(today, -6) },
    }),
    // Upcoming beyond the 7-day window, so Home can point to them.
    Reminder.countDocuments({
      status: "pending",
      dueDate: { $gt: addDays(today, 7) },
    }),
  ]);

  const byDay = new Map(milkWeek.map((d) => [formatDay(d._id as Date), d]));
  const milkTrend = Array.from({ length: 7 }, (_, i) => {
    const date = formatDay(addDays(today, i - 6));
    const row = byDay.get(date);
    return {
      date,
      morning: round(row?.morning ?? 0),
      evening: round(row?.evening ?? 0),
      total: round(row?.total ?? 0),
    };
  });
  const totalAnimals = species.reduce((s, r) => s + (r.count as number), 0);

  res.json({
    today: formatDay(today),
    farmName: settings.farmName,
    tasks: {
      overdue: toApi(overdue),
      today: toApi(dueToday),
      tomorrow: toApi(tomorrow),
      week: toApi(week),
    },
    counts: {
      overdue: overdue.length,
      today: dueToday.length,
      tomorrow: tomorrow.length,
      week: week.length,
      completedWeek,
      later,
    },
    animals: {
      total: totalAnimals,
      bySpecies: species.map((s) => ({ species: s._id, count: s.count })),
    },
    milk: {
      today: milkTrend[6]!.total,
      yesterday: milkTrend[5]!.total,
      trend: milkTrend,
      dropAlerts: alerts,
    },
    unreadNotifications: unread,
  });
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}
