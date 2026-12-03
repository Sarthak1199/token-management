import jsQR from "jsqr";
import { PNG } from "pngjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as statusGET } from "@/app/api/status/route";
import { POST as bookPOST } from "@/app/api/book/route";
import { POST as loginPOST } from "@/app/api/staff/login/route";
import { POST as logoutPOST } from "@/app/api/staff/logout/route";
import { GET as stateGET } from "@/app/api/staff/state/route";
import { POST as nextPOST } from "@/app/api/staff/queue/next/route";
import { POST as holdPOST } from "@/app/api/staff/queue/hold/route";
import { POST as recallPOST } from "@/app/api/staff/queue/recall/route";
import { POST as removePOST } from "@/app/api/staff/queue/remove/route";
import { POST as skipPOST } from "@/app/api/staff/queue/skip/route";
import { POST as typePOST } from "@/app/api/staff/queue/visit-type/route";
import { POST as systemPOST } from "@/app/api/staff/system/route";
import { PUT as settingsPUT } from "@/app/api/staff/settings/route";
import { PUT as schedulePUT } from "@/app/api/staff/schedule/route";
import { GET as qrGET } from "@/app/api/staff/qr/route";
import { GET as consultedGET } from "@/app/api/staff/consulted/route";
import { setRepository } from "@/lib/repo";
import { MemoryRepository } from "@/lib/repo/memory";
import { createTestDatabase } from "./pg";
import { resetRateLimits } from "@/lib/server/ratelimit";
import { DEMO_STAFF } from "@/lib/server/staff-auth";

process.env.DATA_MODE = "memory";
process.env.DEMO_SAMPLE = "0"; // start with an empty queue
process.env.RATE_LIMIT_MAX = "1000";
process.env.RATE_LIMIT_IP_MAX = "1000";
process.env.NEXT_PUBLIC_SITE_URL = "https://token.example.com";

