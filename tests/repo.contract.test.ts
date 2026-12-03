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
    expect(a).toMatchObject({ fullName: "Priya Sharma", age: 34, gender: "Female", marketingConsent: true, visitsCount: 0, consentAt: NOW, firstRegisteredAt: NOW });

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

  it("issues sequential token numbers, one per patient, and counts the visit", async () => {
    const p = await person();
    const first = await repo.issueToken(SESSION, p.id, NOW, allow);
    expect(first).toMatchObject({ ok: true, existing: false, token: { tokenNo: 1, status: "waiting", visitType: "Consult", sessionId: SESSION.id, source: "qr" } });
    const again = await repo.issueToken(SESSION, p.id, NOW + 1000, allow);
    expect(again).toMatchObject({ ok: true, existing: true });
    expect(again.ok && again.token.id).toBe(first.ok && first.token.id);
    expect((await repo.getById(p.id))?.visitsCount).toBe(1);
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

  it("call next, hold, put back at front, remove: one patient served at a time", async () => {
    const [a, b, c, d] = [await book("A"), await book("B"), await book("C"), await book("D")];
    const status = async () => Object.fromEntries((await repo.listTokens(SESSION.id)).map((t) => [t.tokenNo, t.status]));

    expect((await repo.callNext(SESSION.id, NOW))?.tokenNo).toBe(1);
    expect(await status()).toEqual({ 1: "serving", 2: "waiting", 3: "waiting", 4: "waiting" });

    expect((await repo.holdServing(SESSION.id, NOW))?.tokenNo).toBe(1);
    expect(await status()).toEqual({ 1: "held", 2: "serving", 3: "waiting", 4: "waiting" });

    expect((await repo.putBackAtFront(a.id))?.status).toBe("waiting");
    await repo.callNext(SESSION.id, NOW + 60_000); // B done, A (at the front) is next
    expect(await status()).toEqual({ 1: "serving", 2: "done", 3: "waiting", 4: "waiting" });

    expect((await repo.removeToken(c.id, NOW))?.status).toBe("left");
    expect(await repo.removeToken(c.id, NOW)).toBeNull(); // already gone
    expect((await repo.removeToken(a.id, NOW))?.status).toBe("left"); // was serving: next one starts
    expect(await status()).toEqual({ 1: "left", 2: "done", 3: "left", 4: "serving" });

    expect(await repo.putBackAtFront(d.id)).toBeNull(); // only held tokens can be put back
    await repo.callNext(SESSION.id, NOW);
    expect(await repo.callNext(SESSION.id, NOW)).toBeNull(); // nobody left
    void b;
  });

  it("refuses a stale 'done, call next' or 'hold' when the queue has moved on", async () => {
    await book("A");
    await book("B");
    await book("C");
    expect((await repo.callNext(SESSION.id, NOW, null))?.tokenNo).toBe(1); // screen saw nobody serving: ok
    const a = (await repo.listTokens(SESSION.id)).find((t) => t.status === "serving")!;
    expect((await repo.callNext(SESSION.id, NOW, a.id))?.tokenNo).toBe(2); // saw A serving: ok, B starts
    await expect(repo.callNext(SESSION.id, NOW, a.id)).rejects.toBeInstanceOf(QueueMovedError); // second press, still thinks A
    await expect(repo.holdServing(SESSION.id, NOW, a.id)).rejects.toBeInstanceOf(QueueMovedError);
    await expect(repo.callNext(SESSION.id, NOW, null)).rejects.toBeInstanceOf(QueueMovedError);
    const statuses = (await repo.listTokens(SESSION.id)).map((t) => `${t.tokenNo}:${t.status}`).sort();
    expect(statuses).toEqual(["1:done", "2:serving", "3:waiting"]); // nobody was skipped
  });

  it("skip (no show): leaves the queue, the next patient starts, and the patient is listed as a no show", async () => {
    const [a, b, c] = [await book("A"), await book("B"), await book("C")];
    await repo.callNext(SESSION.id, NOW); // A is being seen
    const skipped = await repo.removeToken(a.id, NOW + 60_000, "no_show");
    expect(skipped).toMatchObject({ status: "no_show", completedAt: NOW + 60_000 });
    const st = Object.fromEntries((await repo.listTokens(SESSION.id)).map((t) => [t.tokenNo, t.status]));
    expect(st).toEqual({ 1: "no_show", 2: "serving", 3: "waiting" }); // B started, C untouched

    // a held patient can be skipped too, without starting anyone
    await repo.holdServing(SESSION.id, NOW); // B held, C serving
    expect((await repo.removeToken(b.id, NOW, "no_show"))?.status).toBe("no_show");
    expect((await repo.listTokens(SESSION.id)).find((t) => t.id === c.id)?.status).toBe("serving");

    // already finished tokens cannot be skipped again; a skipped token cannot be removed or put back
    expect(await repo.removeToken(a.id, NOW, "no_show")).toBeNull();
    expect(await repo.removeToken(a.id, NOW)).toBeNull();
    expect(await repo.putBackAtFront(a.id)).toBeNull();

    // listed with the consulted patients, as no shows
    await repo.callNext(SESSION.id, NOW + 120_000); // C done
    const rows = await repo.listConsulted(WED, WED);
    expect(rows.map((r) => `${r.token.tokenNo}:${r.token.status}`).sort()).toEqual(["1:no_show", "2:no_show", "3:done"]);
  });

  it("a patient who was skipped can book again", async () => {
    const p = await person();
    const first = await repo.issueToken(SESSION, p.id, NOW, allow);
    if (!first.ok) throw new Error("setup");
    await repo.removeToken(first.token.id, NOW, "no_show");
    expect(await repo.issueToken(SESSION, p.id, NOW, allow)).toMatchObject({ ok: true, existing: false, token: { tokenNo: 2 } });
  });

  it("hold with nobody serving does nothing; call next from an empty queue does nothing", async () => {
    expect(await repo.holdServing(SESSION.id, NOW)).toBeNull();
    expect(await repo.callNext(SESSION.id, NOW)).toBeNull();
  });

  it("changes the visit type and the patient's own status", async () => {
    const t = await book();
    expect((await repo.setVisitType(t.id, "Procedure"))?.visitType).toBe("Procedure");
    const left = await repo.setStatus(t.id, "left", NOW + 1000);
    expect(left).toMatchObject({ status: "left", completedAt: NOW + 1000 });
    const p = await person("Back Again");
    const x = await repo.issueToken(SESSION, p.id, NOW, allow);
    expect(x.ok).toBe(true);
  });

  it("a patient who left can book again and gets a new number", async () => {
    const p = await person();
    const first = await repo.issueToken(SESSION, p.id, NOW, allow);
    await repo.setStatus(first.ok ? first.token.id : "", "left", NOW);
    const second = await repo.issueToken(SESSION, p.id, NOW, allow);
    expect(second).toMatchObject({ ok: true, existing: false, token: { tokenNo: 2 } });
  });

  it("lists finished consultations by date range, newest first, with times", async () => {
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
    const today = await repo.listConsulted(WED, WED);
    expect(today).toHaveLength(1);
    expect(today[0]).toMatchObject({ visitDate: WED, slotIdx: 0, token: { status: "done", tokenNo: 1, calledAt: at("11:30"), completedAt: at("11:40") } });
    const week = await repo.listConsulted("2026-11-20", WED);
    expect(week.map((r) => r.visitDate)).toEqual([WED, "2026-11-25"]);
    expect(await repo.listConsulted("2026-10-01", "2026-10-31")).toEqual([]);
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
    await expect(pgDb.db.query("insert into tokens (session_id, token_no, patient_id, position) values ($1, 2, $2, 2)", [session.id, a.id])).rejects.toThrow(/one_active_token_per_patient/);
    await expect(pgDb.db.query("insert into tokens (session_id, token_no, patient_id, position, status) values ($1, 1, $2, 9, 'done')", [session.id, a.id])).rejects.toThrow(/tokens_session_id_token_no_key|duplicate/);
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

  it("keeps an audit trail of what happened to each token", async () => {
    const repo = pgDb.repo;
    const p = await repo.upsertByPhone("+919810000022", { fullName: "Audit" }, NOW);
    const r = await repo.issueToken(session, p.id, NOW, () => null);
    if (!r.ok) throw new Error("setup");
    await repo.callNext(session.id, NOW);
    await repo.setVisitType(r.token.id, "Follow-up");
    await repo.callNext(session.id, NOW);
    const rows = await pgDb.db.query<{ actor: string; action: string }>("select actor, action from token_events order by id");
    expect(rows.map((x) => `${x.actor}:${x.action}`)).toEqual(["patient:booked", "staff:called", "staff:visit_type", "staff:done"]);
  });

  it("the migrated database accepts no_show and still refuses made-up statuses", async () => {
    const repo = pgDb.repo;
    const a = await repo.upsertByPhone("+919810000044", { fullName: "Status" }, NOW);
    await repo.issueToken(session, a.id, NOW, () => null);
    await pgDb.db.query("update tokens set status = 'no_show'");
    await expect(pgDb.db.query("update tokens set status = 'gone'")).rejects.toThrow(/tokens_status_check|check constraint/);
  });

  it("deleting a patient removes their tokens", async () => {
    const repo = pgDb.repo;
    const p = await repo.upsertByPhone("+919810000033", { fullName: "Gone" }, NOW);
    await repo.issueToken(session, p.id, NOW, () => null);
    await pgDb.db.query("delete from patients where id = $1", [p.id]);
    expect(await pgDb.db.query("select 1 from tokens")).toHaveLength(0);
  });

  it("every table has row level security switched on", async () => {
    const rows = await pgDb.db.query<{ relname: string; relrowsecurity: boolean }>(
      "select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname",
    );
    expect(rows.map((r) => r.relname)).toEqual(["clinic_settings", "patients", "schedule_slots", "sessions", "token_events", "tokens"]);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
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
