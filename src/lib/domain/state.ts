import { istParts } from "../time";
import { bookingWindow, nextWindowAfter, sessionsOnDate, type BookingWindow } from "./schedule";
import type { BookingState, ClinicSettings, Session, Slot } from "./types";

export type StateResult = {
  state: BookingState;
  /** The session this state is about (current, or the next one to open). */
  session: Session | null;
  window: BookingWindow | null;
  /** When bookings next open, if they are not open now. */
  nextBookingAt: number | null;
  canBook: boolean;
  /** True when `session` is running (or still has patients after closing), not just the next one to open. */
  active: boolean;
};

export type StateInput = {
  now: number;
  slots: Slot[];
  settings: ClinicSettings;
  /**
   * A session that has already passed its closing time but still has patients waiting, serving
   * or on hold. It stays active so the queue can be finished. Found by the server from the queue.
   */
  overrun?: Session | null;
};

/** Find the session that matters right now. Windows never leak across sessions. */
export function currentSession(now: number, slots: Slot[], settings: ClinicSettings) {
  const today = istParts(now).date;
  const todays = sessionsOnDate(slots, today).map((session) => ({ session, window: bookingWindow(session, settings) }));

  const bookable = todays.find((x) => now >= x.window.opensAt && now < x.window.stopsAt);
  if (bookable) return { ...bookable, kind: "window" as const };

  const running = todays.find((x) => now >= x.session.opensAt && now < x.session.closesAt);
  if (running) return { ...running, kind: "stopped" as const };

  return null;
}

export function deriveBookingState(input: StateInput): StateResult {
  const { now, slots, settings } = input;
  const current =
    currentSession(now, slots, settings) ??
    (input.overrun ? { session: input.overrun, window: bookingWindow(input.overrun, settings), kind: "stopped" as const } : null);
  const next = current ? null : nextWindowAfter(now, slots, settings);

  const base = {
    session: current?.session ?? next?.session ?? null,
    window: current?.window ?? next?.window ?? null,
    nextBookingAt: next?.window.opensAt ?? null,
    canBook: false,
    active: !!current,
  };

  const done = (state: BookingState, extra: Partial<StateResult> = {}): StateResult => ({
    ...base,
    ...extra,
    state,
    canBook: state === "early_booking" || state === "open",
  });

  if (!current) {
    const startsToday = !!next && istParts(next.window.opensAt).date === istParts(now).date;
    const state: BookingState = startsToday ? "before_window" : "day_closed";
    return settings.systemOn ? done(state) : done("paused");
  }

  // No token limits: the only things that stop bookings are the window and the On/Off switch.
  if (!settings.systemOn) return done("paused");
  if (current.kind === "stopped") return done("bookings_stopped");
  if (now < current.session.opensAt) return done("early_booking");
  return done("open");
}

