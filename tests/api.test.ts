import { beforeEach, describe, expect, it } from "vitest";
import { GET as statusGET } from "@/app/api/status/route";
import { POST as bookPOST } from "@/app/api/book/route";
import { POST as leavePOST } from "@/app/api/leave/route";
import { POST as lookupPOST } from "@/app/api/lookup/route";
import { resetRateLimits } from "@/lib/server/ratelimit";

// Memory mode, with the real config/timings.json (Mon-Sat 11:00-13:30 and 16:00-19:30).
process.env.DATA_MODE = "memory";
process.env.RATE_LIMIT_MAX = "1000";
process.env.RATE_LIMIT_IP_MAX = "1000";

const OPEN = "2026-12-02T11:30"; // Wednesday, morning session, open
const url = (p: string, t = OPEN) => `http://x.test${p}?devNow=${t}`;
const post = (h: (r: Request) => Promise<Response>, p: string, body: unknown, t = OPEN, headers: Record<string, string> = {}) =>
  h(new Request(url(p, t), { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
const get = (t: string, headers: Record<string, string> = {}) => statusGET(new Request(url("/api/status", t), { headers }));
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];

let n = 0;
const fresh = () => ({ phone: `9${String(100000000 + ++n * 7919).slice(0, 9)}`, fullName: "Asha Verma", age: 31, gender: "Female" });

beforeEach(() => resetRateLimits());

describe("booking over HTTP", () => {
  it("new patient: token, httpOnly cookie, and the status shows only their token", async () => {
    const form = fresh();
    const res = await post(bookPOST, "/api/book", form);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    const body = await res.json();
    expect(body.status.my.tokenNo).toBeGreaterThan(0);

    const s = await (await get(OPEN, { cookie: cookieOf(res) })).json();
    expect(s.my.name).toBe("Asha Verma");
    expect(s.my.phone).toMatch(/^\+91 \d{5} \d{5}$/);
    // someone without the cookie sees no personal data
    const anon = await (await get(OPEN)).json();
    expect(anon.my).toBeNull();
    expect(JSON.stringify(anon)).not.toContain("Asha");
  });

  it("falls back to the header when the cookie is missing, and rejects a forged ref", async () => {
    const res = await post(bookPOST, "/api/book", fresh());
    const { ref } = await res.json();
    expect((await (await get(OPEN, { "x-token-ref": ref })).json()).my).not.toBeNull();
    expect((await (await get(OPEN, { "x-token-ref": ref.slice(0, -2) + "xx" })).json()).my).toBeNull();
  });

  it("returning patient needs only a phone and gets the same details", async () => {
    const form = fresh();
    const first = await (await post(bookPOST, "/api/book", form)).json();
    await post(leavePOST, "/api/leave", {}, OPEN, { "x-token-ref": first.ref });
    const look = await (await post(lookupPOST, "/api/lookup", { phone: `+91 ${form.phone}` })).json();
    expect(look).toEqual({ returning: true }); // says nothing about who they are
    const again = await post(bookPOST, "/api/book", { phone: form.phone });
    expect(again.status).toBe(200);
    expect((await again.json()).status.my.name).toBe("Asha Verma");
  });

  it("the same phone cannot get a second token while in the queue or being seen", async () => {
    const form = fresh();
    const a = await (await post(bookPOST, "/api/book", form)).json();
    const again = await post(bookPOST, "/api/book", { phone: form.phone });
    expect(again.status).toBe(409);
    const d = await again.json();
    expect(d.code).toBe("already_in_queue");
    expect(d.message).toBe("You're already in the queue or getting consulted right now.");
    // still exactly one token for them
    const s = await (await get(OPEN, { "x-token-ref": a.ref })).json();
    expect(s.my.tokenNo).toBe(a.status.my.tokenNo);
  });

  it("leave queue clears the cookie and frees the phone", async () => {
    const form = fresh();
    const res = await post(bookPOST, "/api/book", form);
    const leave = await post(leavePOST, "/api/leave", {}, OPEN, { cookie: cookieOf(res) });
    expect(leave.status).toBe(200);
    expect((await leave.json()).status.my).toBeNull();
    expect(leave.headers.get("set-cookie")).toMatch(/lg_token=;|Max-Age=0|Expires=/i);
    expect((await post(bookPOST, "/api/book", { phone: form.phone })).status).toBe(200);
  });

  it("leave without a token is a clean 404", async () => {
    expect((await post(leavePOST, "/api/leave", {})).status).toBe(404);
  });

  it("validation errors name the field", async () => {
    const r = await post(bookPOST, "/api/book", { phone: "9199999991", fullName: "", age: "", gender: "" });
    expect(r.status).toBe(422);
    const d = await r.json();
    expect(Object.keys(d.fields)).toEqual(["fullName"]); // age and gender are optional
    expect((await post(bookPOST, "/api/book", { phone: "12345" })).status).toBe(400);
    expect((await post(bookPOST, "/api/book", "not json at all")).status).toBe(400);
    expect((await post(lookupPOST, "/api/lookup", { phone: "abc" })).status).toBe(400);
  });

  it("junk input cannot break the server", async () => {
    for (const body of [null, [], { phone: 5 }, { phone: "9199999992", fullName: "x".repeat(500), age: 30, gender: "Female" }, { phone: "9199999993", fullName: "<script>alert(1)</script>", age: "30abc", gender: "Female" }]) {
      const r = await post(bookPOST, "/api/book", body);
      expect([200, 400, 422]).toContain(r.status);
    }
  });
});

describe("states over HTTP", () => {
  const cases: [string, string, boolean][] = [
    ["2026-12-02T09:59", "before_window", false],
    ["2026-12-02T10:00", "early_booking", true],
    ["2026-12-02T11:00", "open", true],
    ["2026-12-02T12:29", "open", true],
    ["2026-12-02T12:30", "bookings_stopped", false],
    ["2026-12-02T13:30", "bookings_stopped", false], // morning queue (demo patients) is still waiting, so the session stays running
    ["2026-12-02T15:00", "early_booking", true],
    ["2026-12-02T18:30", "bookings_stopped", false],
    ["2026-12-06T12:00", "day_closed", false], // Sunday
  ];
  it.each(cases)("%s is %s", async (t, state, canBook) => {
    const s = await (await get(t)).json();
    expect(s.state).toBe(state);
    expect(s.canBook).toBe(canBook);
  });

  it("booking is rejected by the server outside the window, with a friendly message", async () => {
    for (const [t, code] of [["2026-12-02T09:00", "before_window"], ["2026-12-02T12:45", "bookings_stopped"], ["2026-12-06T12:00", "day_closed"]]) {
      const r = await post(bookPOST, "/api/book", fresh(), t);
      expect(r.status).toBe(409);
      const d = await r.json();
      expect(d.code).toBe(code);
      expect(d.message.length).toBeGreaterThan(5);
    }
  });

  it("many bookings never close the window", async () => {
    let ok = 0;
    for (let i = 0; i < 100; i++) if ((await post(bookPOST, "/api/book", fresh(), "2026-12-02T12:29")).status === 200) ok++;
    expect(ok).toBe(100);
  });

  it("tells customers when the clinic opens next, all day and all week", async () => {
    const at15 = await (await get("2026-12-02T14:30")).json(); // between sessions
    expect(at15.nextOpensAt).toBe(Date.parse("2026-12-02T16:00:00+05:30"));
    expect(at15.nextBookingAt).toBe(Date.parse("2026-12-02T15:00:00+05:30"));
    const sun = await (await get("2026-12-06T12:00")).json();
    expect(sun.state).toBe("day_closed");
    expect(sun.nextOpensAt).toBe(Date.parse("2026-12-07T11:00:00+05:30")); // Monday morning
    const night = await (await get("2026-12-05T21:00")).json(); // Saturday night
    expect(night.nextOpensAt).toBe(Date.parse("2026-12-07T11:00:00+05:30"));
  });

  it("status is small and never leaks other patients", async () => {
    const text = JSON.stringify(await (await get(OPEN)).json());
    expect(text.length).toBeLessThan(6000);
    for (const sample of ["Aarav", "Sneha", "Rohan", "Anita", "Vikram", "70000000"]) expect(text).not.toContain(sample);
  });
});
