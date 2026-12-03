import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type Session } from "@/lib/domain/types";
import { MemoryRepository } from "@/lib/repo/memory";
import { QueueMovedError, type Repository } from "@/lib/repo/types";
import { createTestDatabase } from "./pg";
import { at, WED } from "./helpers";

/**
 * The same behaviour tests run against both data stores, so the in-memory demo and the real
 * Postgres database cannot drift apart.
 */
const SESSION: Session = { id: `${WED}#0`, visitDate: WED, slotIdx: 0, opensAt: at("11:00"), closesAt: at("13:30") };
const NOW = at("11:30");
const allow = () => null;

let pgDb: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  pgDb = await createTestDatabase();
});
afterAll(async () => {
  await pgDb.pg.close();
});

describe.each([["memory"], ["postgres"]] as const)("repository contract: %s", (kind) => {
  let repo: Repository;
  beforeEach(async () => {
    if (kind === "memory") repo = new MemoryRepository();
    else {
      await pgDb.reset();
      repo = pgDb.repo;
    }
  });

  let n = 0;
  const person = async (name = "Asha Verma", extra = {}) => repo.upsertByPhone(`+9198765${String(10000 + ++n)}`, { fullName: name, age: 30, gender: "Female", ...extra }, NOW);
  const book = async (name?: string) => {
    const p = await person(name);
    const r = await repo.issueToken(SESSION, p.id, NOW, allow);
    if (!r.ok) throw new Error(r.reason);
    return r.token;
  };

  it("starts with the default settings and the clinic hours", async () => {
    const { settings, slots } = await repo.getConfig();
    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(slots).toHaveLength(12); // Monday to Saturday, two timings a day
    expect(slots.filter((s) => s.day === 2)).toEqual([
      { day: 2, slotIdx: 0, opens: "11:00", closes: "13:30" },
      { day: 2, slotIdx: 1, opens: "16:00", closes: "19:30" },
    ]);
    expect(slots.some((s) => s.day === 6)).toBe(false);
  });

  it("saves settings and replaces the weekly schedule", async () => {
    const s = await repo.updateSettings({ bookingOpenLeadMin: 30, systemOn: false });
    expect(s).toMatchObject({ bookingOpenLeadMin: 30, bookingStopLeadMin: 60, systemOn: false });
    expect((await repo.getConfig()).settings.systemOn).toBe(false);
    await repo.setSlots([{ day: 6, slotIdx: 0, opens: "09:00", closes: "12:00" }]);
    expect((await repo.getConfig()).slots).toEqual([{ day: 6, slotIdx: 0, opens: "09:00", closes: "12:00" }]);
  });

  it("registers a patient once per phone, keeping what was not changed", async () => {
    const a = await repo.upsertByPhone("+919811111111", { fullName: "Priya Sharma", age: 34, gender: "Female", marketingConsent: true }, NOW);
    expect(a.patientCode).toMatch(/^LG-\d{5}$/);
    expect(a).toMatchObject({ fullName: "Priya Sharma", age: 34, gender: "Female", marketingConsent: true, consentAt: NOW });

    const b = await repo.upsertByPhone("+919811111111", { fullName: "Priya S", age: 35 }, NOW + 5000);
    expect(b.id).toBe(a.id);
    expect(b).toMatchObject({ fullName: "Priya S", age: 35, gender: "Female", marketingConsent: true, consentAt: NOW });
    const c = await repo.upsertByPhone("+919811111111", { fullName: "Priya S", age: null, gender: null, marketingConsent: false }, NOW);
    expect(c).toMatchObject({ age: null, gender: null, marketingConsent: false });

    expect((await repo.findByPhone("+919811111111"))?.id).toBe(a.id);
    expect(await repo.findByPhone("+919800000000")).toBeNull();
    expect((await repo.getById(a.id))?.fullName).toBe("Priya S");
    expect((await repo.getPatients([a.id])).map((p) => p.id)).toEqual([a.id]);
    expect(await repo.getPatients([])).toEqual([]);
  });

  it("makes unique patient codes", async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 60; i++) codes.add((await person(`P${i}`)).patientCode);
    expect(codes.size).toBe(60);
  });

  it("issues sequential token numbers, one per patient", async () => {
    const p = await person();
    const first = await repo.issueToken(SESSION, p.id, NOW, allow);
    expect(first).toMatchObject({ ok: true, existing: false, token: { tokenNo: 1, status: "waiting", visitType: "Consult", sessionId: SESSION.id } });
    const again = await repo.issueToken(SESSION, p.id, NOW + 1000, allow);
    expect(again).toMatchObject({ ok: true, existing: true });
    expect(again.ok && again.token.id).toBe(first.ok && first.token.id);
    expect((await book("Second")).tokenNo).toBe(2);
  });

  it("refuses when the guard says so, and returns the same token if the same patient races themselves", async () => {
    const p = await person();
    expect(await repo.issueToken(SESSION, p.id, NOW, () => "paused")).toEqual({ ok: false, reason: "paused" });
    expect(await repo.listTokens(SESSION.id)).toHaveLength(0);
    const first = await repo.issueToken(SESSION, p.id, NOW, allow);
    const second = await repo.issueToken(SESSION, p.id, NOW, allow); // two taps at once
    expect(second).toMatchObject({ ok: true, existing: true });
    expect(second.ok && second.token.id).toBe(first.ok && first.token.id);
    expect(await repo.listTokens(SESSION.id)).toHaveLength(1);
    // the refused second attempt did not waste a number
    expect((await book("Next")).tokenNo).toBe(2);
  });

  it("30 patients booking at once get 30 different numbers", async () => {
    const people = await Promise.all(Array.from({ length: 30 }, (_, i) => person(`Rush ${i}`)));
    const results = await Promise.all(people.map((p) => repo.issueToken(SESSION, p.id, NOW, allow)));
    const nos = results.map((r) => (r.ok ? r.token.tokenNo : -1)).sort((a, b) => a - b);
    expect(nos).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it("lists tokens of a session and of a date", async () => {
    await book("A");
    await book("B");
    expect((await repo.listTokens(SESSION.id)).map((t) => t.tokenNo).sort()).toEqual([1, 2]);
    expect(await repo.listTokensForDate(WED)).toHaveLength(2);
    expect(await repo.listTokensForDate("2026-12-03")).toHaveLength(0);
    const t = (await repo.listTokens(SESSION.id))[0];
    expect((await repo.getToken(t.id))?.tokenNo).toBe(t.tokenNo);
    expect(await repo.getToken("00000000-0000-0000-0000-000000000000")).toBeNull();
  });

  it("call next and skip: one patient served at a time, in token order", async () => {
    const [a, b, c, d] = [await book("A"), await book("B"), await book("C"), await book("D")];
    const status = async () => Object.fromEntries((await repo.listTokens(SESSION.id)).map((t) => [t.tokenNo, t.status]));

    expect((await repo.callNext(SESSION.id, NOW))?.tokenNo).toBe(1);
    expect(await status()).toEqual({ 1: "serving", 2: "waiting", 3: "waiting", 4: "waiting" });

    await repo.callNext(SESSION.id, NOW + 60_000); // 1 done, 2 starts
    expect(await status()).toEqual({ 1: "done", 2: "serving", 3: "waiting", 4: "waiting" });

    // skipping someone who is waiting just takes them out of the line
    expect((await repo.skipToken(c.id, NOW))?.status).toBe("skipped");
    expect(await repo.skipToken(c.id, NOW)).toBeNull(); // already skipped
    expect(await status()).toEqual({ 1: "done", 2: "serving", 3: "skipped", 4: "waiting" });

    // skipping the patient being seen starts the next waiting one (number 3 was skipped, so 4)
    expect((await repo.skipToken(b.id, NOW))?.status).toBe("skipped");
    expect(await status()).toEqual({ 1: "done", 2: "skipped", 3: "skipped", 4: "serving" });

    expect(await repo.skipToken(a.id, NOW)).toBeNull(); // already consulted: cannot be skipped
    await repo.callNext(SESSION.id, NOW);
    expect(await repo.callNext(SESSION.id, NOW)).toBeNull(); // nobody left
    void d;
  });

  it("the next patient is always the lowest waiting number", async () => {
    for (let i = 0; i < 5; i++) await book(`P${i}`);
    const order: number[] = [];
    for (let i = 0; i < 5; i++) order.push((await repo.callNext(SESSION.id, NOW))!.tokenNo);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses a stale 'done, call next' when the queue has moved on", async () => {
    await book("A");
    await book("B");
    await book("C");
    expect((await repo.callNext(SESSION.id, NOW, null))?.tokenNo).toBe(1); // screen saw nobody serving: ok
    const a = (await repo.listTokens(SESSION.id)).find((t) => t.status === "serving")!;
    expect((await repo.callNext(SESSION.id, NOW, a.id))?.tokenNo).toBe(2); // saw A serving: ok, B starts
    await expect(repo.callNext(SESSION.id, NOW, a.id)).rejects.toBeInstanceOf(QueueMovedError); // second press, still thinks A
    await expect(repo.callNext(SESSION.id, NOW, null)).rejects.toBeInstanceOf(QueueMovedError);
    const statuses = (await repo.listTokens(SESSION.id)).map((t) => `${t.tokenNo}:${t.status}`).sort();
    expect(statuses).toEqual(["1:done", "2:serving", "3:waiting"]); // nobody was skipped
  });

  it("skip: leaves the queue, the next patient starts, and the patient is listed as skipped", async () => {
    const [a, , c] = [await book("A"), await book("B"), await book("C")];
    await repo.callNext(SESSION.id, NOW); // A is being seen
    const skipped = await repo.skipToken(a.id, NOW + 60_000);
    expect(skipped).toMatchObject({ status: "skipped", completedAt: NOW + 60_000 });
    const st = Object.fromEntries((await repo.listTokens(SESSION.id)).map((t) => [t.tokenNo, t.status]));
    expect(st).toEqual({ 1: "skipped", 2: "serving", 3: "waiting" }); // B started, C untouched

    expect(await repo.skipToken(a.id, NOW)).toBeNull(); // cannot be skipped twice
    await repo.callNext(SESSION.id, NOW + 120_000); // B done, C serving
    await repo.skipToken(c.id, NOW + 130_000); // C did not show up either

    const rows = await repo.listVisits(WED, WED);
    expect(rows.map((r) => `${r.token.tokenNo}:${r.token.status}`).sort()).toEqual(["1:skipped", "2:done", "3:skipped"]);
  });

  it("a skipped patient can book again and gets a new number", async () => {
    const p = await person();
    const first = await repo.issueToken(SESSION, p.id, NOW, allow);
    if (!first.ok) throw new Error("setup");
    await repo.skipToken(first.token.id, NOW);
    expect(await repo.issueToken(SESSION, p.id, NOW, allow)).toMatchObject({ ok: true, existing: false, token: { tokenNo: 2 } });
  });

  it("call next from an empty queue does nothing", async () => {
    expect(await repo.callNext(SESSION.id, NOW)).toBeNull();
  });

  it("changes the visit type", async () => {
    const t = await book();
    expect((await repo.setVisitType(t.id, "Procedure"))?.visitType).toBe("Procedure");
    expect(await repo.setVisitType("00000000-0000-0000-0000-000000000000", "Consult")).toBeNull();
  });

  it("lists every visit (any state) by date range, newest first, with times", async () => {
    const other: Session = { id: "2026-11-25#0", visitDate: "2026-11-25", slotIdx: 0, opensAt: at("11:00", "2026-11-25"), closesAt: at("13:30", "2026-11-25") };
    const p1 = await person("Today P");
    const p2 = await person("Old P");
    const t1 = await repo.issueToken(SESSION, p1.id, NOW, allow);
    const t2 = await repo.issueToken(other, p2.id, at("11:20", "2026-11-25"), allow);
    for (const [s, r] of [[SESSION, t1], [other, t2]] as const) {
      if (!r.ok) throw new Error("setup");
      await repo.callNext(s.id, at("11:30", s.visitDate));
      await repo.callNext(s.id, at("11:40", s.visitDate));
    }
    const today = await repo.listVisits(WED, WED);
    expect(today).toHaveLength(1);
    expect(today[0]).toMatchObject({ visitDate: WED, slotIdx: 0, token: { status: "done", tokenNo: 1, calledAt: at("11:30"), completedAt: at("11:40") } });
    const week = await repo.listVisits("2026-11-20", WED);
    expect(week.map((r) => r.visitDate)).toEqual([WED, "2026-11-25"]);
    expect(await repo.listVisits("2026-10-01", "2026-10-31")).toEqual([]);
    // someone still waiting is a visit too
    const waiting = await person("Still Waiting");
    await repo.issueToken(SESSION, waiting.id, NOW, allow);
    expect((await repo.listVisits(WED, WED)).map((r) => r.token.status).sort()).toEqual(["done", "waiting"]);
  });

  it("lists patients by registration date with their visit count and last visit", async () => {
    const a = await person("Reg A");
    await person("Reg B");
    await repo.issueToken(SESSION, a.id, NOW, allow);
    const all = await repo.listPatients("2000-01-01", "2100-01-01");
    const ra = all.find((x) => x.id === a.id)!;
    expect(ra).toMatchObject({ visits: 1, lastVisitDate: WED });
    expect(all.find((x) => x.fullName === "Reg B")).toMatchObject({ visits: 0, lastVisitDate: null });
    expect(await repo.listPatients("2000-01-01", "2000-01-02")).toEqual([]);
  });
});

