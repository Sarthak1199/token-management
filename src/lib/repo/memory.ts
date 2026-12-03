import timings from "../../../config/timings.json";
import { addDays, istParts, istToEpoch } from "../time";
import { generatePatientCode } from "../domain/patient";
import { DEFAULT_SETTINGS, type ClinicSettings, type Slot, type TokenStatus, type VisitType } from "../domain/types";
import { QueueMovedError, type ConsultedRecord, type IssueGuard, type IssueResult, type Patient, type PatientInput, type Repository, type Token } from "./types";
import type { Session } from "../domain/types";

export function slotsFromConfig(): Slot[] {
  const perDay = new Map<number, number>();
  return (timings.slots as { day: number; opens: string; closes: string }[]).map((s) => {
    const idx = perDay.get(s.day) ?? 0;
    perDay.set(s.day, idx + 1);
    return { day: s.day, slotIdx: (idx === 0 ? 0 : 1) as 0 | 1, opens: s.opens, closes: s.closes };
  });
}

const SAMPLE_NAMES = [
  ["Aarav Mehta", 29, "Male"],
  ["Sneha Kapoor", 41, "Female"],
  ["Rohan Verma", 33, "Male"],
  ["Anita Joshi", 52, "Female"],
  ["Vikram Singh", 38, "Male"],
  ["Pooja Malhotra", 27, "Female"],
  ["Kabir Khanna", 19, "Male"],
  ["Meera Iyer", 46, "Female"],
  ["Nikhil Arora", 31, "Male"],
  ["Tanya Bose", 24, "Female"],
] as const;

const SAMPLE_TYPES: VisitType[] = ["Consult", "Follow-up", "Consult", "Procedure", "Consult", "Follow-up", "Consult", "Consult", "Follow-up", "Consult"];

/** Demo patient for the "welcome back" flow. */
export const DEMO_RETURNING_PHONE = "+919876543210";

export class MemoryRepository implements Repository {
  private settings: ClinicSettings = { ...DEFAULT_SETTINGS };
  private slots: Slot[] = slotsFromConfig();
  private patients = new Map<string, Patient>();
  private sessions = new Map<string, { session: Session; lastToken: number }>();
  private tokens = new Map<string, Token>();
  private seedSample: boolean;
  private historySeeded = false;

  constructor(opts: { sample?: boolean; slots?: Slot[]; settings?: Partial<ClinicSettings> } = {}) {
    this.seedSample = opts.sample ?? false;
    if (opts.slots) this.slots = opts.slots;
    if (opts.settings) this.settings = { ...this.settings, ...opts.settings };
    if (this.seedSample) {
      this.addPatient("Priya Sharma", DEMO_RETURNING_PHONE, 34, "Female", 0);
    }
  }

  /** Random ids: a token cookie from before a restart must never match someone else's token. */
  private id(prefix: string) {
    return `${prefix}_${crypto.randomUUID()}`;
  }

  private addPatient(fullName: string, phoneE164: string, age: number | null, gender: Patient["gender"], now: number): Patient {
    const p: Patient = {
      id: this.id("p"),
      patientCode: generatePatientCode((c) => [...this.patients.values()].some((x) => x.patientCode === c)),
      fullName,
      phoneE164,
      age,
      gender,
      consentAt: now,
      marketingConsent: false,
      visitsCount: 0,
      firstRegisteredAt: now,
      lastVisitAt: null,
    };
    this.patients.set(p.id, p);
    return p;
  }

  // Settings
  async getConfig(_opts?: { fresh?: boolean }) {
    return { settings: { ...this.settings }, slots: this.slots.map((s) => ({ ...s })) };
  }
  async ping() {}
  async updateSettings(patch: Partial<ClinicSettings>) {
    this.settings = { ...this.settings, ...patch };
    return { ...this.settings };
  }
  async setSlots(slots: Slot[]) {
    this.slots = slots.map((s) => ({ ...s }));
  }

