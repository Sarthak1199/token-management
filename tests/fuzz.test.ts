import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setRepository } from "@/lib/repo";
import { MemoryRepository } from "@/lib/repo/memory";
import { resetRateLimits } from "@/lib/server/ratelimit";
import { DEMO_STAFF } from "@/lib/server/staff-auth";
import { createTestDatabase } from "./pg";

/**
 * Fuzzing: thousands of random, malformed and hostile requests at every route. Whatever is sent,
 * the app must answer with an ordinary client error or success, never crash (a thrown error is a
 * 500), and never leak internals (stack traces, SQL, file paths).
 * A fixed seed makes any failure repeatable.
 */
process.env.DATA_MODE = "memory";
process.env.DEMO_SAMPLE = "0";
process.env.RATE_LIMIT_MAX = "1000000";
process.env.RATE_LIMIT_IP_MAX = "1000000";
process.env.LOGIN_RATE_LIMIT = "1000000";

type Handler = (req: Request) => Promise<Response>;
type RouteModule = Partial<Record<"GET" | "POST" | "PUT", Handler>>;
const modules = import.meta.glob("../src/app/api/**/route.ts", { eager: true }) as Record<string, RouteModule>;
const ROUTES = Object.entries(modules).flatMap(([file, mod]) =>
  (["GET", "POST", "PUT"] as const).filter((m) => typeof mod[m] === "function").map((m) => ({ method: m, path: file.replace("../src/app", "").replace("/route.ts", ""), h: mod[m] as Handler })),
);

// ---- seeded random ----
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NASTY = [
  "", " ", "\u0000", "a\u0000b", "\u0000\u0000\u0000", "\u001f", "\u007f", "\ud800", "‮", "﻿", "\n\r\n", "\t",
  "'; DROP TABLE patients;--", "\" OR 1=1 --", "' UNION SELECT 1--", "$1", "$$", "\\", "\\u0000", "%", "%00", "%s%s%s%s", "{}", "[]", "null", "undefined", "NaN", "Infinity", "-0", "true",
  "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "javascript:alert(1)", "${7*7}", "{{7*7}}", "{{constructor.constructor('return 1')()}}",
  "../../etc/passwd", "..\\..\\windows", "file:///etc/passwd", "http://169.254.169.254/", "__proto__", "constructor", "prototype", "toString",
  "😀".repeat(40), "é".repeat(100), "漢字".repeat(60), "a".repeat(300), "9".repeat(400), "1e309", "-1", "0", "2147483648", "9223372036854775808", "0x10", "1.5", "00", "+91", "+919811728073", "9811728073", "98117 28073",
  "Female", "Male", "Other", "Prefer not to say", "Consult", "Follow-up", "Procedure", "today", "7d", "30d", "custom", "png", "svg", "2026-12-02", "2026-02-30", "0000-00-00", "2026-13-45", "99999-01-01",
  "00000000-0000-0000-0000-000000000000", "11111111-1111-1111-1111-111111111111", "t_1", "p_1",
];

function value(r: () => number, depth = 0): unknown {
  const k = Math.floor(r() * 12);
  if (k === 0) return null;
  if (k === 1) return r() < 0.5;
  if (k === 2) return Math.floor((r() - 0.5) * 2 ** (1 + Math.floor(r() * 62)));
  if (k === 3) return (r() - 0.5) * 1e10;
  if (k === 4 && depth < 3) return Array.from({ length: Math.floor(r() * 5) }, () => value(r, depth + 1));
  if (k === 5 && depth < 3) return Object.fromEntries(Array.from({ length: Math.floor(r() * 5) }, () => [NASTY[Math.floor(r() * NASTY.length)], value(r, depth + 1)]));
  if (k === 6) return "x".repeat(Math.floor(r() * 12_000));
  return NASTY[Math.floor(r() * NASTY.length)];
}

const KEYS = ["phone", "fullName", "age", "gender", "marketingConsent", "website", "elapsedMs", "tokenId", "visitType", "servingId", "on", "username", "password", "bookingOpenLeadMin", "bookingStopLeadMin", "days", "day", "rows", "opens", "closes"];

function body(r: () => number): unknown {
  const shape = r();
  if (shape < 0.15) return value(r); // anything at all
  if (shape < 0.3) return {}; // nothing
  const o: Record<string, unknown> = {};
  for (let i = 0, n = 1 + Math.floor(r() * 6); i < n; i++) o[KEYS[Math.floor(r() * KEYS.length)]] = r() < 0.5 ? NASTY[Math.floor(r() * NASTY.length)] : value(r);
  if (r() < 0.4) o.phone = ["9811" + String(Math.floor(r() * 1e6)).padStart(6, "0"), "98117 28073", "+91 9811728073"][Math.floor(r() * 3)];
  if (r() < 0.3) o.days = [{ day: Math.floor(r() * 8) - 1, rows: [{ opens: NASTY[Math.floor(r() * NASTY.length)], closes: value(r) }] }];
  return o;
}

/** encodeURIComponent throws on a lone surrogate; real clients would send the replacement character. */
const enc = (v: string) => {
  try {
    return encodeURIComponent(v);
  } catch {
    return "%EF%BF%BD";
  }
};

