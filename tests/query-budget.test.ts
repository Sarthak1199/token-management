import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildPublicStatus } from "@/lib/server/public-status";
import { buildStaffState } from "@/lib/server/staff";
import { bookToken, lookupPhone } from "@/lib/server/booking";
import { resetRateLimits } from "@/lib/server/ratelimit";
import { createTestDatabase } from "./pg";
import { at } from "./helpers";

process.env.RATE_LIMIT_MAX = "1000";
process.env.RATE_LIMIT_IP_MAX = "1000";

/**
 * Every database round trip costs time, and 80 patients refresh their page every few seconds.
 * These limits keep the busiest calls cheap: if a change adds queries, this fails.
 */
let t: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(() => t.pg.close());
beforeEach(async () => {
  await t.reset();
  resetRateLimits();
});

const NOW = at("11:30");
const queries = async (fn: () => Promise<unknown>) => {
  t.stats.queries = 0;
  await fn();
  return t.stats.queries;
};

describe("database round trips per request", () => {
  it("customer page refresh: 2 queries (3 for someone holding a token), however long the queue", async () => {
    let ref = "";
    for (let i = 0; i < 40; i++) {
      const r = await bookToken(t.repo, { phone: `9811${String(100000 + i)}`, fullName: `Patient ${i}` }, `ip${i}`, NOW);
      if (i === 39 && "token" in r) ref = r.token!.id;
    }
    expect(await queries(() => buildPublicStatus(t.repo, NOW, null, { placeholderHours: false }))).toBe(2);
    expect(await queries(() => buildPublicStatus(t.repo, NOW, ref, { placeholderHours: false }))).toBe(3);
  });

  it("closed day: 2 queries", async () => {
    expect(await queries(() => buildPublicStatus(t.repo, at("12:00", "2026-12-06"), null, { placeholderHours: false }))).toBe(2);
  });

  it("reception refresh: 3 queries, however many patients are listed", async () => {
    for (let i = 0; i < 40; i++) await bookToken(t.repo, { phone: `9822${String(100000 + i)}`, fullName: `Patient ${i}` }, `ip${i}`, NOW);
    expect(await queries(() => buildStaffState(t.repo, NOW))).toBe(3);
  });

  it("phone lookup: 1 query", async () => {
    expect(await queries(() => lookupPhone(t.repo, "9811123456", "ip", NOW))).toBe(1);
  });

  it("booking a token: a handful of queries in total", async () => {
    // read patient, read config + today, save patient, issue token (one transaction)
    const n = await queries(() => bookToken(t.repo, { phone: "9833333333", fullName: "New Patient" }, "ip", NOW));
    expect(n).toBeLessThanOrEqual(12);
  });
});