  // Patients
  async findByPhone(phoneE164: string) {
    return [...this.patients.values()].find((p) => p.phoneE164 === phoneE164) ?? null;
  }
  async getById(id: string) {
    return this.patients.get(id) ?? null;
  }
  async getPatients(ids: string[]) {
    return ids.map((id) => this.patients.get(id)).filter((p): p is Patient => !!p).map((p) => ({ ...p }));
  }
  async upsertByPhone(phoneE164: string, input: PatientInput, now: number) {
    const existing = await this.findByPhone(phoneE164);
    if (existing) {
      existing.fullName = input.fullName;
      if (input.age !== undefined) existing.age = input.age;
      if (input.gender !== undefined) existing.gender = input.gender;
      if (input.marketingConsent !== undefined) existing.marketingConsent = input.marketingConsent;
      return { ...existing };
    }
    const p = this.addPatient(input.fullName, phoneE164, input.age ?? null, input.gender ?? null, now);
    p.marketingConsent = input.marketingConsent ?? false;
    return { ...p };
  }

  // Queue
  /** Demo only: a few weeks of finished consultations, so the history table has something to show. */
  private seedHistory(now: number) {
    if (this.historySeeded || !this.seedSample) return;
    this.historySeeded = true;
    const pool = SAMPLE_NAMES.map(([name, age, gender], i) => this.addPatient(name, `+91700001${String(100 + i).slice(1)}00`.slice(0, 13), age, gender, now));
    const today = istParts(now).date;
    for (let back = 1; back <= 35; back++) {
      const date = addDays(today, -back);
      if (istParts(istToEpoch(date, "12:00")).dow === 6) continue; // Sunday closed
      const session: Session = { id: `${date}#0`, visitDate: date, slotIdx: 0, opensAt: istToEpoch(date, "11:00"), closesAt: istToEpoch(date, "13:30") };
      const entry = { session, lastToken: 0 };
      this.sessions.set(session.id, entry);
      const count = 4 + ((back * 7) % 6);
      let clock = session.opensAt;
      for (let k = 0; k < count; k++) {
        const p = pool[(back + k) % pool.length];
        entry.lastToken += 1;
        const type = SAMPLE_TYPES[(back + k) % SAMPLE_TYPES.length];
        const t = this.newToken(session.id, entry.lastToken, p.id, session.opensAt - (count - k) * 4 * 60_000);
        const mins = type === "Procedure" ? 20 : type === "Follow-up" ? 6 : 10;
        t.visitType = type;
        t.status = "done";
        t.calledAt = clock;
        clock += mins * 60_000;
        t.completedAt = clock;
        p.visitsCount += 1;
        p.lastVisitAt = clock;
      }
    }
  }

  async ensureSession(session: Session, now: number) {
    this.seedHistory(now);
    if (this.sessions.has(session.id)) return false;
    this.sessions.set(session.id, { session, lastToken: 0 });
    if (!this.seedSample) return true;
    // A short demo queue, so a fresh session is not already nearly full.
    SAMPLE_NAMES.slice(0, 5).forEach(([name, age, gender], i) => {
      const phone = `+9170000000${String(10 + i).padStart(2, "0")}`;
      const p = this.addPatient(name, phone, age, gender, now);
      const entry = this.sessions.get(session.id)!;
      entry.lastToken += 1;
      const t = this.newToken(session.id, entry.lastToken, p.id, now - (5 - i) * 60_000);
      t.visitType = SAMPLE_TYPES[i];
    });
    if (now >= session.opensAt) await this.callNext(session.id, now);
    return true;
  }

  private newToken(sessionId: string, tokenNo: number, patientId: string, now: number): Token {
    const t: Token = {
      id: this.id("t"),
      sessionId,
      tokenNo,
      patientId,
      visitType: "Consult",
      status: "waiting",
      position: tokenNo,
      issuedAt: now,
      calledAt: null,
      completedAt: null,
      source: "qr",
    };
    this.tokens.set(t.id, t);
    return t;
  }

  async listTokensForDate(date: string) {
    const ids = new Set([...this.sessions.values()].filter((e) => e.session.visitDate === date).map((e) => e.session.id));
    return [...this.tokens.values()].filter((t) => ids.has(t.sessionId)).map((t) => ({ ...t }));
  }

  async listTokens(sessionId: string) {
    return [...this.tokens.values()].filter((t) => t.sessionId === sessionId).map((t) => ({ ...t }));
  }
  async getToken(id: string) {
    const t = this.tokens.get(id);
    return t ? { ...t } : null;
  }

