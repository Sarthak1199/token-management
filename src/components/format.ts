import { istParts, formatClock, DAY_NAMES } from "@/lib/time";
import { addDays } from "@/lib/time";

/** "10:00 am" today, "Tomorrow 10:00 am", or "Mon 10:00 am". */
export function whenLabel(ms: number, now: number): string {
  const d = istParts(ms).date;
  const today = istParts(now).date;
  const time = formatClock(ms);
  if (d === today) return time;
  if (d === addDays(today, 1)) return `Tomorrow ${time}`;
  return `${DAY_NAMES[istParts(ms).dow].slice(0, 3)} ${time}`;
}

