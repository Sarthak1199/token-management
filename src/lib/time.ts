/**
 * All business time is Asia/Kolkata (IST, UTC+05:30, no daylight saving).
 * Instants are epoch milliseconds. Never use the browser clock for rules.
 */
export const IST_OFFSET_MIN = 330;
const MIN = 60_000;
const DAY = 86_400_000;

export type IstParts = {
  date: string; // YYYY-MM-DD
  dow: number; // 0 = Monday ... 6 = Sunday
  minutes: number; // minutes since IST midnight
};

const pad = (n: number) => String(n).padStart(2, "0");

export function istParts(ms: number): IstParts {
  const shifted = new Date(ms + IST_OFFSET_MIN * MIN);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth() + 1;
  const d = shifted.getUTCDate();
  const jsDow = shifted.getUTCDay(); // 0 = Sunday
  return {
    date: `${y}-${pad(m)}-${pad(d)}`,
    dow: (jsDow + 6) % 7,
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

/** "YYYY-MM-DD" plus "HH:MM" (IST) to an instant. */
export function istToEpoch(date: string, hhmm: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  return Date.UTC(y, mo - 1, d, h, mi) - IST_OFFSET_MIN * MIN;
}

export function addDays(date: string, n: number): string {
  const [y, mo, d] = date.split("-").map(Number);
  const t = Date.UTC(y, mo - 1, d) + n * DAY;
  const x = new Date(t);
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
}

export function dowOfDate(date: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  return (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() + 6) % 7;
}

/** 14:05 -> "2:05 pm" */
export function formatClock(ms: number): string {
  const { minutes } = istParts(ms);
  return formatMinutes(minutes);
}

export function formatMinutes(minutes: number): string {
  const h24 = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const suffix = h24 >= 12 ? "pm" : "am";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${pad(m)} ${suffix}`;
}

/** "HH:MM" -> "2:05 pm" */
export function formatHHMM(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return formatMinutes(h * 60 + m);
}

/** 175 -> "2h 55m", 40 -> "40m", 0 -> "0m" */
export function formatDuration(totalMin: number): string {
  const t = Math.max(0, Math.round(totalMin));
  const h = Math.floor(t / 60);
  const m = t % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export const roundTo5 = (min: number) => Math.round(min / 5) * 5;

export const MS = { MIN, DAY };

export const DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;
