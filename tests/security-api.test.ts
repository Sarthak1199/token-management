import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setRepository } from "@/lib/repo";
import { MemoryRepository } from "@/lib/repo/memory";
import { resetRateLimits } from "@/lib/server/ratelimit";
import { DEMO_STAFF, STAFF_COOKIE, makeSession } from "@/lib/server/staff-auth";
import { signRef } from "@/lib/server/tokenref";
import { createTestDatabase } from "./pg";

/**
 * Security tests for every API route. Routes are discovered from the file system, so a route added
 * later is covered automatically: anything under /api/staff must refuse anonymous callers.
 */
process.env.DATA_MODE = "memory";
process.env.DEMO_SAMPLE = "0";
process.env.RATE_LIMIT_MAX = "100000";
process.env.RATE_LIMIT_IP_MAX = "100000";
process.env.LOGIN_RATE_LIMIT = "100000";

type Handler = (req: Request) => Promise<Response>;
type RouteModule = Partial<Record<"GET" | "POST" | "PUT" | "DELETE" | "PATCH", Handler>>;

const modules = import.meta.glob("../src/app/api/**/route.ts", { eager: true }) as Record<string, RouteModule>;
const ROUTES = Object.entries(modules).map(([file, mod]) => ({
  path: file.replace("../src/app", "").replace("/route.ts", ""),
  methods: (["GET", "POST", "PUT", "DELETE", "PATCH"] as const).filter((m) => typeof mod[m] === "function").map((m) => [m, mod[m] as Handler] as const),
}));

const PUBLIC_PATHS = new Set(["/api/status", "/api/lookup", "/api/book", "/api/leave", "/api/health", "/api/staff/login", "/api/staff/logout"]);
const STAFF_ROUTES = ROUTES.filter((r) => r.path.startsWith("/api/staff") && !PUBLIC_PATHS.has(r.path));

const T = "2026-12-02T11:30";
const url = (p: string, q = "") => `http://x.test${p}?devNow=${T}${q}`;
const send = (h: Handler, method: string, p: string, o: { body?: unknown; raw?: string; headers?: Record<string, string>; cookie?: string; q?: string } = {}) =>
  h(
    new Request(url(p, o.q ?? ""), {
      method,
      headers: {
        host: "x.test",
        ...(o.body !== undefined || o.raw !== undefined ? { "content-type": "application/json" } : {}),
        ...(o.cookie ? { cookie: o.cookie } : {}),
        ...(o.headers ?? {}),
      },
      body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
    }),
  );

const handler = (path: string, method: string) => ROUTES.find((r) => r.path === path)!.methods.find(([m]) => m === method)![1];
const staffCookie = async () => {
  const res = await send(handler("/api/staff/login", "POST"), "POST", "/api/staff/login", { body: DEMO_STAFF });
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
};

let pgDb: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  pgDb = await createTestDatabase();
});
afterAll(() => pgDb.pg.close());
afterEach(() => vi.unstubAllEnvs());

describe("route inventory", () => {
  it("finds the routes we expect (a guard against the discovery silently finding nothing)", () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(17);
    expect(STAFF_ROUTES.length).toBeGreaterThanOrEqual(12);
    expect(STAFF_ROUTES.map((r) => r.path)).toEqual(expect.arrayContaining(["/api/staff/state", "/api/staff/queue/next", "/api/staff/queue/skip", "/api/staff/consulted", "/api/staff/qr"]));
  });
});