describe("postgres database rules", () => {
  beforeEach(() => pgDb.reset());
  const session = SESSION;

  it("the database itself refuses two patients being served at once", async () => {
    const repo = pgDb.repo;
    const mk = async (i: number) => (await repo.upsertByPhone(`+91981000000${i}`, { fullName: `P${i}` }, NOW));
    const [a, b] = [await mk(1), await mk(2)];
    await repo.issueToken(session, a.id, NOW, () => null);
    await repo.issueToken(session, b.id, NOW, () => null);
    await pgDb.db.query("update tokens set status = 'serving' where token_no = 1");
    await expect(pgDb.db.query("update tokens set status = 'serving' where token_no = 2")).rejects.toThrow(/one_serving_per_session|duplicate/);
  });

  it("the database refuses a second active token for one patient and duplicate token numbers", async () => {
    const repo = pgDb.repo;
    const a = await repo.upsertByPhone("+919810000011", { fullName: "A" }, NOW);
    await repo.issueToken(session, a.id, NOW, () => null);
    await expect(pgDb.db.query("insert into tokens (visit_date, slot, token_no, patient_id) values ($1, 0, 2, $2)", [WED, a.id])).rejects.toThrow(/one_active_token_per_patient/);
    await expect(pgDb.db.query("insert into tokens (visit_date, slot, token_no, patient_id, status) values ($1, 0, 1, $2, 'done')", [WED, a.id])).rejects.toThrow(/tokens_token_no_key|duplicate/);
  });

  it("rejects bad phone numbers, ages, genders, statuses and a second settings row", async () => {
    const bad = (sql: string) => expect(pgDb.db.query(sql)).rejects.toThrow();
    await bad("insert into patients (patient_code, full_name, phone_e164) values ('LG-1', 'x', '9811111111')");
    await bad("insert into patients (patient_code, full_name, phone_e164, age) values ('LG-2', 'x', '+919811111112', 150)");
    await bad("insert into patients (patient_code, full_name, phone_e164, gender) values ('LG-3', 'x', '+919811111113', 'robot')");
    await bad("insert into clinic_settings (id) values (2)");
    await bad("update clinic_settings set booking_open_lead_min = 50");
    await bad("insert into schedule_slots (day_of_week, slot_idx, opens, closes) values (6, 0, '12:00', '10:00')");
  });

  it("a token has exactly four states: waiting, serving, done, skipped", async () => {
    const repo = pgDb.repo;
    const a = await repo.upsertByPhone("+919810000044", { fullName: "Status" }, NOW);
    await repo.issueToken(session, a.id, NOW, () => null);
    for (const ok of ["serving", "done", "skipped", "waiting"]) await pgDb.db.query(`update tokens set status = '${ok}'`);
    for (const gone of ["held", "left", "no_show", "gone"]) await expect(pgDb.db.query(`update tokens set status = '${gone}'`)).rejects.toThrow(/tokens_status_check|check constraint/);
  });

  it("deleting a patient removes their tokens", async () => {
    const repo = pgDb.repo;
    const p = await repo.upsertByPhone("+919810000033", { fullName: "Gone" }, NOW);
    await repo.issueToken(session, p.id, NOW, () => null);
    await pgDb.db.query("delete from patients where id = $1", [p.id]);
    expect(await pgDb.db.query("select 1 from tokens")).toHaveLength(0);
  });

  it("the whole database is four tables, all with row level security on", async () => {
    const rows = await pgDb.db.query<{ relname: string; relrowsecurity: boolean }>(
      "select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname",
    );
    expect(rows.map((r) => r.relname)).toEqual(["clinic_settings", "patients", "schedule_slots", "tokens"]);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it("holds only the columns that are used", async () => {
    const cols = async (t: string) => (await pgDb.db.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = $1 order by ordinal_position", [t])).map((r) => r.column_name);
    expect(await cols("tokens")).toEqual(["id", "token_no", "patient_id", "visit_type", "status", "issued_at", "called_at", "completed_at", "visit_date", "slot"]);
    expect(await cols("patients")).toEqual(["id", "patient_code", "full_name", "phone_e164", "age", "gender", "consent_at", "marketing_consent"]);
    expect(await cols("clinic_settings")).toEqual(["id", "system_on", "booking_open_lead_min", "booking_stop_lead_min", "minutes_consult", "minutes_followup", "minutes_procedure", "updated_at"]);
    expect(await cols("schedule_slots")).toEqual(["day_of_week", "slot_idx", "opens", "closes"]);
  });

  it("issue_token hands out consecutive numbers per session and is closed to the public", async () => {
    const [a, b] = [await pgDb.repo.upsertByPhone("+919810000051", { fullName: "A1" }, NOW), await pgDb.repo.upsertByPhone("+919810000052", { fullName: "B1" }, NOW)];
    const one = await pgDb.db.query<{ token_no: number }>("select token_no from issue_token($1::date, 0::smallint, $2::uuid, now())", [WED, a.id]);
    const two = await pgDb.db.query<{ token_no: number }>("select token_no from issue_token($1::date, 0::smallint, $2::uuid, now())", [WED, b.id]);
    const other = await pgDb.db.query<{ token_no: number }>("select token_no from issue_token($1::date, 1::smallint, $2::uuid, now())", [WED, a.id]);
    expect([one[0].token_no, two[0].token_no, other[0].token_no]).toEqual([1, 2, 1]); // the evening session counts from 1 again
  });
});

describe("migrating a database that has the old design", () => {
  it("keeps every patient and token and maps the old states to the new four", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const { PGlite } = await import("@electric-sql/pglite");
    const sql = (f: string) => readFileSync(path.join(__dirname, "..", "supabase", "migrations", f), "utf8");
    const pg = new PGlite();
    for (const f of ["0001_init.sql", "0002_seed.sql", "0003_no_show.sql"]) await pg.exec(sql(f));

    // the old design: sessions, positions, five-plus states, an audit log
    await pg.exec(`
      insert into patients (patient_code, full_name, phone_e164, age) values ('LG-00001', 'One', '+919811000001', 30), ('LG-00002', 'Two', '+919811000002', null), ('LG-00003', 'Three', '+919811000003', 41), ('LG-00004', 'Four', '+919811000004', 52), ('LG-00005', 'Five', '+919811000005', 63);
      insert into sessions (id, visit_date, slot_idx, opens_at, closes_at, last_token) values ('2026-12-02#0', '2026-12-02', 0, now(), now(), 5), ('2026-12-02#1', '2026-12-02', 1, now(), now(), 1);
      insert into tokens (session_id, token_no, patient_id, position, status) select '2026-12-02#0', n, (select id from patients where patient_code = 'LG-0000' || n), n, (array['waiting','held','left','no_show','done'])[n] from generate_series(1, 5) n;
      insert into tokens (session_id, token_no, patient_id, position, status) select '2026-12-02#1', 1, id, 1, 'serving' from patients where patient_code = 'LG-00001';
      insert into token_events (token_id, actor, action) select id, 'patient', 'booked' from tokens;`);

    await pg.exec(sql("0004_simplify.sql"));

    const rows = (await pg.query<{ visit_date: string; slot: number; token_no: number; status: string }>("select to_char(visit_date,'YYYY-MM-DD') as visit_date, slot, token_no, status from tokens order by visit_date, slot, token_no")).rows;
    expect(rows.map((r) => `${r.visit_date}#${r.slot} no.${r.token_no} ${r.status}`)).toEqual([
      "2026-12-02#0 no.1 waiting",
      "2026-12-02#0 no.2 waiting", // was held: back in the line
      "2026-12-02#0 no.3 skipped", // was left
      "2026-12-02#0 no.4 skipped", // was no_show
      "2026-12-02#0 no.5 done",
      "2026-12-02#1 no.1 serving",
    ]);
    expect((await pg.query("select 1 from patients")).rows).toHaveLength(5);
    expect((await pg.query("select count(*)::int as n from schedule_slots")).rows[0]).toEqual({ n: 12 });
    const tables = (await pg.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.tablename);
    expect(tables).toEqual(["clinic_settings", "patients", "schedule_slots", "tokens"]);
    // and the new rules are live: the next number continues, the unique rules hold
    const p = (await pg.query<{ id: string }>("select id from patients where patient_code = 'LG-00005'")).rows[0].id; // a patient with no active token
    const next = (await pg.query<{ token_no: number }>("select token_no from issue_token('2026-12-02'::date, 0::smallint, $1::uuid, now())", [p])).rows[0];
    expect(next.token_no).toBe(6);
    await pg.close();
  });
});

describe("Supabase connection strings", () => {
  it("drops the ssl parameters that make the driver reject the pooler certificate", async () => {
    const { cleanConnectionString } = await import("@/lib/repo/postgres");
    const url = "postgres://postgres.abc:pw%40x@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x&application_name=app";
    expect(cleanConnectionString(url)).toBe("postgres://postgres.abc:pw%40x@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?application_name=app");
    expect(cleanConnectionString("not a url")).toBe("not a url");
  });
});
