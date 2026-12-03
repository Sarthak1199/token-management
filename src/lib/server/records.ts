import { z } from "zod";
import { displayPhone } from "../domain/patient";
import type { Gender, TokenStatus, VisitType } from "../domain/types";
import type { Repository } from "../repo/types";
import { addDays, istParts } from "../time";
import { StaffError } from "./staff";

/**
 * Read-only records for the Database tab: every visit (token) with the patient's details, and every
 * registered patient. Nothing here changes data.
 */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-02");

export const recordsQuerySchema = z.object({
  view: z.enum(["visits", "patients"]).default("visits"),
  range: z.enum(["today", "7d", "30d", "custom"]).default("today"),
  from: dateStr.optional(),
  to: dateStr.optional(),
});
export type RecordsQuery = z.infer<typeof recordsQuerySchema>;

const MAX_ROWS = 5000;
const MAX_SPAN_DAYS = 366;

/** Resolve a range to IST dates. 7d and 30d include today. */
export function resolveRange(q: Pick<RecordsQuery, "range" | "from" | "to">, now: number): { from: string; to: string } {
  const today = istParts(now).date;
  if (q.range === "today") return { from: today, to: today };
  if (q.range === "7d") return { from: addDays(today, -6), to: today };
  if (q.range === "30d") return { from: addDays(today, -29), to: today };
  if (!q.from || !q.to) throw new StaffError("invalid", "Choose both a start and an end date.", 422);
  if (q.from > q.to) throw new StaffError("invalid", "The start date must be before the end date.", 422);
  if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > MAX_SPAN_DAYS) throw new StaffError("invalid", "Please choose a range of up to one year.", 422);
  return { from: q.from, to: q.to };
}

/** One visit with the patient's details, ready to show or export. */
export type VisitRow = {
  tokenId: string;
  visitDate: string;
  /** 0 = first timing of the day, 1 = second. */
  slot: number;
  tokenNo: number;
  name: string;
  phone: string;
  patientCode: string;
  age: number | null;
  gender: Gender | null;
  marketingConsent: boolean;
  visitType: VisitType;
  status: TokenStatus;
  issuedAt: number;
  calledAt: number | null;
  completedAt: number | null;
  /** First visit on the day the patient registered, or a later one. */
  returning: boolean;
};

export type PatientRow = {
  patientId: string;
  patientCode: string;
  name: string;
  phone: string;
  age: number | null;
  gender: Gender | null;
  registeredAt: number;
  marketingConsent: boolean;
  visits: number;
  lastVisitDate: string | null;
};

export type RecordsResult<T> = { view: "visits" | "patients"; from: string; to: string; total: number; truncated: boolean; rows: T[] };

export async function buildVisits(repo: Repository, q: RecordsQuery, now: number): Promise<RecordsResult<VisitRow>> {
  const { from, to } = resolveRange(q, now);
  const all = await repo.listVisits(from, to);
  const shown = all.slice(0, MAX_ROWS);
  const people = new Map((await repo.getPatients([...new Set(shown.map((v) => v.token.patientId))])).map((p) => [p.id, p]));
  const rows = shown.map(({ token: t, visitDate, slotIdx }): VisitRow => {
    const p = people.get(t.patientId);
    return {
      tokenId: t.id,
      visitDate,
      slot: slotIdx,
      tokenNo: t.tokenNo,
      name: p?.fullName ?? "",
      phone: p ? displayPhone(p.phoneE164) : "",
      patientCode: p?.patientCode ?? "",
      age: p?.age ?? null,
      gender: p?.gender ?? null,
      marketingConsent: p?.marketingConsent ?? false,
      visitType: t.visitType,
      status: t.status,
      issuedAt: t.issuedAt,
      calledAt: t.calledAt,
      completedAt: t.completedAt,
      returning: p ? istParts(p.consentAt).date < visitDate : false,
    };
  });
  return { view: "visits", from, to, total: all.length, truncated: all.length > MAX_ROWS, rows };
}

export async function buildPatients(repo: Repository, q: RecordsQuery, now: number): Promise<RecordsResult<PatientRow>> {
  const { from, to } = resolveRange(q, now);
  const all = await repo.listPatients(from, to);
  const rows = all.slice(0, MAX_ROWS).map(
    (p): PatientRow => ({
      patientId: p.id,
      patientCode: p.patientCode,
      name: p.fullName,
      phone: displayPhone(p.phoneE164),
      age: p.age,
      gender: p.gender,
      registeredAt: p.consentAt,
      marketingConsent: p.marketingConsent,
      visits: p.visits,
      lastVisitDate: p.lastVisitDate,
    }),
  );
  return { view: "patients", from, to, total: all.length, truncated: all.length > MAX_ROWS, rows };
}

