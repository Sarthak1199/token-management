export type VisitType = "Consult" | "Follow-up" | "Procedure";
/** A token is in the queue (waiting), being seen (serving), seen (done), or skipped (did not show up, or left). */
export type TokenStatus = "waiting" | "serving" | "done" | "skipped";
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

export type Stage = "waiting" | "near" | "almost" | "turn" | "done" | "skipped";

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
};

export const DEFAULT_SETTINGS: ClinicSettings = {
  systemOn: true,
  bookingOpenLeadMin: 60,
  bookingStopLeadMin: 60,
  minutesConsult: 10,
  minutesFollowup: 6,
  minutesProcedure: 20,
};

/** The minimum a queue calculation needs to know about a token. */
export type QueueToken = {
  id: string;
  tokenNo: number;
  status: TokenStatus;
  visitType: VisitType;
};
