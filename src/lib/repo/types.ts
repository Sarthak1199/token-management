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

export type PatientInput = {
  fullName: string;
  age?: number | null;
  gender?: Gender | null;
  marketingConsent?: boolean;
};

export interface SettingsRepository {
  getSettings(): Promise<ClinicSettings>;
  updateSettings(patch: Partial<ClinicSettings>): Promise<ClinicSettings>;
  getSlots(): Promise<Slot[]>;
  /** Replace the whole weekly schedule. */
  setSlots(slots: Slot[]): Promise<void>;
}

export interface PatientRepository {
  findByPhone(phoneE164: string): Promise<Patient | null>;
  /** Create, or update name/age/gender of an existing patient. consent_at is set on create. */
  upsertByPhone(phoneE164: string, input: PatientInput, now: number): Promise<Patient>;
  getById(id: string): Promise<Patient | null>;
}

export type IssueGuard = (tokens: Token[]) => string | null;

export type IssueResult =
  | { ok: true; token: Token; existing: boolean }
  | { ok: false; reason: string };

export interface QueueRepository {
  /** Make sure a session row exists. */
  ensureSession(session: Session, now: number): Promise<void>;
  listTokens(sessionId: string): Promise<Token[]>;
  getToken(id: string): Promise<Token | null>;
  /**
   * Atomic. If the patient already holds an active token in the session, return it.
   * Otherwise run `guard` against the current queue; if it returns a reason, reject;
   * else issue the next number.
   */
  issueToken(sessionId: string, patientId: string, now: number, guard: IssueGuard): Promise<IssueResult>;
  setStatus(tokenId: string, status: TokenStatus, now: number): Promise<Token | null>;
  setVisitType(tokenId: string, type: VisitType): Promise<Token | null>;
  /** Done, call next: finish the serving token and start the first waiting one. */
  callNext(sessionId: string, now: number): Promise<Token | null>;
  /** Finished consultations (status "done") of sessions held between two IST dates, inclusive. */
  listConsulted(fromDate: string, toDate: string): Promise<ConsultedRecord[]>;
  /** Hold the serving token and start the next waiting one. */
  holdServing(sessionId: string, now: number): Promise<Token | null>;
  /** Put a held token back at the front of the waiting line. */
  putBackAtFront(tokenId: string): Promise<Token | null>;
  /** Staff removes a token (status "left"). If it was being served, the next one starts. */
  removeToken(tokenId: string, now: number): Promise<Token | null>;
}

export type Repository = SettingsRepository & PatientRepository & QueueRepository;
