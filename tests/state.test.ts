import { describe, expect, it } from "vitest";
import { deriveBookingState } from "@/lib/domain/state";
import { DEFAULT_SETTINGS, type BookingState, type QueueToken } from "@/lib/domain/types";
import { at, SUN, wedDouble, wedSingle } from "./helpers";

const S = DEFAULT_SETTINGS;
const state = (hhmm: string, slots = wedSingle, settings = S, _queue: QueueToken[] = [], date?: string) =>
  deriveBookingState({ now: at(hhmm, date), slots, settings }).state;

const waiting = (n: number): QueueToken[] =>
  Array.from({ length: n }, (_, i) => ({ id: `t${i}`, tokenNo: i + 1, status: "waiting", visitType: "Consult", position: i + 1 }));

describe("booking window, session 11:00-14:00, leads 60/60", () => {
  const table: [string, BookingState][] = [
    ["09:59", "before_window"],
    ["10:00", "early_booking"],
    ["10:59", "early_booking"],
    ["11:00", "open"],
    ["12:59", "open"],
    ["13:00", "bookings_stopped"],
    ["13:59", "bookings_stopped"],
    ["14:00", "day_closed"],
  ];
  it.each(table)("%s is %s", (t, expected) => expect(state(t)).toBe(expected));

  it("only early_booking and open accept bookings", () => {
    const can = (t: string) => deriveBookingState({ now: at(t), slots: wedSingle, settings: S }).canBook;
    expect([can("09:59"), can("10:30"), can("11:30"), can("13:30"), can("14:30")]).toEqual([false, true, true, false, false]);
  });
});

describe("lead values move the edges", () => {
    it("0 and 0", () => {
    const s = { ...S, bookingOpenLeadMin: 0, bookingStopLeadMin: 0 };
    expect(state("10:59", wedSingle, s)).toBe("before_window");
    expect(state("11:00", wedSingle, s)).toBe("open");
    expect(state("13:50", wedSingle, s)).toBe("open");
    const r = deriveBookingState({ now: at("13:00"), slots: wedSingle, settings: s });
    expect(r.window?.stopsAt).toBe(at("14:00"));
    expect(state("14:00", wedSingle, s)).toBe("day_closed");
  });
  it("30 and 30", () => {
    const s = { ...S, bookingOpenLeadMin: 30, bookingStopLeadMin: 30 };
    expect(state("10:29", wedSingle, s)).toBe("before_window");
    expect(state("10:30", wedSingle, s)).toBe("early_booking");
    expect(state("13:29", wedSingle, s)).toBe("open");
    expect(state("13:30", wedSingle, s)).toBe("bookings_stopped");
  });
  it("90 and 90", () => {
    const s = { ...S, bookingOpenLeadMin: 90, bookingStopLeadMin: 90 };
    expect(state("09:29", wedSingle, s)).toBe("before_window");
    expect(state("09:30", wedSingle, s)).toBe("early_booking");
    expect(state("12:29", wedSingle, s)).toBe("open");
    expect(state("12:30", wedSingle, s)).toBe("bookings_stopped");
  });
});

describe("two sessions on one day", () => {
  it("windows do not leak across sessions", () => {
    expect(state("08:59", wedDouble)).toBe("before_window");
    expect(state("09:00", wedDouble)).toBe("early_booking");
    expect(state("10:30", wedDouble)).toBe("open");
    expect(state("13:30", wedDouble)).toBe("bookings_stopped");
    expect(state("14:30", wedDouble)).toBe("before_window"); // next session, window opens 15:00
    expect(state("15:00", wedDouble)).toBe("early_booking");
    expect(state("16:00", wedDouble)).toBe("open");
    expect(state("19:00", wedDouble)).toBe("bookings_stopped");
    expect(state("20:00", wedDouble)).toBe("day_closed");
  });
  it("the next session's window opening wins over an earlier closing tail", () => {
    const s = { ...S, bookingOpenLeadMin: 120, bookingStopLeadMin: 0 };
    // session 2 window opens 14:00, exactly when session 1 closes.
    expect(state("13:59", wedDouble, s)).toBe("open");
    expect(state("14:00", wedDouble, s)).toBe("early_booking");
  });
});

describe("closed days and pause", () => {
  it("Sunday has no sessions", () => {
    const r = deriveBookingState({ now: at("12:00", SUN), slots: wedSingle, settings: S });
    expect(r.state).toBe("day_closed");
    expect(r.nextBookingAt).toBe(at("10:00", "2026-12-09"));
  });
  it("paused overrides everything", () => {
    const off = { ...S, systemOn: false };
    for (const t of ["09:00", "10:30", "12:00", "13:30", "15:00"]) expect(state(t, wedSingle, off)).toBe("paused");
    expect(state("12:00", wedSingle, off, [], SUN)).toBe("paused");
  });
});

describe("no token limits", () => {
  it("a huge queue never closes bookings inside the window", () => {
    for (const t of ["11:00", "12:00", "12:59"]) expect(state(t, wedSingle, S, waiting(500))).toBe("open");
    expect(state("10:30", wedSingle, S, waiting(500))).toBe("early_booking");
  });
});

describe("next opening time is always known", () => {
  const next = (hhmm: string, date?: string, slots = wedDouble) => deriveBookingState({ now: at(hhmm, date), slots, settings: S }).nextOpensAt;

  it("later the same day, even while the clinic is shut between sessions", () => {
    expect(next("14:30")).toBe(at("16:00")); // morning over, evening is next
    expect(next("13:30")).toBe(at("16:00")); // bookings stopped, morning still running
    expect(next("09:00")).toBe(at("10:00")); // before opening
    expect(next("10:30")).toBe(at("16:00")); // morning is open: next is the evening
  });
  it("the next working day after the last session", () => {
    expect(next("20:30")).toBe(at("10:00", "2026-12-09")); // only Wednesdays have hours in this fixture
  });
  it("Sunday points to Monday morning", () => {
    const week = Array.from({ length: 6 }, (_, d) => [
      { day: d, slotIdx: 0 as const, opens: "11:00", closes: "13:30" },
      { day: d, slotIdx: 1 as const, opens: "16:00", closes: "19:30" },
    ]).flat();
    expect(next("12:00", SUN, week)).toBe(at("11:00", "2026-12-07")); // Sunday -> Monday 11:00
    expect(next("20:00", "2026-12-05", week)).toBe(at("11:00", "2026-12-07")); // Saturday night -> Monday
    expect(next("14:00", "2026-12-05", week)).toBe(at("16:00", "2026-12-05")); // Saturday afternoon -> Saturday evening
  });
  it("next booking time is known while a session is running", () => {
    const r = deriveBookingState({ now: at("13:30"), slots: wedDouble, settings: S });
    expect(r.state).toBe("bookings_stopped");
    expect(r.nextBookingAt).toBe(at("15:00")); // evening bookings open at 3 pm
  });
});
