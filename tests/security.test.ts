import { afterEach, describe, expect, it, vi } from "vitest";
import { ipFrom } from "@/lib/server/http";
import { hit, resetRateLimits } from "@/lib/server/ratelimit";
import { checkLogin, loginSetupProblem, makeSession, staffCredentials, verifySession } from "@/lib/server/staff-auth";
import { signRef, verifyRef } from "@/lib/server/tokenref";

afterEach(() => vi.unstubAllEnvs());

const prod = (extra: Record<string, string> = {}) => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("DATA_MODE", "supabase");
  vi.stubEnv("TOKEN_COOKIE_SECRET", "");
  vi.stubEnv("STAFF_SESSION_SECRET", "");
  vi.stubEnv("STAFF_USERNAME", "");
  vi.stubEnv("STAFF_PASSWORD", "");
  for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
};

describe("production fails closed", () => {
  it("refuses to sign anything without real secrets", () => {
    prod();
    expect(() => signRef("t_1")).toThrow(/TOKEN_COOKIE_SECRET/);
    expect(() => makeSession()).toThrow(/STAFF_SESSION_SECRET/);
    prod({ TOKEN_COOKIE_SECRET: "short" });
    expect(() => signRef("t_1")).toThrow();
  });

  it("works with proper secrets", () => {
    prod({ TOKEN_COOKIE_SECRET: "a-long-random-secret-value-1", STAFF_SESSION_SECRET: "another-long-random-secret-2", STAFF_USERNAME: "desk", STAFF_PASSWORD: "a-strong-password" });
    expect(verifyRef(signRef("t_1"))).toBe("t_1");
    expect(verifySession(makeSession().value)).toBe(true);
  });

  it("the demo login does not exist in production, and short passwords are refused", () => {
    prod();
    expect(staffCredentials()).toBeNull();
    expect(checkLogin("lipy.reception", "LipyDesk@2026")).toBe(false);
    prod({ STAFF_USERNAME: "desk", STAFF_PASSWORD: "short" });
    expect(staffCredentials()).toBeNull();
    prod({ STAFF_USERNAME: "desk", STAFF_PASSWORD: "long-enough-pass" });
    expect(checkLogin("desk", "long-enough-pass")).toBe(true);
  });

  it("says what is wrong with the login settings, without revealing values", () => {
    prod();
    expect(loginSetupProblem()).toMatch(/not set up/);
    prod({ STAFF_USERNAME: "desk", STAFF_PASSWORD: "short" });
    expect(loginSetupProblem()).toMatch(/too short.*at least 10/);
    prod({ STAFF_USERNAME: "desk", STAFF_PASSWORD: "long-enough-pass" });
    expect(loginSetupProblem()).toBeNull();
  });

  it("ignores spaces or line breaks pasted around the login settings", () => {
    prod({ STAFF_USERNAME: "desk \n", STAFF_PASSWORD: "  long-enough-pass\n" });
    expect(checkLogin("desk", "long-enough-pass")).toBe(true);
    expect(checkLogin("desk", "long-enough-pass ")).toBe(false);
  });

  it("a cookie signed with one secret does not verify under another", () => {
    prod({ TOKEN_COOKIE_SECRET: "first-secret-value-123456", STAFF_SESSION_SECRET: "staff-secret-value-123456", STAFF_USERNAME: "desk", STAFF_PASSWORD: "long-enough-pass" });
    const ref = signRef("t_1");
    const staff = makeSession().value;
    vi.stubEnv("TOKEN_COOKIE_SECRET", "second-secret-value-12345");
    vi.stubEnv("STAFF_SESSION_SECRET", "staff-secret-changed-12345");
    expect(verifyRef(ref)).toBeNull();
    expect(verifySession(staff)).toBe(false);
  });
});

describe("staff sessions", () => {
  it("changing the password logs everyone out", () => {
    prod({ STAFF_SESSION_SECRET: "staff-secret-value-123456", STAFF_USERNAME: "desk", STAFF_PASSWORD: "old-password-123" });
    const s = makeSession().value;
    expect(verifySession(s)).toBe(true);
    vi.stubEnv("STAFF_PASSWORD", "new-password-456");
    expect(verifySession(s)).toBe(false);
  });

  it("expires after 30 days", () => {
    const t0 = Date.now();
    const s = makeSession(t0).value;
    expect(verifySession(s, t0 + 29 * 86_400_000)).toBe(true);
    expect(verifySession(s, t0 + 31 * 86_400_000)).toBe(false);
  });

  it("rejects malformed values", () => {
    for (const v of ["", ".", "abc", "123.", ".sig", "x.y.z", "99999999999999.", null, undefined]) expect(verifySession(v as string)).toBe(false);
  });
});

describe("caller address", () => {
  const req = (h: Record<string, string>) => new Request("http://x.test", { headers: h });
  it("prefers the platform's own header", () => {
    expect(ipFrom(req({ "x-vercel-forwarded-for": "5.5.5.5", "x-forwarded-for": "1.1.1.1, 9.9.9.9" }))).toBe("5.5.5.5");
  });
  it("ignores a client-supplied first x-forwarded-for entry", () => {
    expect(ipFrom(req({ "x-forwarded-for": "6.6.6.6, 9.9.9.9" }))).toBe("9.9.9.9");
  });
  it("falls back when nothing is set", () => expect(ipFrom(req({}))).toBe("local"));
});

describe("rate limiter", () => {
  it("allows up to the limit inside the window, then recovers", () => {
    resetRateLimits();
    const t = 1_000_000;
    expect([hit("k", 2, 1000, t), hit("k", 2, 1000, t + 1), hit("k", 2, 1000, t + 2)]).toEqual([true, true, false]);
    expect(hit("k", 2, 1000, t + 2000)).toBe(true);
  });
  it("forgets idle keys instead of growing forever", () => {
    resetRateLimits();
    for (let i = 0; i < 5100; i++) hit(`old${i}`, 5, 1000, 1);
    expect(hit("fresh", 5, 1000, 2 * 3_600_000)).toBe(true); // triggers the prune
    expect(hit("old1", 1, 1000, 2 * 3_600_000)).toBe(true); // was forgotten, so a clean slate
  });
});
