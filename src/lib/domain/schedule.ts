import { addDays, dowOfDate, istToEpoch, istParts, MS } from "../time";
import type { ClinicSettings, Session, Slot } from "./types";

export function sessionId(date: string, slotIdx: number) {
  return `${date}#${slotIdx}`;
}

/** Concrete sessions for one date, ordered by opening time. */
export function sessionsOnDate(slots: Slot[], date: string): Session[] {
  const dow = dowOfDate(date);
  return slots
    .filter((s) => s.day === dow)
    .map((s) => ({
      id: sessionId(date, s.slotIdx),
      visitDate: date,
      slotIdx: s.slotIdx,
      opensAt: istToEpoch(date, s.opens),
      closesAt: istToEpoch(date, s.closes),
    }))
    .sort((a, b) => a.opensAt - b.opensAt);
}

export type BookingWindow = { opensAt: number; stopsAt: number };

/** Bookings open `open lead` min before opening and stop `stop lead` min before closing. */
export function bookingWindow(session: Session, s: Pick<ClinicSettings, "bookingOpenLeadMin" | "bookingStopLeadMin">): BookingWindow {
  return {
    opensAt: session.opensAt - s.bookingOpenLeadMin * MS.MIN,
    stopsAt: session.closesAt - s.bookingStopLeadMin * MS.MIN,
  };
}

/** First session whose booking window opens after `now`, looking up to a week ahead. */
export function nextWindowAfter(
  now: number,
  slots: Slot[],
  settings: ClinicSettings,
): { session: Session; window: BookingWindow } | null {
  const today = istParts(now).date;
  for (let i = 0; i <= 7; i++) {
    for (const session of sessionsOnDate(slots, addDays(today, i))) {
      const window = bookingWindow(session, settings);
      if (window.opensAt > now) return { session, window };
    }
  }
  return null;
}

/** The next time the clinic opens (a session starting after `now`), today or in the coming week. */
export function nextOpeningAfter(now: number, slots: Slot[]): Session | null {
  const today = istParts(now).date;
  for (let i = 0; i <= 7; i++) {
    const found = sessionsOnDate(slots, addDays(today, i)).find((s) => s.opensAt > now);
    if (found) return found;
  }
  return null;
}
