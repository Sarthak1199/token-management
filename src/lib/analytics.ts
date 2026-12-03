import type { PatientRow, VisitRow } from "./server/records";
import { istParts, MS } from "./time";

/** Whole minutes from `a` to `b`, or null if either is missing or they are the wrong way round. */
export const minutesBetween = (a: number | null, b: number | null) => (a !== null && b !== null && b >= a ? Math.round((b - a) / MS.MIN) : null);

const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);
const count = <T extends string>(xs: T[]) => xs.reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});

export type VisitSummary = {
  total: number;
  consulted: number;
  skipped: number;
  /** Still in the queue or being seen. */
  inQueue: number;
  /** Different people. */
  patients: number;
  newPatients: number;
  returningPatients: number;
  /** Average minutes from booking to being called in (visits that were called). */
  avgWaitMin: number | null;
  /** Average minutes in the consultation room (consulted visits). */
  avgConsultMin: number | null;
  byVisitType: Record<string, number>;
  byGender: Record<string, number>;
  /** Visits per day, oldest first. */
  perDay: { date: string; count: number }[];
  /** The hour of the day (IST) when most tokens were booked. */
  busiestHour: { hour: number; count: number } | null;
};

export function summarizeVisits(rows: VisitRow[]): VisitSummary {
  const people = new Map<string, boolean>(); // patient -> was new on any visit
  for (const r of rows) people.set(r.patientCode || r.phone, (people.get(r.patientCode || r.phone) ?? false) || !r.returning);
  const days = count(rows.map((r) => r.visitDate));
  const hours = count(rows.map((r) => String(istParts(r.issuedAt).minutes / 60 | 0)));
  const busiest = Object.entries(hours).sort((a, b) => b[1] - a[1])[0];
  return {
    total: rows.length,
    consulted: rows.filter((r) => r.status === "done").length,
    skipped: rows.filter((r) => r.status === "skipped").length,
    inQueue: rows.filter((r) => r.status === "waiting" || r.status === "serving").length,
    patients: people.size,
    newPatients: [...people.values()].filter(Boolean).length,
    returningPatients: [...people.values()].filter((v) => !v).length,
    avgWaitMin: mean(rows.map((r) => minutesBetween(r.issuedAt, r.calledAt)).filter((m): m is number => m !== null)),
    avgConsultMin: mean(rows.filter((r) => r.status === "done").map((r) => minutesBetween(r.calledAt, r.completedAt)).filter((m): m is number => m !== null)),
    byVisitType: count(rows.map((r) => r.visitType)),
    byGender: count(rows.map((r) => r.gender ?? "Not given")),
    perDay: Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).map(([date, n]) => ({ date, count: n })),
    busiestHour: busiest ? { hour: Number(busiest[0]), count: busiest[1] } : null,
  };
}

export type PatientSummary = {
  total: number;
  withMarketingConsent: number;
  /** Came for two or more visits. */
  returning: number;
  /** Registered but never took a token. */
  neverVisited: number;
  avgAge: number | null;
  byGender: Record<string, number>;
};

export function summarizePatients(rows: PatientRow[]): PatientSummary {
  return {
    total: rows.length,
    withMarketingConsent: rows.filter((r) => r.marketingConsent).length,
    returning: rows.filter((r) => r.visits >= 2).length,
    neverVisited: rows.filter((r) => r.visits === 0).length,
    avgAge: mean(rows.map((r) => r.age).filter((a): a is number => a !== null)),
    byGender: count(rows.map((r) => r.gender ?? "Not given")),
  };
}
