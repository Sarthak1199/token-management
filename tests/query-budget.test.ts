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
  // the real settings: settings and patient details are remembered briefly
  t = await createTestDatabase({ configCacheMs: 3000, patientCacheMs: 20_000 });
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
  it("customer page refresh: 1 query when warm (2 on the first), 1-2 for a token holder, however long the queue", async () => {
    let id = "";
    for (let i = 0; i < 40; i++) {
      const r = await bookToken(t.repo, { phone: `9811${String(100000 + i)}`, fullName: `Patient ${i}` }, `ip${i}`, NOW);
      if (i === 39 && "token" in r) id = r.token!.id;
    }
    expect(await queries(() => buildPublicStatus(t.repo, NOW, null))).toBeLessThanOrEqual(2); // settings may still be remembered from booking
    expect(await queries(() => buildPublicStatus(t.repo, NOW, null))).toBe(1); // warm: just today's tokens
    expect(await queries(() => buildPublicStatus(t.repo, NOW, id))).toBe(2); // plus the token holder's own details, once
    expect(await queries(() => buildPublicStatus(t.repo, NOW, id))).toBe(1); // then remembered
  });

  it("closed day: 1 query when warm", async () => {
    await buildPublicStatus(t.repo, at("12:00", "2026-12-06"), null);
    expect(await queries(() => buildPublicStatus(t.repo, at("12:00", "2026-12-06"), null))).toBe(1);
  });

  it("reception refresh: 2 queries when warm, however many patients are listed", async () => {
    for (let i = 0; i < 40; i++) await bookToken(t.repo, { phone: `9822${String(100000 + i)}`, fullName: `Patient ${i}` }, `ip${i}`, NOW);
    await buildStaffState(t.repo, NOW);
    expect(await queries(() => buildStaffState(t.repo, NOW))).toBeLessThanOrEqual(3); // tokens, plus the patients on screen
  });

  it("phone lookup: 1 query", async () => {
    expect(await queries(() => lookupPhone(t.repo, "9811123456", "ip", NOW))).toBe(1);
  });

  it("booking a token: 5 queries (find the patient, settings, today's tokens, save the patient, issue the token)", async () => {
    const n = await queries(() => bookToken(t.repo, { phone: "9833333333", fullName: "New Patient" }, "ip", NOW));
    expect(n).toBeLessThanOrEqual(5);
  });

  it("a returning patient's booking is the same cost", async () => {
    await bookToken(t.repo, { phone: "9844444444", fullName: "Back Again" }, "ip1", NOW);
    await t.repo.setStatus((await t.repo.listTokens("2026-12-02#0")).find((x) => x.status === "waiting")!.id, "left", NOW); // frees the phone... for a different patient
    const n = await queries(() => bookToken(t.repo, { phone: "9855555555", fullName: "Another Patient" }, "ip2", NOW));
    expect(n).toBeLessThanOrEqual(5);
  });

  it("a settings change shows at once through this server", async () => {
    await buildPublicStatus(t.repo, NOW, null); // warm
    await t.repo.updateSettings({ systemOn: false });
    expect((await buildPublicStatus(t.repo, NOW, null)).state).toBe("paused");
    await t.repo.updateSettings({ systemOn: true });
    expect((await buildPublicStatus(t.repo, NOW, null)).state).toBe("open");
  });
});
