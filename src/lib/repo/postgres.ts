import { Pool } from "pg";
import { generatePatientCode } from "../domain/patient";
import type { ClinicSettings, Session, Slot, VisitType } from "../domain/types";
import { QueueMovedError, type PatientRecord, type VisitRecord, type IssueGuard, type IssueResult, type Patient, type PatientInput, type Repository, type Token } from "./types";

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
/**
 * Token columns, named the way the app's Token type names them. A token carries its own date and
 * timing; the app's "session id" is just those two joined, like "2026-12-02#0".
 */
const tokenCols = (p = "") =>
  `${p}id, to_char(${p}visit_date, 'YYYY-MM-DD') || '#' || ${p}slot as "sessionId", ${p}token_no as "tokenNo", ${p}patient_id as "patientId", ${p}visit_type as "visitType", ${p}status, ${ms(`${p}issued_at`)} as "issuedAt", ${ms(`${p}called_at`)} as "calledAt", ${ms(`${p}completed_at`)} as "completedAt"`;
const TOKEN_COLS = tokenCols();
const PATIENT_COLS = `id, patient_code as "patientCode", full_name as "fullName", phone_e164 as "phoneE164", age, gender, ${ms("consent_at")} as "consentAt", marketing_consent as "marketingConsent"`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A made-up id from a request must give "not found", not a database error. */
const isUuid = (id: string) => UUID.test(id);

/** "2026-12-02#0" -> its date and timing number. */
function splitSession(id: string): [string, number] {
  const [date, slot] = id.split("#");
  return [date, Number(slot)];
}

type SettingsRow = {
  system_on: boolean;
  booking_open_lead_min: number;
  booking_stop_lead_min: number;
  minutes_consult: number;
  minutes_followup: number;
  minutes_procedure: number;
};

const toSettings = (r: SettingsRow): ClinicSettings => ({
  systemOn: r.system_on,
  bookingOpenLeadMin: r.booking_open_lead_min,
  bookingStopLeadMin: r.booking_stop_lead_min,
  minutesConsult: r.minutes_consult,
  minutesFollowup: r.minutes_followup,
  minutesProcedure: r.minutes_procedure,
});