const T = "2026-12-02T11:30"; // Wednesday, morning session open
type H = (r: Request) => Promise<Response>;
const u = (p: string, t = T) => `http://x.test${p}${p.includes("?") ? "&" : "?"}devNow=${t}`;
const call = (h: H, method: string, p: string, o: { body?: unknown; cookie?: string; t?: string; headers?: Record<string, string> } = {}) =>
  h(new Request(u(p, o.t ?? T), {
    method,
    headers: { host: "x.test", ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.headers ?? {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  }));

let cookie = "";
let n = 0;
const phone = () => `9${String(200000000 + ++n * 7919).slice(0, 9)}`;
async function login() {
  const res = await call(loginPOST, "POST", "/api/staff/login", { body: DEMO_STAFF });
  expect(res.status).toBe(200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}
const staff = async (h: H, method: string, p: string, body?: unknown, t?: string) => {
  const res = await call(h, method, p, { body, cookie, t });
  return { status: res.status, data: await res.json() };
};
const state = async (t?: string) => (await staff(stateGET, "GET", "/api/staff/state", undefined, t)).data.state;
async function book(name: string, t = T) {
  const res = await call(bookPOST, "POST", "/api/book", { body: { phone: phone(), fullName: name, age: 40, gender: "Male" }, t });
  expect(res.status).toBe(200);
  const d = await res.json();
  return { ref: d.ref as string, tokenNo: d.status.my.tokenNo as number };
}
const pub = async (ref?: string, t = T) => (await (await call(statusGET, "GET", "/api/status", { t, headers: ref ? { "x-token-ref": ref } : {} })).json());

// The whole staff API runs twice: on the in-memory demo store and on a real Postgres engine.
let pgDb: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  pgDb = await createTestDatabase();
});
afterAll(async () => {
  await pgDb.pg.close();
});

describe.each([["memory"], ["postgres"]] as const)("reception and customer APIs on %s", (store) => {
beforeEach(async () => {
  if (store === "memory") setRepository(new MemoryRepository());
  else {
    await pgDb.reset();
    setRepository(pgDb.repo);
  }
  resetRateLimits();
  cookie = await login();
});

describe("staff login and protection", () => {
  it("everything is locked without a login", async () => {
    for (const [h, m, p] of [[stateGET, "GET", "/api/staff/state"], [nextPOST, "POST", "/api/staff/queue/next"], [holdPOST, "POST", "/api/staff/queue/hold"], [systemPOST, "POST", "/api/staff/system"], [settingsPUT, "PUT", "/api/staff/settings"], [schedulePUT, "PUT", "/api/staff/schedule"], [qrGET, "GET", "/api/staff/qr"], [consultedGET, "GET", "/api/staff/consulted"]] as [H, string, string][]) {
      const res = await call(h, m, p, { body: m === "GET" ? undefined : {} });
      expect(res.status, p).toBe(401);
    }
  });

  it("wrong password and unknown ID are refused with one message", async () => {
    const a = await call(loginPOST, "POST", "/api/staff/login", { body: { username: DEMO_STAFF.username, password: "nope" } });
    const b = await call(loginPOST, "POST", "/api/staff/login", { body: { username: "someone", password: DEMO_STAFF.password } });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect((await a.json()).message).toBe((await b.json()).message);
  });

  it("login ID is not case sensitive; cookie is httpOnly, lax and lasts 30 days", async () => {
    const res = await call(loginPOST, "POST", "/api/staff/login", { body: { username: "Lipy.Reception", password: DEMO_STAFF.password } });
    expect(res.status).toBe(200);
    const c = res.headers.get("set-cookie")!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=lax/i);
    expect(c).toMatch(/Max-Age=2592000/);
  });

  it("guessing is slowed down", async () => {
    process.env.LOGIN_RATE_LIMIT = "3";
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await call(loginPOST, "POST", "/api/staff/login", { body: { username: DEMO_STAFF.username, password: `bad${i}` } })).status);
    delete process.env.LOGIN_RATE_LIMIT;
    expect(codes).toEqual([401, 401, 401, 429, 429]); // only failed attempts count; the good login in beforeEach did not
  });

  it("a forged or expired cookie does not work", async () => {
    expect((await call(stateGET, "GET", "/api/staff/state", { cookie: "lg_staff=9999999999999.forged" })).status).toBe(401);
    expect((await call(stateGET, "GET", "/api/staff/state", { cookie: "lg_staff=1.abc" })).status).toBe(401);
  });

  it("blocks changes that come from another website", async () => {
    const res = await call(systemPOST, "POST", "/api/staff/system", { body: { on: false }, cookie, headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    expect((await state()).systemOn).toBe(true);
  });

  it("logout clears the cookie", async () => {
    const res = await call(logoutPOST, "POST", "/api/staff/logout", { cookie });
    expect(res.headers.get("set-cookie")).toMatch(/lg_staff=;|Max-Age=0|Expires=/i);
  });
});

describe("queue actions change what customers see", () => {
  it("call next, hold, put back, visit type and remove", async () => {
    const a = await book("Asha Verma");
    const b = await book("Bharat Singh");
    const c = await book("Chitra Rao");

    // Staff sees full details; the customer page never does
    let st = await state();
    expect(st.queue.map((r: { name: string }) => r.name)).toEqual(["Asha Verma", "Bharat Singh", "Chitra Rao"]);
    expect(st.queue[0].patientCode).toMatch(/^LG-\d{5}$/);
    expect(st.queue[0].age).toBe(40);
    expect(JSON.stringify(await pub())).not.toContain("Bharat");

    // nobody serving yet: customers see "None"
    expect((await pub(a.ref)).nowServing).toBeNull();

    // Call next starts the session
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    expect((await pub(a.ref)).nowServing).toBe(a.tokenNo);
    expect((await pub(a.ref)).my.stage).toBe("turn");
    expect((await pub(c.ref)).my.ahead).toBe(1);

    // Hold: patient sees "on hold", next patient is served
    await staff(holdPOST, "POST", "/api/staff/queue/hold");
    expect((await pub(a.ref)).my.stage).toBe("held");
    expect((await pub(b.ref)).my.stage).toBe("turn");
    st = await state();
    expect(st.summary.held).toBe(1);
    expect(st.queue[0].status).toBe("held");

    // Put back at front: waiting again, ahead of Chitra
    const aId = st.queue[0].tokenId;
    await staff(recallPOST, "POST", "/api/staff/queue/recall", { tokenId: aId });
    expect((await pub(a.ref)).my.stage).toMatch(/waiting|near|almost/);
    expect((await pub(a.ref)).my.ahead).toBe(0);
    expect((await pub(c.ref)).my.ahead).toBe(1);

    // Visit type changes the wait estimate
    const before = (await pub(c.ref)).my.waitMin;
    await staff(typePOST, "POST", "/api/staff/queue/visit-type", { tokenId: aId, visitType: "Procedure" });
    expect((await pub(c.ref)).my.waitMin).toBeGreaterThan(before);

    // Remove: customer's token disappears and they can book again
    const rm = await staff(removePOST, "POST", "/api/staff/queue/remove", { tokenId: aId });
    expect(rm.status).toBe(200);
    expect((await pub(a.ref)).my).toBeNull();

    // Done, call next until empty
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    expect((await pub(c.ref)).my.stage).toBe("turn");
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    expect((await pub(c.ref)).my.stage).toBe("done");
    expect((await pub()).nowServing).toBeNull();
    expect((await state()).summary.seen).toBe(2);
  });

  it("only one patient is served at a time; hold with nobody serving is a clean error", async () => {
    await book("One");
    await book("Two");
    const hold = await staff(holdPOST, "POST", "/api/staff/queue/hold");
    expect(hold.status).toBe(409);
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    const st = await state();
    expect(st.serving.name).toBe("Two");
    expect(st.queue).toHaveLength(0);
  });

  it("removing the patient being served starts the next one; removing a waiting patient before opening does not start the session", async () => {
    const early = "2026-12-02T10:30";
    const a = await book("Early One", early);
    await book("Early Two", early);
    const st0 = await state(early);
    await staff(removePOST, "POST", "/api/staff/queue/remove", { tokenId: st0.queue[1].tokenId }, early);
    expect((await state(early)).serving).toBeNull(); // still not started
    await staff(nextPOST, "POST", "/api/staff/queue/next", undefined, early);
    expect((await pub(a.ref, early)).my.stage).toBe("turn");
  });

  it("cannot touch a token that is not in today's queue; bad input is a friendly error", async () => {
    expect((await staff(removePOST, "POST", "/api/staff/queue/remove", { tokenId: "nope" })).status).toBe(404);
    expect((await staff(removePOST, "POST", "/api/staff/queue/remove", {})).status).toBe(422);
    expect((await staff(typePOST, "POST", "/api/staff/queue/visit-type", { tokenId: "x", visitType: "Spa" })).status).toBe(422);
    expect((await staff(recallPOST, "POST", "/api/staff/queue/recall", { tokenId: "nope" })).status).toBe(404);
  });

  it("with no session running, queue actions say so", async () => {
    const r = await staff(nextPOST, "POST", "/api/staff/queue/next", undefined, "2026-12-06T12:00");
    expect(r.status).toBe(409);
    expect(r.data.code).toBe("no_session");
  });
});

describe("skip this token (no show)", () => {
  it("skips the patient being seen: next one starts, customer is told, listed as a no show", async () => {
    const a = await book("Did Not Come");
    const b = await book("Next Patient");
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    const st = await state();
    expect(st.serving.name).toBe("Did Not Come");

    const r = await staff(skipPOST, "POST", "/api/staff/queue/skip", { tokenId: st.serving.tokenId });
    expect(r.status).toBe(200);
    const after = await state();
    expect(after.serving.name).toBe("Next Patient"); // called automatically
    expect(after.summary.seen).toBe(0); // a no-show is not a patient attended

    // the customer sees that their token was skipped, and the owner of the next token is up
    const mine = (await pub(a.ref)).my;
    expect(mine.stage).toBe("skipped");
    expect(mine.status).toBe("no_show");
    expect((await pub(b.ref)).my.stage).toBe("turn");

    // listed with the consulted patients, marked as a no show
    const list = (await (await call(consultedGET, "GET", "/api/staff/consulted", { cookie })).json()).consulted;
    expect(list.rows.map((x: { name: string; outcome: string }) => `${x.name}:${x.outcome}`)).toEqual(["Did Not Come:no_show"]);
  });

  it("skips a held patient without calling anyone", async () => {
    await book("One");
    const two = await book("Two");
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    await staff(holdPOST, "POST", "/api/staff/queue/hold"); // One held, Two serving
    const held = (await state()).queue.find((r: { status: string }) => r.status === "held");
    expect((await staff(skipPOST, "POST", "/api/staff/queue/skip", { tokenId: held.tokenId })).status).toBe(200);
    expect((await state()).serving.name).toBe("Two");
    expect((await pub(two.ref)).my.stage).toBe("turn");
  });

  it("a second press for the same token is refused, so nobody else is skipped", async () => {
    await book("Patient Aa");
    await book("Patient Bb");
    await book("Patient Cc");
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    const id = (await state()).serving.tokenId;
    const [x, y] = await Promise.all([
      staff(skipPOST, "POST", "/api/staff/queue/skip", { tokenId: id }),
      staff(skipPOST, "POST", "/api/staff/queue/skip", { tokenId: id }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const st = await state();
    expect(st.serving.name).toBe("Patient Bb");
    expect(st.queue.map((r: { name: string }) => r.name)).toEqual(["Patient Cc"]);
  });

  it("only works on tokens in today's queue, needs a login, and rejects junk", async () => {
    expect((await staff(skipPOST, "POST", "/api/staff/queue/skip", { tokenId: "nope" })).status).toBe(404);
    expect((await staff(skipPOST, "POST", "/api/staff/queue/skip", {})).status).toBe(422);
    expect((await call(skipPOST, "POST", "/api/staff/queue/skip", { body: { tokenId: "x" } })).status).toBe(401);
    const t = await book("Finished");
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    await staff(nextPOST, "POST", "/api/staff/queue/next"); // done
    const done = await staff(skipPOST, "POST", "/api/staff/queue/skip", { tokenId: (await pub(t.ref)).my.ref && (await (await call(consultedGET, "GET", "/api/staff/consulted", { cookie })).json()).consulted.rows[0].tokenId });
    expect(done.status).toBe(409); // already consulted
  });
});

describe("long queues", () => {
  it("the reception queue lists everyone waiting, in token order, so the screen can page through it", async () => {
    for (let i = 1; i <= 25; i++) await book(`Patient ${String(i).padStart(2, "0")}`);
    const st = await state();
    expect(st.queue).toHaveLength(25);
    expect(st.queue.map((r: { tokenNo: number }) => r.tokenNo)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(st.summary.waiting).toBe(25);
  });
});

describe("stale actions are refused", () => {
  it("a second 'Done, call next' for the same patient does not skip anyone", async () => {
    await book("First");
    await book("Second");
    await book("Third");
    await staff(nextPOST, "POST", "/api/staff/queue/next", { servingId: null }); // First starts
    const st = await state();
    const firstId = st.serving.tokenId;

    const a = await staff(nextPOST, "POST", "/api/staff/queue/next", { servingId: firstId }); // device A: Done, call next
    expect(a.status).toBe(200);
    const b = await staff(nextPOST, "POST", "/api/staff/queue/next", { servingId: firstId }); // device B, same screen state
    expect(b.status).toBe(409);
    expect(b.data.code).toBe("stale");
    expect((await state()).serving.name).toBe("Second"); // Second is still being seen
    expect((await state()).summary.seen).toBe(1);

    // hold is guarded the same way
    expect((await staff(holdPOST, "POST", "/api/staff/queue/hold", { servingId: firstId })).status).toBe(409);
    expect((await staff(holdPOST, "POST", "/api/staff/queue/hold", { servingId: (await state()).serving.tokenId })).status).toBe(200);
  });

  it("without servingId the old behaviour still works", async () => {
    await book("Solo");
    expect((await staff(nextPOST, "POST", "/api/staff/queue/next")).status).toBe(200);
  });
});

describe("token system switch", () => {
  it("off pauses new tokens for everyone and keeps existing places; on resumes", async () => {
    const a = await book("Keeps Place");
    const off = await staff(systemPOST, "POST", "/api/staff/system", { on: false });
    expect(off.data.state.state).toBe("paused");
    expect((await pub()).state).toBe("paused");
    const res = await call(bookPOST, "POST", "/api/book", { body: { phone: phone(), fullName: "Late Comer" } });
    expect(res.status).toBe(409);
    const refused = await res.json();
    expect(refused.code).toBe("paused");
    expect((await pub(a.ref)).my.tokenNo).toBe(a.tokenNo);
    expect(refused.message).toBe("The doctor is not seeing more patients currently. Please reach out to the reception or call 9811728073 for more details.");
    await staff(systemPOST, "POST", "/api/staff/system", { on: true });
    expect((await pub()).state).toBe("open");
  });
});

describe("settings and opening times", () => {
  it("booking window changes show on the customer page", async () => {
    await staff(settingsPUT, "PUT", "/api/staff/settings", { bookingOpenLeadMin: 30, bookingStopLeadMin: 15 });
    const p = await pub();
    expect([p.leadOpenMin, p.leadStopMin]).toEqual([30, 15]);
    expect((await pub(undefined, "2026-12-02T10:29")).state).toBe("before_window");
    expect((await pub(undefined, "2026-12-02T10:30")).state).toBe("early_booking");
    await staff(settingsPUT, "PUT", "/api/staff/settings", { bookingOpenLeadMin: 60, bookingStopLeadMin: 60 });
  });

  it("rejects values that are not in the list", async () => {
    expect((await staff(settingsPUT, "PUT", "/api/staff/settings", { bookingOpenLeadMin: 50 })).status).toBe(422);
    expect((await staff(settingsPUT, "PUT", "/api/staff/settings", {})).status).toBe(422);
  });

  it("edits a day, shows on the customer page, and validates", async () => {
    const full = (await state()).schedule as { day: number; rows: { opens: string; closes: string }[] }[];
    const edited = full.map((d) => (d.day === 6 ? { ...d, rows: [{ opens: "10:00", closes: "13:00" }] } : d));
    const ok = await staff(schedulePUT, "PUT", "/api/staff/schedule", { days: edited });
    expect(ok.status).toBe(200);
    expect((await pub()).timings[6].rows).toEqual([expect.objectContaining({ opens: "10:00", closes: "13:00" })]);
    // Sunday now has hours, so Sunday 12:00 is open for bookings
    expect((await pub(undefined, "2026-12-06T10:30")).state).toBe("open");

    const bad = (rows: unknown) => staff(schedulePUT, "PUT", "/api/staff/schedule", { days: [{ day: 0, rows }] });
    expect((await bad([{ opens: "14:00", closes: "10:00" }])).status).toBe(400);
    expect((await bad([{ opens: "10:00", closes: "14:00" }, { opens: "13:00", closes: "18:00" }])).status).toBe(400);
    expect((await bad([{ opens: "9:00", closes: "10:00" }])).status).toBe(422);
    expect((await bad([{ opens: "08:00", closes: "09:00" }, { opens: "10:00", closes: "11:00" }, { opens: "12:00", closes: "13:00" }])).status).toBe(422);
    // restore
    await staff(schedulePUT, "PUT", "/api/staff/schedule", { days: full });
  });
});

describe("finishing the queue after closing time", () => {
  it("the session stays running while patients wait, then closes by itself", async () => {
    const last = "2026-12-02T12:25";
    const a = await book("Late One", last);
    await book("Late Two", last);
    const after = "2026-12-02T13:45"; // morning session closed at 13:30
    expect((await pub(a.ref, after)).state).toBe("bookings_stopped");
    expect((await pub(a.ref, after)).my).not.toBeNull();
    const st = await state(after);
    expect(st.active).toBe(true);
    await staff(nextPOST, "POST", "/api/staff/queue/next", undefined, after);
    await staff(nextPOST, "POST", "/api/staff/queue/next", undefined, after);
    await staff(nextPOST, "POST", "/api/staff/queue/next", undefined, after); // finishes the last patient
    // queue is empty, so the session is over: next window is this afternoon
    expect((await pub(undefined, after)).state).toBe("before_window");
    expect((await pub(undefined, "2026-12-02T20:00")).state).toBe("day_closed");
  });
});

describe("clinic QR", () => {
  it("PNG decodes to the customer link", async () => {
    const res = await call(qrGET, "GET", "/api/staff/qr?format=png", { cookie });
    expect(res.headers.get("content-type")).toBe("image/png");
    const png = PNG.sync.read(Buffer.from(await res.arrayBuffer()));
    const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
    expect(decoded?.data).toBe("https://token.example.com");
  });

  it("SVG downloads as a file", async () => {
    const res = await call(qrGET, "GET", "/api/staff/qr?format=svg&download=1", { cookie });
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename=".*\.svg"/);
    expect(await res.text()).toContain("<svg");
  });
});

describe("consulted patients", () => {
  const finishOne = async (name: string, day: string) => {
    const t = `${day}T11:30`;
    await book(name, t);
    await staff(nextPOST, "POST", "/api/staff/queue/next", undefined, t); // starts them
    await staff(nextPOST, "POST", "/api/staff/queue/next", undefined, t); // done
  };
  const consulted = async (q: string) => {
    const res = await call(consultedGET, "GET", `/api/staff/consulted${q}`, { cookie });
    return { status: res.status, data: await res.json() };
  };

  it("today by default; 7 and 30 day ranges and custom dates include the right days", async () => {
    await finishOne("Today Patient", "2026-12-02"); // Wed
    await finishOne("Last Week Patient", "2026-11-26"); // 6 days ago: inside 7 days
    await finishOne("Old Patient", "2026-11-25"); // 7 days ago: only inside 30 days
    await finishOne("Month Ago Patient", "2026-11-03"); // 29 days ago: inside 30 days

    const names = async (q: string) => (await consulted(q)).data.consulted.rows.map((r: { name: string }) => r.name);
    expect(await names("")).toEqual(["Today Patient"]); // default is today
    expect(await names("?range=today")).toEqual(["Today Patient"]);
    expect((await names("?range=7d")).sort()).toEqual(["Last Week Patient", "Today Patient"]);
    expect((await names("?range=30d")).sort()).toEqual(["Last Week Patient", "Month Ago Patient", "Old Patient", "Today Patient"]);
    expect(await names("?range=custom&from=2026-11-25&to=2026-11-25")).toEqual(["Old Patient"]);
    expect((await names("?range=custom&from=2026-11-01&to=2026-11-30")).sort()).toEqual(["Last Week Patient", "Month Ago Patient", "Old Patient"]);
  });

  it("rows carry the same details as the queue plus the consultation times", async () => {
    await finishOne("Detail Patient", "2026-12-02");
    const { data } = await consulted("");
    const r = data.consulted.rows[0];
    expect(r).toMatchObject({ name: "Detail Patient", age: 40, gender: "Male", visitType: "Consult" });
    expect(r.patientCode).toMatch(/^LG-\d{5}$/);
    expect(r.phone).toMatch(/^\+91 \d{5} \d{5}$/);
    expect(r.completedAt).toBeGreaterThanOrEqual(r.calledAt);
    expect(r.issuedAt).toBeLessThanOrEqual(r.calledAt);
    expect(data.consulted.total).toBe(1);
  });

  it("people still waiting, serving, held or removed are not listed", async () => {
    const a = await book("Serving Now");
    await book("Waiting");
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    expect((await consulted("")).data.consulted.rows).toHaveLength(0);
    await staff(nextPOST, "POST", "/api/staff/queue/next");
    expect((await consulted("")).data.consulted.rows.map((r: { name: string }) => r.name)).toEqual(["Serving Now"]);
    void a;
  });

  it("validates custom dates", async () => {
    for (const q of ["?range=custom", "?range=custom&from=2026-12-03&to=2026-12-02", "?range=custom&from=2024-01-01&to=2026-12-02", "?range=custom&from=yesterday&to=today", "?range=forever"]) {
      expect((await consulted(q)).status, q).toBe(422);
    }
  });
});

});