function query(r: () => number): string {
  const parts = ["range", "from", "to", "format", "download", "x", "devNow"].filter(() => r() < 0.5).map((k) => `${k}=${enc(String(NASTY[Math.floor(r() * NASTY.length)]))}`);
  return parts.length ? "&" + parts.join("&") : "";
}

function headers(r: () => number, cookie: string): Record<string, string> {
  const h: Record<string, string> = { host: "x.test" };
  const pick = () => NASTY[Math.floor(r() * NASTY.length)].replace(/[\u0000-\u001f\u007f-￿]/g, "?"); // header values must be plain text
  if (r() < 0.5) h["x-token-ref"] = pick();
  if (r() < 0.3) h["x-forwarded-for"] = pick();
  if (r() < 0.2) h["x-real-ip"] = pick();
  if (r() < 0.2) h.origin = ["https://evil.example", "null", "http://x.test", pick()][Math.floor(r() * 4)];
  if (r() < 0.8) h["content-type"] = ["application/json", "application/json; charset=utf-8", "text/plain", "application/x-www-form-urlencoded", pick()][Math.floor(r() * 5)];
  h.cookie = r() < 0.6 ? cookie : [`lg_token=${pick()}`, `lg_staff=${pick()}`, pick()][Math.floor(r() * 3)];
  return h;
}

const OK = new Set([200, 400, 401, 403, 404, 405, 409, 413, 415, 422, 429]);
const LEAKS = [/\bstack\b/i, /node_modules/, /\bat (async )?[A-Za-z_.<>]+ \(/, /\/Users\//, /\.(ts|tsx|js|mjs):\d+/, /\bselect\b[^"]{0,40}\bfrom\b/i, /relation "/, /syntax error at/, /violates .* constraint/, /invalid input syntax/, /\bpg_/, /TOKEN_COOKIE_SECRET|STAFF_SESSION_SECRET|DATABASE_URL|POSTGRES_URL/];

let pgDb: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  pgDb = await createTestDatabase();
});
afterAll(() => pgDb.pg.close());

const ITERATIONS = Number(process.env.FUZZ_ITERATIONS ?? 80); // per route, per store

describe.each([["memory"], ["postgres"]] as const)("fuzzing on %s", (store) => {
  let cookie = "";
  beforeEach(async () => {
    if (store === "memory") setRepository(new MemoryRepository());
    else {
      await pgDb.reset();
      setRepository(pgDb.repo);
    }
    resetRateLimits();
    const login = ROUTES.find((x) => x.path === "/api/staff/login")!.h;
    const res = await login(new Request("http://x.test/api/staff/login", { method: "POST", headers: { "content-type": "application/json", host: "x.test" }, body: JSON.stringify(DEMO_STAFF) }));
    cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  });

  it("covers every route", () => expect(ROUTES.length).toBeGreaterThanOrEqual(16));

  for (const route of ROUTES) {
    it(`${route.method} ${route.path}: ${ITERATIONS} random requests`, async () => {
      const r = rng(0xc0ffee ^ route.path.length ^ (store === "memory" ? 1 : 2) ^ route.method.charCodeAt(0));
      const problems: string[] = [];
      // a few real patients so staff routes have something to act on
      const book = ROUTES.find((x) => x.path === "/api/book")!.h;
      for (let i = 0; i < 3; i++) await book(new Request("http://x.test/api/book?devNow=2026-12-02T11:30", { method: "POST", headers: { "content-type": "application/json", host: "x.test" }, body: JSON.stringify({ phone: `98111${30000 + i}`, fullName: `Fuzz Patient ${i}` }) }));

      for (let i = 0; i < ITERATIONS; i++) {
        const b = route.method === "GET" ? undefined : r() < 0.15 ? "{ broken" : JSON.stringify(body(r));
        const req = new Request(`http://x.test${route.path}?devNow=2026-12-02T11:30${query(r)}`, { method: route.method, headers: headers(r, cookie), body: b });
        let res: Response;
        try {
          res = await route.h(req);
        } catch (e) {
          problems.push(`#${i} THREW ${(e as Error).message.slice(0, 120)} for body ${String(b).slice(0, 160)}`);
          continue;
        }
        const text = res.headers.get("content-type")?.includes("image/png") ? "" : await res.text();
        if (!OK.has(res.status)) problems.push(`#${i} status ${res.status} for body ${String(b).slice(0, 160)}`);
        if (res.status >= 400) for (const leak of LEAKS) if (leak.test(text)) problems.push(`#${i} LEAK ${leak} in ${text.slice(0, 160)}`);
      }
      expect(problems.slice(0, 5)).toEqual([]);
    });
  }

  it("after all of that the system still works normally", async () => {
    const book = ROUTES.find((x) => x.path === "/api/book")!.h;
    const res = await book(new Request("http://x.test/api/book?devNow=2026-12-02T11:30", { method: "POST", headers: { "content-type": "application/json", host: "x.test" }, body: JSON.stringify({ phone: "9811166666", fullName: "Still Working" }) }));
    expect(res.status).toBe(200);
    const state = ROUTES.find((x) => x.path === "/api/staff/state")!.h;
    const s = await (await state(new Request("http://x.test/api/staff/state?devNow=2026-12-02T11:30", { headers: { cookie, host: "x.test" } }))).json();
    expect(s.state.queue.length).toBeGreaterThan(0);
  });
});
