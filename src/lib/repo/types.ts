import type { ClinicSettings, Gender, QueueToken, Session, Slot, TokenStatus, VisitType } from "../domain/types";

export type Patient = {
  id: string;
  patientCode: string;
  fullName: string;
  phoneE164: string;
  age: number | null;
  gender: Gender | null;
  consentAt: number;
  marketingConsent: boolean;
  visitsCount: number;
  firstRegisteredAt: number;
  lastVisitAt: number | null;
};

export type Token = QueueToken & {
  sessionId: string;
  patientId: string;
  issuedAt: number;
  calledAt: number | null;
  completedAt: number | null;
  source: string;
};

export type ConsultedRecord = { token: Token; visitDate: string; slotIdx: 0 | 1 };

/**
 * Thrown by callNext / holdServing when the caller said which patient it saw being served and the
 * queue has moved on since (a second device, a double tap). The check happens inside the same
 * locked step as the change, so two presses at the same instant cannot both go through.
 */
export class QueueMovedError extends Error {
  constructor() {
    super("The queue moved on");
  }
}

export type PatientInput = {
  fullName: string;
  age?: number | null;
  gender?: Gender | null;
  marketingConsent?: boolean;
};

export interface SettingsRepository {
  /**
   * Settings and the weekly schedule in one read. The database version may answer from a copy a few
   * seconds old (they change rarely, and pages read them constantly); pass `fresh` where a stale
   * answer would matter, such as when issuing a token.
   */
  getConfig(opts?: { fresh?: boolean }): Promise<{ settings: ClinicSettings; slots: Slot[] }>;
  updateSettings(patch: Partial<ClinicSettings>): Promise<ClinicSettings>;
  /** Replace the whole weekly schedule. */
  setSlots(slots: Slot[]): Promise<void>;
}

export interface PatientRepository {
  findByPhone(phoneE164: string): Promise<Patient | null>;
  /** Create, or update name/age/gender of an existing patient. consent_at is set on create. */
  upsertByPhone(phoneE164: string, input: PatientInput, now: number): Promise<Patient>;
  getById(id: string): Promise<Patient | null>;
  /** Several patients in one read (the screens list many at once). */
  getPatients(ids: string[]): Promise<Patient[]>;
}

/** Returns a reason to refuse (a booking state), or null to allow. */
export type IssueGuard = () => string | null;

export type IssueResult =
  | { ok: true; token: Token; existing: boolean }
  | { ok: false; reason: string };

export interface QueueRepository {
  /**
   * Called before reading a running session's queue. Returns true if it changed stored data (the
   * in-memory demo seeds sample patients here). The database creates session rows when the first
   * token is issued, so it does nothing and returns false.
   */
  ensureSession(session: Session, now: number): Promise<boolean>;
  listTokens(sessionId: string): Promise<Token[]>;
  /** Every token (any status) of every session held on an IST date, in one read. */
  listTokensForDate(date: string): Promise<Token[]>;
  getToken(id: string): Promise<Token | null>;
  /**
   * Atomic. Run `guard` first; if it returns a reason, reject. Otherwise create the session row if
   * needed and issue the next number. If the patient already holds an active token in the session
   * (two requests racing), that token is returned instead of a second one.
   */
  issueToken(session: Session, patientId: string, now: number, guard: IssueGuard): Promise<IssueResult>;
  setStatus(tokenId: string, status: TokenStatus, now: number): Promise<Token | null>;
  setVisitType(tokenId: string, type: VisitType): Promise<Token | null>;
  /** Done, call next: finish the serving token and start the first waiting one. */
  callNext(sessionId: string, now: number, expectedServingId?: string | null): Promise<Token | null>;
  /** Finished consultations and no-shows (status "done" or "no_show") of sessions held between two IST dates, inclusive. */
  listConsulted(fromDate: string, toDate: string): Promise<ConsultedRecord[]>;
  /** Hold the serving token and start the next waiting one. */
  holdServing(sessionId: string, now: number, expectedServingId?: string | null): Promise<Token | null>;
  /** Put a held token back at the front of the waiting line. */
  putBackAtFront(tokenId: string): Promise<Token | null>;
  /**
   * Staff takes a token out of the queue. "left" = removed (not in any list); "no_show" = skipped
   * because the patient did not show up (listed with the consulted patients). If it was being
   * served, the next one starts. Returns null if the token had already finished.
   */
  removeToken(tokenId: string, now: number, as?: "left" | "no_show"): Promise<Token | null>;
}

export type Repository = SettingsRepository & PatientRepository & QueueRepository & {
  /** Cheap check that the data store answers (used by /api/health). */
  ping(): Promise<void>;
};
