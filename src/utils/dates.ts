/**
 * All calendar dates (birth dates, record dates, due dates) are stored as
 * UTC midnight of the calendar day. "Today" is resolved in the farm's
 * configured time zone so reminders flip at the farm's midnight.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

export function toDay(input: string | Date): Date {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    return new Date(`${input}T00:00:00.000Z`);
  }
  const d = new Date(input);
  if (Number.isNaN(d.getTime()))
    throw new Error(`Invalid date: ${String(input)}`);
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
}

export function formatDay(date: Date | null | undefined): string {
  if (!date) return "";
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** Adds calendar months, clamping to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(date.getUTCDate(), lastDay)));
}

export type Span = { value: number; unit: "days" | "months" };

export function addSpan(date: Date, span: Span): Date {
  return span.unit === "months"
    ? addMonths(date, span.value)
    : addDays(date, span.value);
}

/** Approximate length in days, for projecting repeating cycles. */
export function spanDays(span: Span): number {
  return span.unit === "months" ? Math.round(span.value * 30.44) : span.value;
}

export function diffDays(later: Date, earlier: Date): number {
  return Math.round(
    (toDay(later).getTime() - toDay(earlier).getTime()) / DAY_MS,
  );
}

export function todayInZone(timeZone: string, now: Date = new Date()): Date {
  let parts: string;
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    parts = now.toISOString().slice(0, 10);
  }
  return toDay(parts);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}