describe.each([["memory"], ["postgres"]] as const)("security on %s", (store) => {
  let cookie = "";
  beforeEach(async () => {
    if (store === "memory") setRepository(new MemoryRepository());
    else {
      await pgDb.reset();
      setRepository(pgDb.repo);
    }
    resetRateLimits();
    cookie = await staffCookie();
  });

  // ---------------- authentication ----------------

  describe("authentication: every staff route refuses anonymous callers", () => {
    const BAD_COOKIES: [string, () => string][] = [
      ["no cookie", () => ""],
      ["empty value", () => `${STAFF_COOKIE}=`],
      ["garbage", () => `${STAFF_COOKIE}=garbage`],
      ["right shape, wrong signature", () => `${STAFF_COOKIE}=${Date.now() + 1e9}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`],
      ["expired", () => `${STAFF_COOKIE}=${makeSession(Date.now() - 40 * 86_400_000).value}`],
      ["huge", () => `${STAFF_COOKIE}=${"9".repeat(5000)}.${"x".repeat(5000)}`],
      ["customer token cookie in its place", () => `${STAFF_COOKIE}=${signRef("t_1")}`],
    ];

    for (const route of STAFF_ROUTES) {
      for (const [method, h] of route.methods) {
        it(`${method} ${route.path}`, async () => {
          for (const [label, make] of BAD_COOKIES) {
            const res = await send(h, method, route.path, { cookie: make(), ...(method !== "GET" ? { body: {} } : {}) });
            expect(res.status, `${label}`).toBe(401);
          }
        });
      }
    }

    it("a staff cookie signed with a different secret is refused", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("STAFF_SESSION_SECRET", "secret-number-one-0123456789");
      vi.stubEnv("STAFF_USERNAME", "desk");
      vi.stubEnv("STAFF_PASSWORD", "long-enough-password");
      const forged = `${STAFF_COOKIE}=${makeSession().value}`;
      vi.stubEnv("STAFF_SESSION_SECRET", "secret-number-two-0123456789");
      const res = await send(handler("/api/staff/state", "GET"), "GET", "/api/staff/state", { cookie: forged });
      expect(res.status).toBe(401);
    });

    it("password guessing is limited per address, and spread-out guessing per login ID", async () => {
      vi.stubEnv("LOGIN_RATE_LIMIT", "5");
      vi.stubEnv("LOGIN_USER_RATE_LIMIT", "8");
      const login = handler("/api/staff/login", "POST");
      const guess = (ip: string, i: number, user = "target.user") => send(login, "POST", "/api/staff/login", { body: { username: user, password: `guess${i}` }, headers: { "x-real-ip": ip } });
      // one address: blocked after 5 failures
      const same: number[] = [];
      for (let i = 0; i < 8; i++) same.push((await guess("198.51.100.1", i)).status);
      expect(same).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
      // many addresses: blocked once the login ID has had 8 failures in total
      resetRateLimits();
      const spread: number[] = [];
      for (let i = 0; i < 12; i++) spread.push((await guess(`203.0.113.${i + 1}`, i)).status);
      expect(spread.slice(0, 8).every((c) => c === 401)).toBe(true);
      expect(spread.slice(8).every((c) => c === 429)).toBe(true);
    });

    it("a stranger's wrong guesses do not stop the real receptionist logging in from elsewhere", async () => {
      vi.stubEnv("LOGIN_RATE_LIMIT", "5");
      vi.stubEnv("LOGIN_USER_RATE_LIMIT", "40");
      const login = handler("/api/staff/login", "POST");
      for (let i = 0; i < 12; i++) await send(login, "POST", "/api/staff/login", { body: { username: DEMO_STAFF.username, password: `wrong${i}` }, headers: { "x-real-ip": "198.51.100.7" } });
      const blocked = await send(login, "POST", "/api/staff/login", { body: DEMO_STAFF, headers: { "x-real-ip": "198.51.100.7" } });
      expect(blocked.status).toBe(429); // the stranger's own address is blocked, even with the right password
      const real = await send(login, "POST", "/api/staff/login", { body: DEMO_STAFF, headers: { "x-real-ip": "203.0.113.50" } });
      expect(real.status).toBe(200); // the receptionist, elsewhere, is fine
    });
  });

  // ---------------- cross-site requests ----------------

  describe("cross-site request forgery: changes from another website are refused", () => {
    const changing = STAFF_ROUTES.flatMap((r) => r.methods.filter(([m]) => m !== "GET").map(([m, h]) => ({ path: r.path, method: m, h })));
    it("there are changing routes to test", () => expect(changing.length).toBeGreaterThanOrEqual(8));

    for (const { path, method, h } of changing) {
      it(`${method} ${path}`, async () => {
        for (const origin of ["https://evil.example", "http://x.test.evil.example", "null", "http://localhost:3000", "javascript:alert(1)", "http://x.test:81"]) {
          const res = await send(h, method, path, { cookie, body: {}, headers: { origin } });
          expect(res.status, origin).toBe(403);
        }
      });
    }

    it("login and logout are protected the same way", async () => {
      for (const p of ["/api/staff/login", "/api/staff/logout"]) {
        const res = await send(handler(p, "POST"), "POST", p, { body: DEMO_STAFF, headers: { origin: "https://evil.example" } });
        expect(res.status).toBe(403);
      }
    });
  });

  // ---------------- request bodies ----------------

  describe("request bodies", () => {
    const bodyRoutes = [
      ["/api/book", false],
      ["/api/lookup", false],
      ["/api/staff/queue/remove", true],
      ["/api/staff/system", true],
    ] as const;

    for (const [path, authed] of bodyRoutes) {
      it(`${path}: wrong content type, huge body, broken JSON`, async () => {
        const h = handler(path, "POST");
        const c = authed ? cookie : undefined;
        const text = await send(h, "POST", path, { cookie: c, raw: '{"phone":"9876543210"}', headers: { "content-type": "text/plain" } });
        expect(text.status).toBe(415);
        const huge = await send(h, "POST", path, { cookie: c, raw: JSON.stringify({ phone: "9".repeat(60_000) }) });
        expect(huge.status).toBe(413);
        const broken = await send(h, "POST", path, { cookie: c, raw: '{"phone": ' });
        expect(broken.status).toBe(400);
        const form = await send(h, "POST", path, { cookie: c, raw: "phone=1", headers: { "content-type": "application/x-www-form-urlencoded" } });
        expect(form.status).toBe(415);
      });
    }
  });

  // ---------------- injection ----------------

  describe("injection", () => {
    const PAYLOADS = [
      "'; DROP TABLE patients; --",
      "' OR '1'='1",
      "\" OR \"\"=\"",
      "'; UPDATE tokens SET status='done'; --",
      "1; SELECT pg_sleep(5)",
      "' UNION SELECT NULL,NULL,NULL--",
      "\\'; DELETE FROM tokens; --",
      "Robert'); DROP TABLE tokens;--",
      "$$; DROP SCHEMA public CASCADE; $$",
      "<script>alert(1)</script>",
      "<img src=x onerror=alert(1)>",
      "{{7*7}} ${7*7} #{7*7}",
      "../../../../etc/passwd",
      "%00%27%22",
    ];

    it("hostile text in every field is stored as plain text and harms nothing", async () => {
      const book = handler("/api/book", "POST");
      const names: string[] = [];
      let i = 0;
      for (const payload of PAYLOADS) {
        const name = `Ab ${payload}`.slice(0, 80);
        names.push(name);
        const res = await send(book, "POST", "/api/book", { body: { phone: `98${String(10000000 + ++i)}`, fullName: name, age: 30, gender: "Female" } });
        expect([200, 422]).toContain(res.status);
      }
      // hostile values where ids, dates and ranges are expected
      for (const payload of PAYLOADS) {
        for (const [p, m, b, q] of [
          ["/api/staff/queue/remove", "POST", { tokenId: payload }, ""],
          ["/api/staff/queue/skip", "POST", { tokenId: payload }, ""],
          ["/api/staff/queue/recall", "POST", { tokenId: payload }, ""],
          ["/api/staff/queue/visit-type", "POST", { tokenId: payload, visitType: payload }, ""],
          ["/api/staff/consulted", "GET", undefined, `&range=${encodeURIComponent(payload)}&from=${encodeURIComponent(payload)}&to=${encodeURIComponent(payload)}`],
          ["/api/staff/consulted", "GET", undefined, `&range=custom&from=${encodeURIComponent(payload)}&to=2026-12-02`],
          ["/api/status", "GET", undefined, `&x=${encodeURIComponent(payload)}`],
        ] as const) {
          const res = await send(handler(p, m), m, p, { cookie, body: b, q });
          expect(res.status, `${m} ${p} with ${payload}`).toBeLessThan(500);
        }
        const look = await send(handler("/api/lookup", "POST"), "POST", "/api/lookup", { body: { phone: payload } });
        expect(look.status).toBeLessThan(500);
        const hdr = await send(handler("/api/status", "GET"), "GET", "/api/status", { headers: { "x-token-ref": payload, cookie: `lg_token=${encodeURIComponent(payload)}` } });
        expect(hdr.status).toBe(200);
      }

      // the data is intact and the hostile names are exactly as typed
      const state = (await (await send(handler("/api/staff/state", "GET"), "GET", "/api/staff/state", { cookie })).json()).state;
      const stored = state.queue.map((r: { name: string }) => r.name);
      for (const n of names.filter((n) => n.length >= 2)) expect(stored).toContain(n);
      if (store === "postgres") {
        const tables = await pgDb.db.query<{ n: number }>("select count(*)::int as n from pg_tables where schemaname = 'public'");
        expect(tables[0].n).toBe(6);
        expect((await pgDb.db.query<{ n: number }>("select count(*)::int as n from schedule_slots"))[0].n).toBe(12);
        expect((await pgDb.db.query<{ n: number }>("select count(*)::int as n from tokens where status <> 'waiting'"))[0].n).toBe(0);
      }
    });
  });

  // ---------------- access to other people's data ----------------

  describe("one customer cannot touch another's token", () => {
    it("a forged or swapped token reference gives nothing, and leaving only affects your own token", async () => {
      const book = handler("/api/book", "POST");
      const a = await (await send(book, "POST", "/api/book", { body: { phone: "9811100001", fullName: "Alice Example" } })).json();
      const b = await (await send(book, "POST", "/api/book", { body: { phone: "9811100002", fullName: "Bob Example" } })).json();

      const status = handler("/api/status", "GET");
      const sa = await (await send(status, "GET", "/api/status", { headers: { "x-token-ref": a.ref } })).json();
      expect(sa.my.name).toBe("Alice Example");
      expect(JSON.stringify(sa)).not.toContain("Bob");

      // Alice's signature on Bob's id, or Bob's id with no signature
      const bobId = b.ref.slice(0, b.ref.lastIndexOf("."));
      const aliceSig = a.ref.slice(a.ref.lastIndexOf(".") + 1);
      for (const forged of [`${bobId}.${aliceSig}`, bobId, `${bobId}.`, `.${aliceSig}`, `${bobId}.${"A".repeat(43)}`]) {
        const r = await (await send(status, "GET", "/api/status", { headers: { "x-token-ref": forged } })).json();
        expect(r.my, forged).toBeNull();
        const leave = await send(handler("/api/leave", "POST"), "POST", "/api/leave", { headers: { "x-token-ref": forged } });
        expect(leave.status).toBe(404);
      }
      // Bob is still in the queue
      const sb = await (await send(status, "GET", "/api/status", { headers: { "x-token-ref": b.ref } })).json();
      expect(sb.my.name).toBe("Bob Example");
      // Alice leaving does not touch Bob
      await send(handler("/api/leave", "POST"), "POST", "/api/leave", { headers: { "x-token-ref": a.ref } });
      expect((await (await send(status, "GET", "/api/status", { headers: { "x-token-ref": b.ref } })).json()).my.name).toBe("Bob Example");
    });

    it("the public pages never carry anyone's name or number", async () => {
      const book = handler("/api/book", "POST");
      for (let i = 0; i < 6; i++) await send(book, "POST", "/api/book", { body: { phone: `98111${String(20000 + i)}`, fullName: `Secretperson${i} Lastname${i}` } });
      for (const [p, m, body] of [["/api/status", "GET", undefined], ["/api/lookup", "POST", { phone: "9811120000" }], ["/api/health", "GET", undefined]] as const) {
        const res = await send(handler(p, m), m, p, { body });
        const text = await res.text();
        expect(text, p).not.toMatch(/Secretperson|Lastname|98111200/);
      }
    });
  });

  // ---------------- abuse ----------------

  describe("abuse limits", () => {
    it("phone-number guessing on the lookup is limited per address", async () => {
      vi.stubEnv("RATE_LIMIT_IP_MAX", "10");
      const codes: number[] = [];
      for (let i = 0; i < 30; i++) codes.push((await send(handler("/api/lookup", "POST"), "POST", "/api/lookup", { body: { phone: `98765${String(10000 + i)}` }, headers: { "x-real-ip": "203.0.113.9" } })).status);
      expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
      expect(codes.indexOf(429)).toBeGreaterThanOrEqual(10);
    });

    it("one phone number cannot be used to flood bookings", async () => {
      vi.stubEnv("RATE_LIMIT_MAX", "3");
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await send(handler("/api/book", "POST"), "POST", "/api/book", { body: { phone: "9811133333", fullName: "Same Phone" }, headers: { "x-real-ip": `198.51.100.${i}` } })).status);
      expect(codes).toContain(429);
    });

    it("bots are turned away: filled hidden field, and a form filled in under 1.5 seconds", async () => {
      const book = handler("/api/book", "POST");
      expect((await send(book, "POST", "/api/book", { body: { phone: "9811144441", fullName: "Bot One", website: "http://spam.example" } })).status).toBe(400);
      expect((await send(book, "POST", "/api/book", { body: { phone: "9811144442", fullName: "Bot Two", elapsedMs: 100 } })).status).toBe(400);
    });
  });

  // ---------------- production behaviour ----------------

  describe("production settings", () => {
    it("the test-clock override is ignored", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("DATA_MODE", "supabase");
      const res = await send(handler("/api/status", "GET"), "GET", "/api/status");
      const d = await res.json();
      expect(Math.abs(d.serverNow - Date.now())).toBeLessThan(60_000); // the real clock, not 2 Dec 2026 11:30
    });

    it("cookies are Secure, HttpOnly and SameSite=Lax", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("DATA_MODE", "supabase");
      vi.stubEnv("TOKEN_COOKIE_SECRET", "token-secret-0123456789abcdef");
      vi.stubEnv("STAFF_SESSION_SECRET", "staff-secret-0123456789abcdef");
      vi.stubEnv("STAFF_USERNAME", "desk");
      vi.stubEnv("STAFF_PASSWORD", "a-long-staff-password");
      const login = await send(handler("/api/staff/login", "POST"), "POST", "/api/staff/login", { body: { username: "desk", password: "a-long-staff-password" } });
      expect(login.status).toBe(200);
      const c = login.headers.get("set-cookie") ?? "";
      expect(c).toMatch(/Secure/i);
      expect(c).toMatch(/HttpOnly/i);
      expect(c).toMatch(/SameSite=lax/i);
      // booking is closed at the real clock, so only the staff cookie is checked here; the customer
      // cookie uses the same settings in one helper and is covered by the unit test below
    });
  });
});
