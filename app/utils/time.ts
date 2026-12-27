import { isValidTimeZone, type TimezonePreference } from "./timezone";

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
];

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/**
 * Formats the time since a date in its largest unit, e.g. "3 hours ago".
 */
export function formatTimeDelta(date: Date): string {
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  for (const [unit, size] of UNITS) {
    if (seconds >= size) {
      return relative.format(-Math.floor(seconds / size), unit);
    }
  }

  return "just now";
}

/**
 * Formats the time until a date in its largest unit, e.g. "in 4 days".
 */
export function formatTimeUntil(date: Date): string {
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  for (const [unit, size] of UNITS) {
    if (seconds >= size) {
      return relative.format(Math.floor(seconds / size), unit);
    }
  }

  return "now";
}

/**
 * Picks the zone to format dates in: the browser's when the user chose
 * local time and a valid browser zone is known, otherwise the server's.
 * Undefined means the runtime default.
 */
export function resolveTimeZone({
  mode,
  serverTimeZone,
  browserTimeZone,
}: {
  mode: TimezonePreference;
  serverTimeZone?: string;
  browserTimeZone?: string;
}): string | undefined {
  const zone =
    mode === "local" && isValidTimeZone(browserTimeZone) ? browserTimeZone : serverTimeZone;
  return isValidTimeZone(zone) ? zone : undefined;
}

/**
 * Formats a date and time, e.g. "Jun 14, 2026, 9:30:00 PM". `en-US` keeps the
 * output the same on the server and in the browser.
 */
export function formatDateTime(date: Date, timeZone?: string): string {
  if (Number.isNaN(date.getTime())) {
    return "Invalid Date";
  }

  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "medium",
    ...(isValidTimeZone(timeZone) ? { timeZone } : {}),
  }).format(date);
}

/**
 * Formats a date without a time, e.g. "Jun 14, 2026".
 */
export function formatShortDate(date: Date, timeZone?: string): string {
  if (Number.isNaN(date.getTime())) {
    return "Invalid Date";
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...(isValidTimeZone(timeZone) ? { timeZone } : {}),
  }).format(date);
}
