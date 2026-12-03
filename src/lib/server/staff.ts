import { z } from "zod";
import { displayPhone } from "../domain/patient";
import { etaFromMinutes, minutesAheadOf, remainingQueueMinutes, tokensAhead, waitingList } from "../domain/wait";
import { addDays, istParts, MS } from "../time";
import { VISIT_TYPES, type BookingState, type ClinicSettings, type Gender, type Slot, type TokenStatus, type VisitType } from "../domain/types";
import { QueueMovedError, type Repository, type Token } from "../repo/types";
import { customerUrl } from "./qr";
import { resolveNow } from "./session";

/** A row of the reception queue. Staff only: it contains names and phone numbers. */
export type StaffRow = {
  tokenId: string;
  tokenNo: number;
  name: string;
  phone: string;
  patientCode: string;
  age: number | null;
  gender: Gender | null;
  visitType: VisitType;
  status: "serving" | "waiting" | "held";
  issuedAt: number;
  /** When this patient is expected to be seen (waiting only). */
  estAtMs: number | null;
  estInMin: number | null;
  ahead: number;
};

export type StaffState = {
  serverNow: number;
  state: BookingState;
  systemOn: boolean;
  canBook: boolean;
  active: boolean;
  serving: StaffRow | null;
  nextUp: StaffRow | null;
  summary: { waiting: number; held: number; seen: number; expectedFinishAt: number | null; bookingStopsAt: number | null; clinicClosesAt: number | null; clinicOpensAt: number | null };
  /** Held first, then everyone waiting, in queue order (capped at 300). The screen pages through it. */
  queue: StaffRow[];
  settings: Pick<ClinicSettings, "bookingOpenLeadMin" | "bookingStopLeadMin" | "minutesConsult" | "minutesFollowup" | "minutesProcedure">;
  schedule: { day: number; rows: { opens: string; closes: string }[] }[];
  customerUrl: string;
};

export class StaffError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

const MAX_QUEUE_ROWS = 300;

export async function buildStaffState(repo: Repository, now: number): Promise<StaffState> {
  const { result, settings, slots, session, queue } = await resolveNow(repo, now);
  const live = queue.filter((t) => t.status === "serving" || t.status === "waiting" || t.status === "held");

  const servingTok = live.find((t) => t.status === "serving");
  const waiting = waitingList(queue);
  const held = live.filter((t) => t.status === "held").sort((a, b) => a.tokenNo - b.tokenNo);
  const pending = [...held, ...waiting];
  const shown = pending.slice(0, MAX_QUEUE_ROWS);

  // One database read for every patient on screen, not one per row.
  const wanted = [...new Set([servingTok, waiting[0], ...shown].filter((t): t is Token => !!t).map((t) => t.patientId))];
  const people = new Map((await repo.getPatients(wanted)).map((p) => [p.id, p]));

  const row = (t: Token): StaffRow => {
    const p = people.get(t.patientId);
    let estAtMs: number | null = null;
    let estInMin: number | null = null;
    if (t.status === "waiting" && session) {
      const eta = etaFromMinutes(minutesAheadOf(t, queue, settings), now, session);
      estAtMs = eta.atMs;
      estInMin = eta.waitMin;
    }
    return {
      tokenId: t.id,
      tokenNo: t.tokenNo,
      name: p?.fullName ?? "",
      phone: p ? displayPhone(p.phoneE164) : "",
      patientCode: p?.patientCode ?? "",
      age: p?.age ?? null,
      gender: p?.gender ?? null,
      visitType: t.visitType,
      status: t.status as StaffRow["status"],
      issuedAt: t.issuedAt,
      estAtMs,
      estInMin,
      ahead: t.status === "waiting" ? tokensAhead(t, queue) : 0,
    };
  };

  const window = result.window;
  return {
    serverNow: now,
    state: result.state,
    systemOn: settings.systemOn,
    canBook: result.canBook,
    active: result.active,
    serving: servingTok ? row(servingTok) : null,
    nextUp: waiting[0] ? row(waiting[0]) : null,
    summary: {
      waiting: waiting.length,
      held: held.length,
      seen: queue.filter((t) => t.status === "done").length,
      expectedFinishAt: session ? Math.max(now, session.opensAt) + remainingQueueMinutes(queue, settings) * MS.MIN : null,
      bookingStopsAt: window?.stopsAt ?? null,
      clinicClosesAt: session?.closesAt ?? null,
      clinicOpensAt: session?.opensAt ?? null,
    },
    queue: shown.map(row),
    settings: {
      bookingOpenLeadMin: settings.bookingOpenLeadMin,
      bookingStopLeadMin: settings.bookingStopLeadMin,
      minutesConsult: settings.minutesConsult,
      minutesFollowup: settings.minutesFollowup,
      minutesProcedure: settings.minutesProcedure,
    },
    schedule: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      day,
      rows: slots.filter((s) => s.day === day).sort((a, b) => a.slotIdx - b.slotIdx).map((s) => ({ opens: s.opens, closes: s.closes })),
    })),
    customerUrl: customerUrl(),
  };
}

