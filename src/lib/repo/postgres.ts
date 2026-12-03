import { Pool } from "pg";
import { generatePatientCode } from "../domain/patient";
import type { ClinicSettings, Session, Slot, TokenStatus, VisitType } from "../domain/types";
import { QueueMovedError, type ConsultedRecord, IssueGuard, IssueResult, Patient, PatientInput, Repository, Token } from "./types";

/** The little database interface the repository needs. pg (production) and PGlite (tests) both fit. */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** Run several statements as one all-or-nothing transaction. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

/**
 * Supabase's connection strings end in "?sslmode=require&supa=...". Left in, `sslmode=require` makes
 * the driver check the certificate chain, which fails for Supabase's pooler ("self-signed certificate
 * in certificate chain"). We set SSL ourselves, so drop those parameters.
 */
export function cleanConnectionString(url: string): string {
  try {
    const u = new URL(url);
    for (const k of ["sslmode", "supa", "sslcert", "sslkey", "sslrootcert", "pgbouncer"]) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return url;
  }
}

/** Connection pool for Supabase. Serverless servers each open their own, so it stays modest. */
export function createPgPoolDb(connectionString: string): Db {
  const pool = new Pool({
    connectionString: cleanConnectionString(connectionString),
    max: Number(process.env.DATABASE_POOL_MAX ?? 8),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 8_000,
    // Supabase requires SSL. Its pooler certificate is not in Node's default store.
    ssl: process.env.DATABASE_SSL === "off" ? false : { rejectUnauthorized: false },
  });
  return {
    async query(text, params) {
      return (await pool.query(text, params as unknown[])).rows;
    },
    async tx(fn) {
      const client = await pool.connect();
      const run: Db = {
        query: async (text, params) => (await client.query(text, params as unknown[])).rows,
        tx: (inner) => inner(run), // already inside a transaction
      };
      try {
        await client.query("begin");
        const out = await fn(run);
        await client.query("commit");
        return out;
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

// ---------- Row shapes and mapping ----------

const ms = (col: string) => `(extract(epoch from ${col}) * 1000)::float8`;
/** Token columns, named the way the app's Token type names them. `p` is a table alias prefix like "t.". */
const tokenCols = (p = "") =>
  `${p}id, ${p}session_id as "sessionId", ${p}token_no as "tokenNo", ${p}patient_id as "patientId", ${p}visit_type as "visitType", ${p}status, ${p}position::float8 as position, ${ms(`${p}issued_at`)} as "issuedAt", ${ms(`${p}called_at`)} as "calledAt", ${ms(`${p}completed_at`)} as "completedAt", ${p}source`;
const TOKEN_COLS = tokenCols();
const TOKEN_COLS_T = tokenCols("t.");
const PATIENT_COLS = `id, patient_code as "patientCode", full_name as "fullName", phone_e164 as "phoneE164", age, gender, ${ms("consent_at")} as "consentAt", marketing_consent as "marketingConsent", visits_count as "visitsCount", ${ms("first_registered_at")} as "firstRegisteredAt", ${ms("last_visit_at")} as "lastVisitAt"`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A made-up id from a request must give "not found", not a database error. */
const isUuid = (id: string) => UUID.test(id);

const PENDING = "('waiting', 'serving', 'held')";

type TokenRow = Token;
type PatientRow = Patient;

type SettingsRow = {
  system_on: boolean;
  booking_open_lead_min: number;
  booking_stop_lead_min: number;
  minutes_consult: number;
  minutes_followup: number;
  minutes_procedure: number;
  near_ahead: number;
  almost_ahead: number;
  require_otp: boolean;
};

const toSettings = (r: SettingsRow): ClinicSettings => ({
  systemOn: r.system_on,
  bookingOpenLeadMin: r.booking_open_lead_min,
  bookingStopLeadMin: r.booking_stop_lead_min,
  minutesConsult: r.minutes_consult,
  minutesFollowup: r.minutes_followup,
  minutesProcedure: r.minutes_procedure,
  nearAhead: r.near_ahead,
  almostAhead: r.almost_ahead,
  requireOtp: r.require_otp,
});

/** App field name -> column, for the settings the app may change. */
const SETTING_COLUMNS: Record<keyof ClinicSettings, string> = {
  systemOn: "system_on",
  bookingOpenLeadMin: "booking_open_lead_min",
  bookingStopLeadMin: "booking_stop_lead_min",
  minutesConsult: "minutes_consult",
  minutesFollowup: "minutes_followup",
  minutesProcedure: "minutes_procedure",
  nearAhead: "near_ahead",
  almostAhead: "almost_ahead",
  requireOtp: "require_otp",
};

const isUnique = (e: unknown, constraint?: string) =>
  typeof e === "object" && e !== null && (e as { code?: string }).code === "23505" && (!constraint || String((e as { constraint?: string }).constraint ?? "").includes(constraint));

type Config = { settings: ClinicSettings; slots: Slot[] };

export class PostgresRepository implements Repository {
  /**
   * Every round trip to the database costs time, and pages refresh every few seconds. So two things
   * that rarely change are remembered briefly: the clinic settings and hours (changes made through
   * this server show at once; on other servers within `configCacheMs`), and patient details.
   */
  private config: { at: number; value: Config } | null = null;
  private people = new Map<string, { at: number; value: Patient }>();
  private readonly configCacheMs: number;
  private readonly patientCacheMs: number;

  constructor(
    private db: Db,
    opts: { configCacheMs?: number; patientCacheMs?: number } = {},
  ) {
    this.configCacheMs = opts.configCacheMs ?? Number(process.env.CONFIG_CACHE_MS ?? 3000);
    this.patientCacheMs = opts.patientCacheMs ?? Number(process.env.PATIENT_CACHE_MS ?? 20_000);
  }

  private remember(p: Patient) {
    if (this.people.size > 500) this.people.clear();
    this.people.set(p.id, { at: Date.now(), value: p });
  }

  async ping() {
    await this.db.query("select 1");
  }

  // ---------- Settings ----------

  async getConfig(opts: { fresh?: boolean } = {}): Promise<Config> {
    if (!opts.fresh && this.config && Date.now() - this.config.at < this.configCacheMs) return this.config.value;
    const value = await this.readConfig();
    this.config = { at: Date.now(), value };
    return value;
  }

  private async readConfig(): Promise<Config> {
    const [row] = await this.db.query<{ settings: SettingsRow | null; slots: Slot[] }>(`
      select
        (select row_to_json(s) from clinic_settings s where id = 1) as settings,
        coalesce((select json_agg(json_build_object('day', day_of_week, 'slotIdx', slot_idx, 'opens', to_char(opens, 'HH24:MI'), 'closes', to_char(closes, 'HH24:MI')) order by day_of_week, slot_idx) from schedule_slots), '[]'::json) as slots`);
    if (!row.settings) throw new Error("clinic_settings is empty. Run `npm run migrate` to create it.");
    return { settings: toSettings(row.settings), slots: row.slots };
  }

  async updateSettings(patch: Partial<ClinicSettings>) {
    const entries = Object.entries(patch).filter(([k, v]) => k in SETTING_COLUMNS && v !== undefined);
    if (entries.length) {
      const sets = entries.map(([k], i) => `${SETTING_COLUMNS[k as keyof ClinicSettings]} = $${i + 1}`).join(", ");
      await this.db.query(`update clinic_settings set ${sets}, updated_at = now() where id = 1`, entries.map(([, v]) => v));
    }
    this.config = null;
    return (await this.getConfig({ fresh: true })).settings;
  }

  async setSlots(slots: Slot[]) {
    this.config = null;
    await this.db.tx(async (q) => {
      await q.query("delete from schedule_slots");
      if (!slots.length) return;
      await q.query(
        `insert into schedule_slots (day_of_week, slot_idx, opens, closes)
         select * from unnest($1::smallint[], $2::smallint[], $3::time[], $4::time[])`,
        [slots.map((s) => s.day), slots.map((s) => s.slotIdx), slots.map((s) => s.opens), slots.map((s) => s.closes)],
      );
    });
  }

  // ---------- Patients ----------

  async findByPhone(phoneE164: string) {
    return (await this.db.query<PatientRow>(`select ${PATIENT_COLS} from patients where phone_e164 = $1`, [phoneE164]))[0] ?? null;
  }

  async getById(id: string) {
    const hit = this.people.get(id);
    if (hit && Date.now() - hit.at < this.patientCacheMs) return hit.value;
    const p = (await this.db.query<PatientRow>(`select ${PATIENT_COLS} from patients where id = $1`, [id]))[0] ?? null;
    if (p) this.remember(p);
    return p;
  }

  async getPatients(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.db.query<PatientRow>(`select ${PATIENT_COLS} from patients where id = any($1::uuid[])`, [ids]);
    rows.forEach((p) => this.remember(p));
    return rows;
  }

  async upsertByPhone(phoneE164: string, input: PatientInput, now: number): Promise<Patient> {
    // The patient code is random; on the rare clash with another patient's code, try a new one.
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const [row] = await this.db.query<PatientRow>(
          `insert into patients (patient_code, full_name, phone_e164, age, gender, marketing_consent, consent_at, first_registered_at)
           values ($1, $2, $3, $4, $5, coalesce($6::boolean, false), to_timestamp($7::float8 / 1000.0), to_timestamp($7::float8 / 1000.0))
           on conflict (phone_e164) do update set
             full_name = excluded.full_name,
             age = case when $8::boolean then excluded.age else patients.age end,
             gender = case when $9::boolean then excluded.gender else patients.gender end,
             marketing_consent = coalesce($6::boolean, patients.marketing_consent)
           returning ${PATIENT_COLS}`,
          [
            generatePatientCode(() => false),
            input.fullName,
            phoneE164,
            input.age ?? null,
            input.gender ?? null,
            input.marketingConsent ?? null,
            now,
            input.age !== undefined,
            input.gender !== undefined,
          ],
        );
        this.remember(row);
        return row;
      } catch (e) {
        if (!isUnique(e, "patient_code")) throw e;
      }
    }
    throw new Error("Could not generate a unique patient code");
  }

  // ---------- Queue ----------

  async ensureSession() {
    return false; // session rows are created by issueToken
  }

  async listTokens(sessionId: string) {
    return this.db.query<TokenRow>(`select ${TOKEN_COLS} from tokens where session_id = $1`, [sessionId]);
  }

  async listTokensForDate(date: string) {
    return this.db.query<TokenRow>(`select ${TOKEN_COLS_T} from tokens t join sessions s on s.id = t.session_id where s.visit_date = $1::date`, [date]);
  }

  async getToken(id: string) {
    if (!isUuid(id)) return null;
    return (await this.db.query<TokenRow>(`select ${TOKEN_COLS} from tokens where id = $1`, [id]))[0] ?? null;
  }

  /**
   * Issue the next token with ONE database statement (one round trip, atomic):
   *  - the session row is created or its counter bumped (this also locks it, so two patients tapping at
   *    the same instant queue up here and get consecutive numbers),
   *  - the token is inserted with that number,
   *  - the patient's visit count and the audit entry are written.
   * If the patient already holds an active token, the unique index refuses the insert, the whole
   * statement is undone (the counter is not wasted), and the existing token is returned.
   */
  async issueToken(session: Session, patientId: string, now: number, guard: IssueGuard): Promise<IssueResult> {
    const reason = guard();
    if (reason) return { ok: false, reason };
    // The very first patients of a session can race to create its row; the loser is simply retried
    // (by then the row exists). A deadlock, which the database resolves by cancelling one side, is too.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.issueOnce(session, patientId, now);
      } catch (e) {
        if (attempt < 3 && (isUnique(e, "sessions_visit_date_slot_idx_key") || (e as { code?: string }).code === "40P01")) continue;
        if (!isUnique(e, "one_active_token_per_patient")) throw e;
        const [existing] = await this.db.query<TokenRow>(`select ${TOKEN_COLS} from tokens where session_id = $1 and patient_id = $2 and status in ${PENDING}`, [session.id, patientId]);
        if (!existing) throw e;
        return { ok: true, token: existing, existing: true };
      }
    }
  }

  private async issueOnce(session: Session, patientId: string, now: number): Promise<IssueResult> {
    const [token] = await this.db.query<TokenRow>(
      `with s as (
         insert into sessions (id, visit_date, slot_idx, opens_at, closes_at, last_token)
         values ($1, $2::date, $3, to_timestamp($4::float8 / 1000.0), to_timestamp($5::float8 / 1000.0), 1)
         on conflict (id) do update set last_token = sessions.last_token + 1, opens_at = excluded.opens_at, closes_at = excluded.closes_at
         returning last_token
       ), t as (
         insert into tokens (session_id, token_no, patient_id, position, issued_at)
         select $1, s.last_token, $6::uuid, s.last_token, to_timestamp($7::float8 / 1000.0) from s
         returning ${TOKEN_COLS}
       ), p as (
         update patients set visits_count = visits_count + 1, last_visit_at = to_timestamp($7::float8 / 1000.0)
         where id = $6::uuid and exists (select 1 from t) returning 1
       ), e as (
         insert into token_events (token_id, actor, action) select id, 'patient', 'booked' from t returning 1
       )
       select * from t`,
      [session.id, session.visitDate, session.slotIdx, session.opensAt, session.closesAt, patientId, now],
    );
    this.people.delete(patientId); // visit count changed
    return { ok: true, token, existing: false };
  }

  async setStatus(tokenId: string, status: TokenStatus, now: number) {
    if (!isUuid(tokenId)) return null;
    return this.db.tx(async (q) => {
      const [t] = await q.query<TokenRow>(
        `update tokens set status = $2,
           called_at = case when $2 = 'serving' then to_timestamp($3::float8 / 1000.0) else called_at end,
           completed_at = case when $2 in ('done', 'left') then to_timestamp($3::float8 / 1000.0) else completed_at end
         where id = $1 returning ${TOKEN_COLS}`,
        [tokenId, status, now],
      );
      if (t) await logEvent(q, tokenId, "patient", status === "left" ? "left_queue" : `status_${status}`);
      return t ?? null;
    });
  }

  async setVisitType(tokenId: string, type: VisitType) {
    if (!isUuid(tokenId)) return null;
    return this.db.tx(async (q) => {
      const [t] = await q.query<TokenRow>(`update tokens set visit_type = $2 where id = $1 returning ${TOKEN_COLS}`, [tokenId, type]);
      if (t) await logEvent(q, tokenId, "staff", "visit_type", { type });
      return t ?? null;
    });
  }

  /** Lock the session so staff actions on one queue happen one at a time. */
  private lock(q: Db, sessionId: string) {
    return q.query("select 1 from sessions where id = $1 for update", [sessionId]);
  }

  /** With the session locked: is the patient the screen saw being served still the one being served? */
  private async checkServing(q: Db, sessionId: string, expected: string | null | undefined) {
    if (expected === undefined) return;
    const [row] = await q.query<{ id: string }>("select id from tokens where session_id = $1 and status = 'serving'", [sessionId]);
    if ((row?.id ?? null) !== expected) throw new QueueMovedError();
  }

  /** Start the first waiting patient. Inside a transaction that holds the session lock. */
  private async startNext(q: Db, sessionId: string, now: number): Promise<TokenRow | null> {
    const [t] = await q.query<TokenRow>(
      `update tokens set status = 'serving', called_at = to_timestamp($2::float8 / 1000.0)
       where id = (select id from tokens where session_id = $1 and status = 'waiting' order by position limit 1)
       returning ${TOKEN_COLS}`,
      [sessionId, now],
    );
    if (t) await logEvent(q, t.id, "staff", "called");
    return t ?? null;
  }

  async callNext(sessionId: string, now: number, expectedServingId?: string | null) {
    return this.db.tx(async (q) => {
      await this.lock(q, sessionId);
      await this.checkServing(q, sessionId, expectedServingId);
      const done = await q.query<{ id: string }>(`update tokens set status = 'done', completed_at = to_timestamp($2::float8 / 1000.0) where session_id = $1 and status = 'serving' returning id`, [sessionId, now]);
      for (const d of done) await logEvent(q, d.id, "staff", "done");
      return this.startNext(q, sessionId, now);
    });
  }

  async holdServing(sessionId: string, now: number, expectedServingId?: string | null) {
    return this.db.tx(async (q) => {
      await this.lock(q, sessionId);
      await this.checkServing(q, sessionId, expectedServingId);
      const [held] = await q.query<TokenRow>(`update tokens set status = 'held' where session_id = $1 and status = 'serving' returning ${TOKEN_COLS}`, [sessionId]);
      if (!held) return null;
      await logEvent(q, held.id, "staff", "held");
      await this.startNext(q, sessionId, now);
      return held;
    });
  }

  async putBackAtFront(tokenId: string) {
    if (!isUuid(tokenId)) return null;
    return this.db.tx(async (q) => {
      const sessionId = (await q.query<{ session_id: string }>("select session_id from tokens where id = $1", [tokenId]))[0]?.session_id;
      if (!sessionId) return null;
      await this.lock(q, sessionId);
      const [t] = await q.query<TokenRow>(
        `update tokens set status = 'waiting',
           position = coalesce((select min(position) from tokens where session_id = $2 and status = 'waiting') - 1, position)
         where id = $1 and status = 'held' returning ${TOKEN_COLS}`,
        [tokenId, sessionId],
      );
      if (t) await logEvent(q, tokenId, "staff", "put_back_at_front");
      return t ?? null;
    });
  }

  async removeToken(tokenId: string, now: number, as: "left" | "no_show" = "left") {
    if (!isUuid(tokenId)) return null;
    return this.db.tx(async (q) => {
      const sessionId = (await q.query<{ session_id: string }>("select session_id from tokens where id = $1", [tokenId]))[0]?.session_id;
      if (!sessionId) return null;
      await this.lock(q, sessionId);
      const before = (await q.query<{ status: TokenStatus }>("select status from tokens where id = $1", [tokenId]))[0];
      if (!before || before.status === "done" || before.status === "left" || before.status === "no_show") return null;
      const [t] = await q.query<TokenRow>(`update tokens set status = $3, completed_at = to_timestamp($2::float8 / 1000.0) where id = $1 returning ${TOKEN_COLS}`, [tokenId, now, as]);
      await logEvent(q, tokenId, "staff", as === "no_show" ? "skipped_no_show" : "removed");
      if (before.status === "serving") await this.startNext(q, sessionId, now);
      return t;
    });
  }

  async listConsulted(fromDate: string, toDate: string): Promise<ConsultedRecord[]> {
    const rows = await this.db.query<TokenRow & { visitDate: string; slotIdx: 0 | 1 }>(
      `select ${TOKEN_COLS_T}, to_char(s.visit_date, 'YYYY-MM-DD') as "visitDate", s.slot_idx as "slotIdx"
       from tokens t join sessions s on s.id = t.session_id
       where t.status in ('done', 'no_show') and s.visit_date between $1::date and $2::date
       order by t.completed_at desc nulls last limit 20000`,
      [fromDate, toDate],
    );
    return rows.map(({ visitDate, slotIdx, ...token }) => ({ token, visitDate, slotIdx }));
  }
}

async function logEvent(q: Db, tokenId: string, actor: "patient" | "staff", action: string, meta?: object) {
  await q.query("insert into token_events (token_id, actor, action, meta) values ($1, $2, $3, $4::jsonb)", [tokenId, actor, action, meta ? JSON.stringify(meta) : null]);
}