/** App field name -> column, for the settings the app may change. */
const SETTING_COLUMNS: Record<keyof ClinicSettings, string> = {
  systemOn: "system_on",
  bookingOpenLeadMin: "booking_open_lead_min",
  bookingStopLeadMin: "booking_stop_lead_min",
  minutesConsult: "minutes_consult",
  minutesFollowup: "minutes_followup",
  minutesProcedure: "minutes_procedure",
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
      await this.db.query(`update clinic_settings set ${sets} where id = 1`, entries.map(([, v]) => v));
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
    return (await this.db.query<Patient>(`select ${PATIENT_COLS} from patients where phone_e164 = $1`, [phoneE164]))[0] ?? null;
  }

  async getById(id: string) {
    const hit = this.people.get(id);
    if (hit && Date.now() - hit.at < this.patientCacheMs) return hit.value;
    const p = (await this.db.query<Patient>(`select ${PATIENT_COLS} from patients where id = $1`, [id]))[0] ?? null;
    if (p) this.remember(p);
    return p;
  }

  async getPatients(ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.db.query<Patient>(`select ${PATIENT_COLS} from patients where id = any($1::uuid[])`, [ids]);
    rows.forEach((p) => this.remember(p));
    return rows;
  }

  async upsertByPhone(phoneE164: string, input: PatientInput, now: number): Promise<Patient> {
    // The patient code is random; on the rare clash with another patient's code, try a new one.
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const [row] = await this.db.query<Patient>(
          `insert into patients (patient_code, full_name, phone_e164, age, gender, marketing_consent, consent_at)
           values ($1, $2, $3, $4, $5, coalesce($6::boolean, false), to_timestamp($7::float8 / 1000.0))
           on conflict (phone_e164) do update set
             full_name = excluded.full_name,
             age = case when $8::boolean then excluded.age else patients.age end,
             gender = case when $9::boolean then excluded.gender else patients.gender end,
             marketing_consent = coalesce($6::boolean, patients.marketing_consent)
           returning ${PATIENT_COLS}`,
          [generatePatientCode(() => false), input.fullName, phoneE164, input.age ?? null, input.gender ?? null, input.marketingConsent ?? null, now, input.age !== undefined, input.gender !== undefined],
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
    return false; // nothing to prepare: a session exists as soon as it has a token
  }

  async listTokens(sessionId: string) {
    const [date, slot] = splitSession(sessionId);
    return this.db.query<Token>(`select ${TOKEN_COLS} from tokens where visit_date = $1::date and slot = $2`, [date, slot]);
  }

  async listTokensForDate(date: string) {
    return this.db.query<Token>(`select ${TOKEN_COLS} from tokens where visit_date = $1::date`, [date]);
  }

  async getToken(id: string) {
    if (!isUuid(id)) return null;
    return (await this.db.query<Token>(`select ${TOKEN_COLS} from tokens where id = $1`, [id]))[0] ?? null;
  }

  /**
   * Issue the next token with ONE call to the database's issue_token function (one round trip, atomic):
   * it takes a lock for the session, so people tapping at the same instant are handled one after the
   * other and get consecutive numbers. If the patient already holds an active token, the unique index
   * refuses and the existing token is returned.
   */
  async issueToken(session: Session, patientId: string, now: number, guard: IssueGuard): Promise<IssueResult> {
    const reason = guard();
    if (reason) return { ok: false, reason };
    for (let attempt = 0; ; attempt++) {
      try {
        const [token] = await this.db.query<Token>(`select ${TOKEN_COLS} from issue_token($1::date, $2::smallint, $3::uuid, to_timestamp($4::float8 / 1000.0))`, [session.visitDate, session.slotIdx, patientId, now]);
        return { ok: true, token, existing: false };
      } catch (e) {
        // a deadlock is resolved by the database cancelling one side: simply try again
        if (attempt < 3 && (e as { code?: string }).code === "40P01") continue;
        if (!isUnique(e, "one_active_token_per_patient")) throw e;
        const [existing] = await this.db.query<Token>(
          `select ${TOKEN_COLS} from tokens where visit_date = $1::date and slot = $2 and patient_id = $3 and status in ('waiting', 'serving')`,
          [session.visitDate, session.slotIdx, patientId],
        );
        if (!existing) throw e;
        return { ok: true, token: existing, existing: true };
      }
    }
  }

  async setVisitType(tokenId: string, type: VisitType) {
    if (!isUuid(tokenId)) return null;
    return (await this.db.query<Token>(`update tokens set visit_type = $2 where id = $1 returning ${TOKEN_COLS}`, [tokenId, type]))[0] ?? null;
  }

  /** Take the session's lock, so staff actions on one queue happen one at a time (and never overlap issue_token). */
  private lock(q: Db, sessionId: string) {
    return q.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [sessionId]);
  }

  /** Start the first waiting patient (lowest number). Inside a transaction that holds the session's lock. */
  private async startNext(q: Db, sessionId: string, now: number): Promise<Token | null> {
    const [date, slot] = splitSession(sessionId);
    const [t] = await q.query<Token>(
      `update tokens set status = 'serving', called_at = to_timestamp($3::float8 / 1000.0)
       where id = (select id from tokens where visit_date = $1::date and slot = $2 and status = 'waiting' order by token_no limit 1)
       returning ${TOKEN_COLS}`,
      [date, slot, now],
    );
    return t ?? null;
  }

  async callNext(sessionId: string, now: number, expectedServingId?: string | null) {
    const [date, slot] = splitSession(sessionId);
    return this.db.tx(async (q) => {
      await this.lock(q, sessionId);
      // With the lock held: is the patient the screen saw being served still the one being served?
      if (expectedServingId !== undefined) {
        const [row] = await q.query<{ id: string }>("select id from tokens where visit_date = $1::date and slot = $2 and status = 'serving'", [date, slot]);
        if ((row?.id ?? null) !== expectedServingId) throw new QueueMovedError();
      }
      await q.query(`update tokens set status = 'done', completed_at = to_timestamp($3::float8 / 1000.0) where visit_date = $1::date and slot = $2 and status = 'serving'`, [date, slot, now]);
      return this.startNext(q, sessionId, now);
    });
  }

  async skipToken(tokenId: string, now: number) {
    if (!isUuid(tokenId)) return null;
    return this.db.tx(async (q) => {
      const found = (await q.query<{ sessionId: string }>(`select to_char(visit_date, 'YYYY-MM-DD') || '#' || slot as "sessionId" from tokens where id = $1`, [tokenId]))[0];
      if (!found) return null;
      await this.lock(q, found.sessionId);
      const [before] = await q.query<{ status: string }>("select status from tokens where id = $1", [tokenId]);
      if (!before || before.status === "done" || before.status === "skipped") return null;
      const [t] = await q.query<Token>(`update tokens set status = 'skipped', completed_at = to_timestamp($2::float8 / 1000.0) where id = $1 returning ${TOKEN_COLS}`, [tokenId, now]);
      if (before.status === "serving") await this.startNext(q, found.sessionId, now);
      return t;
    });
  }

  async listVisits(fromDate: string, toDate: string): Promise<VisitRecord[]> {
    const rows = await this.db.query<Token & { visitDate: string; slotIdx: 0 | 1 }>(
      `select ${TOKEN_COLS}, to_char(visit_date, 'YYYY-MM-DD') as "visitDate", slot as "slotIdx"
       from tokens
       where visit_date between $1::date and $2::date
       order by visit_date desc, slot desc, token_no desc limit 20000`,
      [fromDate, toDate],
    );
    return rows.map(({ visitDate, slotIdx, ...token }) => ({ token, visitDate, slotIdx }));
  }

  async listPatients(fromDate: string, toDate: string): Promise<PatientRecord[]> {
    // "Registered on" is the clinic's calendar day (IST), whatever the database's own time zone is.
    return this.db.query<PatientRecord>(
      `select ${PATIENT_COLS},
              (select count(*)::int from tokens t where t.patient_id = p.id) as visits,
              (select to_char(max(visit_date), 'YYYY-MM-DD') from tokens t where t.patient_id = p.id) as "lastVisitDate"
       from patients p
       where (consent_at at time zone 'Asia/Kolkata')::date between $1::date and $2::date
       order by consent_at desc limit 20000`,
      [fromDate, toDate],
    );
  }
}
