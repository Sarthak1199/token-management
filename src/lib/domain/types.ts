export type VisitType = "Consult" | "Follow-up" | "Procedure";
/** no_show: did not show up when called; skipped by reception. */
export type TokenStatus = "waiting" | "serving" | "held" | "done" | "left" | "no_show";
export type Gender = "Female" | "Male" | "Other" | "Prefer not to say";

export const VISIT_TYPES: VisitType[] = ["Consult", "Follow-up", "Procedure"];
export const GENDERS: Gender[] = ["Female", "Male", "Other", "Prefer not to say"];

export type BookingState =
  | "day_closed"
  | "before_window"
  | "early_booking"
  | "open"
  | "bookings_stopped"
  | "paused";

export type Stage = "waiting" | "near" | "almost" | "turn" | "held" | "done" | "skipped";

/** One opening-time row. day: 0 = Monday. */
export type Slot = {
  day: number;
  slotIdx: 0 | 1;
  opens: string; // HH:MM IST
  closes: string; // HH:MM IST
};

/** A concrete clinic session on a date. Times are epoch ms. */
export type Session = {
  id: string;
  visitDate: string;
  slotIdx: 0 | 1;
  opensAt: number;
  closesAt: number;
};

export type ClinicSettings = {
  systemOn: boolean;
  bookingOpenLeadMin: number;
  bookingStopLeadMin: number;
  minutesConsult: number;
  minutesFollowup: number;
  minutesProcedure: number;
  nearAhead: number;
  almostAhead: number;
  requireOtp: boolean;
};

export const DEFAULT_SETTINGS: ClinicSettings = {
  systemOn: true,
  bookingOpenLeadMin: 60,
  bookingStopLeadMin: 60,
  minutesConsult: 10,
  minutesFollowup: 6,
  minutesProcedure: 20,
  nearAhead: 5,
  almostAhead: 2,
  requireOtp: false,
};

/** The minimum a queue calculation needs to know about a token. */
export type QueueToken = {
  id: string;
  tokenNo: number;
  status: TokenStatus;
  visitType: VisitType;
  position: number;
};