  async issueToken(session: Session, patientId: string, now: number, guard: IssueGuard): Promise<IssueResult> {
    // Runs synchronously from here to the return, so two callers can never interleave.
    const sessionId = session.id;
    if (!this.sessions.has(sessionId)) this.sessions.set(sessionId, { session, lastToken: 0 });
    const entry = this.sessions.get(sessionId)!;
    const reason = guard();
    if (reason) return { ok: false, reason };
    const all = [...this.tokens.values()].filter((t) => t.sessionId === sessionId);
    const active = all.find((t) => t.patientId === patientId && ["waiting", "serving", "held"].includes(t.status));
    if (active) return { ok: true, token: { ...active }, existing: true };
    entry.lastToken += 1;
    const t = this.newToken(sessionId, entry.lastToken, patientId, now);
    const p = this.patients.get(patientId);
    if (p) {
      p.visitsCount += 1;
      p.lastVisitAt = now;
    }
    return { ok: true, token: { ...t }, existing: false };
  }

  async setStatus(tokenId: string, status: TokenStatus, now: number) {
    const t = this.tokens.get(tokenId);
    if (!t) return null;
    t.status = status;
    if (status === "serving") t.calledAt = now;
    if (status === "done" || status === "left") t.completedAt = now;
    return { ...t };
  }
  async setVisitType(tokenId: string, type: VisitType) {
    const t = this.tokens.get(tokenId);
    if (!t) return null;
    t.visitType = type;
    return { ...t };
  }

  async callNext(sessionId: string, now: number, expectedServingId?: string | null) {
    const list = [...this.tokens.values()].filter((t) => t.sessionId === sessionId);
    const serving = list.find((t) => t.status === "serving");
    if (expectedServingId !== undefined && (serving?.id ?? null) !== expectedServingId) throw new QueueMovedError();
    if (serving) {
      serving.status = "done";
      serving.completedAt = now;
    }
    const next = list.filter((t) => t.status === "waiting").sort((a, b) => a.position - b.position)[0];
    if (!next) return null;
    next.status = "serving";
    next.calledAt = now;
    return { ...next };
  }

  async listConsulted(fromDate: string, toDate: string): Promise<ConsultedRecord[]> {
    const out: ConsultedRecord[] = [];
    for (const t of this.tokens.values()) {
      if (t.status !== "done" && t.status !== "no_show") continue;
      const s = this.sessions.get(t.sessionId)?.session;
      if (!s || s.visitDate < fromDate || s.visitDate > toDate) continue;
      out.push({ token: { ...t }, visitDate: s.visitDate, slotIdx: s.slotIdx });
    }
    return out;
  }

  private startNext(sessionId: string, now: number) {
    const next = [...this.tokens.values()]
      .filter((t) => t.sessionId === sessionId && t.status === "waiting")
      .sort((a, b) => a.position - b.position)[0];
    if (!next) return null;
    next.status = "serving";
    next.calledAt = now;
    return next;
  }

  async holdServing(sessionId: string, now: number, expectedServingId?: string | null) {
    const serving = [...this.tokens.values()].find((t) => t.sessionId === sessionId && t.status === "serving");
    if (expectedServingId !== undefined && (serving?.id ?? null) !== expectedServingId) throw new QueueMovedError();
    if (!serving) return null;
    serving.status = "held";
    this.startNext(sessionId, now);
    return { ...serving };
  }

  async putBackAtFront(tokenId: string) {
    const t = this.tokens.get(tokenId);
    if (!t || t.status !== "held") return null;
    const first = [...this.tokens.values()]
      .filter((x) => x.sessionId === t.sessionId && x.status === "waiting")
      .sort((a, b) => a.position - b.position)[0];
    t.position = first ? first.position - 1 : t.position;
    t.status = "waiting";
    return { ...t };
  }

  async removeToken(tokenId: string, now: number, as: "left" | "no_show" = "left") {
    const t = this.tokens.get(tokenId);
    if (!t || t.status === "done" || t.status === "left" || t.status === "no_show") return null;
    const wasServing = t.status === "serving";
    t.status = as;
    t.completedAt = now;
    if (wasServing) this.startNext(t.sessionId, now);
    return { ...t };
  }
}