async function activeSession(repo: Repository, now: number) {
  const { session } = await resolveNow(repo, now);
  if (!session) throw new StaffError("no_session", "There is no clinic session running right now.", 409);
  return session;
}

async function tokenInSession(repo: Repository, tokenId: string, now: number) {
  const session = await activeSession(repo, now);
  const t = await repo.getToken(tokenId);
  if (!t || t.sessionId !== session.id) throw new StaffError("not_found", "That token is not in today's queue.", 404);
  return t;
}

/** The repository checks "is this still the patient the screen saw?" inside its locked step. */
const staleQueue = () => new StaffError("stale", "The queue has just changed. Please look at the screen and try again.", 409);

export const servingGuardSchema = z.object({ servingId: z.string().nullable().optional() });

/** Done, call next. Before the clinic opens, the first call starts the session. */
export async function callNext(repo: Repository, now: number, expectedServingId?: string | null) {
  const session = await activeSession(repo, now);
  try {
    const t = await repo.callNext(session.id, now, expectedServingId);
    return { serving: t?.tokenNo ?? null };
  } catch (e) {
    throw e instanceof QueueMovedError ? staleQueue() : e;
  }
}

export async function holdServing(repo: Repository, now: number, expectedServingId?: string | null) {
  const session = await activeSession(repo, now);
  let t;
  try {
    t = await repo.holdServing(session.id, now, expectedServingId);
  } catch (e) {
    throw e instanceof QueueMovedError ? staleQueue() : e;
  }
  if (!t) throw new StaffError("nobody_serving", "No one is being served right now.", 409);
  return { held: t.tokenNo };
}

export async function putBack(repo: Repository, tokenId: string, now: number) {
  const t = await tokenInSession(repo, tokenId, now);
  if (t.status !== "held") throw new StaffError("not_held", "Only a token on hold can be put back.", 409);
  await repo.putBackAtFront(tokenId);
}

export async function removeToken(repo: Repository, tokenId: string, now: number) {
  const t = await tokenInSession(repo, tokenId, now);
  const ok = await repo.removeToken(t.id, now);
  if (!ok) throw new StaffError("cannot_remove", "That token has already finished.", 409);
}

/** Skip a token: the patient did not show up. They move to the consulted list as a "no show". */
export async function skipToken(repo: Repository, tokenId: string, now: number) {
  const t = await tokenInSession(repo, tokenId, now);
  const ok = await repo.removeToken(t.id, now, "no_show");
  if (!ok) throw new StaffError("cannot_skip", "That token has already finished.", 409);
}

export async function setVisitType(repo: Repository, tokenId: string, type: VisitType, now: number) {
  const t = await tokenInSession(repo, tokenId, now);
  if ((["done", "left", "no_show"] as TokenStatus[]).includes(t.status)) throw new StaffError("cannot_change", "That token has already finished.", 409);
  await repo.setVisitType(tokenId, type);
}

export const setSystem = (repo: Repository, on: boolean) => repo.updateSettings({ systemOn: on });

// ---------- Validation ----------

export const LEAD_OPTIONS = [0, 15, 30, 45, 60, 90, 120] as const;
const lead = z.number().refine((n) => (LEAD_OPTIONS as readonly number[]).includes(n), "Choose one of the listed times");

export const settingsSchema = z
  .object({ bookingOpenLeadMin: lead.optional(), bookingStopLeadMin: lead.optional() })
  .refine((v) => v.bookingOpenLeadMin !== undefined || v.bookingStopLeadMin !== undefined, "Nothing to change");

export const visitTypeSchema = z.enum(VISIT_TYPES as [VisitType, ...VisitType[]]);
export const tokenIdSchema = z.object({ tokenId: z.string().min(1) });

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 10:00");
export const scheduleSchema = z.object({
  days: z
    .array(
      z.object({
        day: z.number().int().min(0).max(6),
        rows: z.array(z.object({ opens: hhmm, closes: hhmm })).max(2, "At most two timings a day"),
      }),
    )
    .max(7),
});

/** Turn the validated per-day rows into slots. Rejects closing before opening and overlapping rows. */
export function slotsFromSchedule(input: z.infer<typeof scheduleSchema>): Slot[] {
  const seen = new Set<number>();
  const slots: Slot[] = [];
  for (const d of input.days) {
    if (seen.has(d.day)) throw new StaffError("invalid", "A day appears twice.");
    seen.add(d.day);
    const rows = [...d.rows].sort((a, b) => a.opens.localeCompare(b.opens));
    rows.forEach((r, i) => {
      if (r.closes <= r.opens) throw new StaffError("invalid", "Closing time must be after opening time.");
      if (i > 0 && r.opens < rows[i - 1].closes) throw new StaffError("invalid", "The two timings on a day cannot overlap.");
      slots.push({ day: d.day, slotIdx: i as 0 | 1, opens: r.opens, closes: r.closes });
    });
  }
  return slots;
}

// ---------- Consulted patients (history) ----------

export type ConsultedRow = {
  tokenId: string;
  /** "consulted" (seen by the doctor) or "no_show" (skipped because they did not show up). */
  outcome: "consulted" | "no_show";
  tokenNo: number;
  visitDate: string;
  name: string;
  phone: string;
  patientCode: string;
  age: number | null;
  gender: Gender | null;
  visitType: VisitType;
  /** Booked at. */
  issuedAt: number;
  calledAt: number | null;
  completedAt: number | null;
  /** Minutes with the doctor. */
  minutes: number | null;
};

export type ConsultedResult = { from: string; to: string; total: number; truncated: boolean; rows: ConsultedRow[] };

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-02");
export const consultedQuerySchema = z.object({
  range: z.enum(["today", "7d", "30d", "custom"]).default("today"),
  from: dateStr.optional(),
  to: dateStr.optional(),
});

const MAX_ROWS = 500;
const MAX_SPAN_DAYS = 366;

/** Resolve a range to IST dates. 7d and 30d include today. */
export function resolveRange(q: z.infer<typeof consultedQuerySchema>, now: number): { from: string; to: string } {
  const today = istParts(now).date;
  if (q.range === "today") return { from: today, to: today };
  if (q.range === "7d") return { from: addDays(today, -6), to: today };
  if (q.range === "30d") return { from: addDays(today, -29), to: today };
  if (!q.from || !q.to) throw new StaffError("invalid", "Choose both a start and an end date.", 422);
  if (q.from > q.to) throw new StaffError("invalid", "The start date must be before the end date.", 422);
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000;
  if (days > MAX_SPAN_DAYS) throw new StaffError("invalid", "Please choose a range of up to one year.", 422);
  return { from: q.from, to: q.to };
}

export async function buildConsulted(repo: Repository, q: z.infer<typeof consultedQuerySchema>, now: number): Promise<ConsultedResult> {
  const { from, to } = resolveRange(q, now);
  const all = (await repo.listConsulted(from, to)).sort((a, b) => (b.token.completedAt ?? 0) - (a.token.completedAt ?? 0));
  const shown = all.slice(0, MAX_ROWS);
  const people = new Map((await repo.getPatients([...new Set(shown.map((r) => r.token.patientId))])).map((p) => [p.id, p]));
  const rows = shown.map(({ token: t, visitDate }): ConsultedRow => {
      const p = people.get(t.patientId);
      return {
        tokenId: t.id,
        outcome: t.status === "no_show" ? "no_show" : "consulted",
        tokenNo: t.tokenNo,
        visitDate,
        name: p?.fullName ?? "",
        phone: p ? displayPhone(p.phoneE164) : "",
        patientCode: p?.patientCode ?? "",
        age: p?.age ?? null,
        gender: p?.gender ?? null,
        visitType: t.visitType,
        issuedAt: t.issuedAt,
        calledAt: t.calledAt,
        completedAt: t.completedAt,
        minutes: t.calledAt && t.completedAt ? Math.max(1, Math.round((t.completedAt - t.calledAt) / MS.MIN)) : null,
      };
  });
  return { from, to, total: all.length, truncated: all.length > MAX_ROWS, rows };
}
