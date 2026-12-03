import { beforeEach, describe, expect, it } from "vitest";
import { MemoryRepository } from "@/lib/repo/memory";
import { bookToken, leaveQueue, lookupPhone } from "@/lib/server/booking";
import { buildPublicStatus } from "@/lib/server/public-status";
import { resetRateLimits } from "@/lib/server/ratelimit";
import { signRef, verifyRef } from "@/lib/server/tokenref";
import type { Slot } from "@/lib/domain/types";
import { at, wedSingle } from "./helpers";

process.env.RATE_LIMIT_MAX = "1000";

const longDay: Slot[] = [{ day: 2, slotIdx: 0, opens: "08:00", closes: "22:00" }]; // 84 tokens of room
const phoneN = (i: number) => `98765${String(10000 + i)}`;
const form = (i: number, extra = {}) => ({ phone: phoneN(i), fullName: `Patient ${i}`, age: 30, gender: "Female", ...extra });

beforeEach(() => resetRateLimits());

describe("booking", () => {
  it("50 parallel bookings get 50 distinct sequential numbers", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    const now = at("12:00");
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => bookToken(repo, form(i), `ip${i}`, now)));
    const nos = results.map((r) => ("token" in r ? r.token!.tokenNo : -1)).sort((a, b) => a - b);
    expect(nos).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it("same phone twice: the second try is refused with a clear message", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    const a = await bookToken(repo, form(1), "ip", at("12:00"));
    expect(a.token).toBeTruthy();
    const b = await bookToken(repo, form(1, { fullName: "Someone Else" }), "ip2", at("12:05"));
    expect(b.error).toMatchObject({ code: "already_in_queue", status: 409, message: "You're already in the queue or getting consulted right now." });
    expect((await repo.listTokens("2026-12-02#0")).length).toBe(1);
  });

  it("the same message applies while being seen or on hold, and also when bookings have closed", async () => {
    const repo = new MemoryRepository({ slots: wedSingle });
    const a = await bookToken(repo, form(1), "ip", at("12:00"));
    await repo.callNext("2026-12-02#0", at("12:10")); // being seen
    expect((await bookToken(repo, form(1), "ip", at("12:11"))).error?.code).toBe("already_in_queue");
    await repo.holdServing("2026-12-02#0", at("12:12")); // on hold
    expect((await bookToken(repo, form(1), "ip", at("12:13"))).error?.code).toBe("already_in_queue");
    expect((await bookToken(repo, form(1), "ip", at("13:30"))).error?.code).toBe("already_in_queue"); // bookings stopped
    void a;
  });

  it("rejects outside the window", async () => {
    const repo = new MemoryRepository({ slots: wedSingle });
    const r = await bookToken(repo, form(1), "ip", at("09:30"));
    expect(r.error?.code).toBe("before_window");
    const late = await bookToken(repo, form(2), "ip", at("13:30"));
    expect(late.error?.code).toBe("bookings_stopped");
  });

  it("rejects when paused, and never limits the number of tokens", async () => {
    const paused = new MemoryRepository({ slots: wedSingle, settings: { systemOn: false } });
    expect((await bookToken(paused, form(1), "ip", at("12:00"))).error?.code).toBe("paused");

    const repo = new MemoryRepository({ slots: wedSingle });
    let ok = 0;
    for (let i = 0; i < 120; i++) if ((await bookToken(repo, form(i), `ip${i}`, at("12:59"))).token) ok++;
    expect(ok).toBe(120);
  });

  it("can book again after leaving", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    const a = await bookToken(repo, form(1), "ip", at("12:00"));
    expect(await leaveQueue(repo, a.token!.id, at("12:01"))).toBe(true);
    const b = await bookToken(repo, form(1), "ip", at("12:02"));
    expect(b.token!.id).not.toBe(a.token!.id);
  });

  it("stores consent time automatically and marketing consent only from the checkbox", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    const now = at("12:00");
    await bookToken(repo, form(1), "ip", now);
    await bookToken(repo, form(2, { marketingConsent: true }), "ip", now);
    const p1 = await repo.findByPhone(`+91${phoneN(1)}`);
    const p2 = await repo.findByPhone(`+91${phoneN(2)}`);
    expect(p1!.consentAt).toBe(now);
    expect(p1!.marketingConsent).toBe(false);
    expect(p2!.marketingConsent).toBe(true);
  });

  it("validates the name, and an age that is given", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    const r = await bookToken(repo, { phone: phoneN(1), fullName: "A", age: 200 }, "ip", at("12:00"));
    expect(r.error?.code).toBe("invalid");
    expect(Object.keys((r.error as unknown as { fields: object }).fields).sort()).toEqual(["age", "fullName"]);
  });

  it("age and gender are optional", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    const r = await bookToken(repo, { phone: phoneN(1), fullName: "Asha Verma" }, "ip", at("12:00"));
    expect(r.token).toBeTruthy();
    const p = await repo.findByPhone(`+91${phoneN(1)}`);
    expect(p!.age).toBeNull();
    expect(p!.gender).toBeNull();
    // blank values from the form are the same as not given
    const r2 = await bookToken(repo, { phone: phoneN(2), fullName: "Ravi Singh", age: "", gender: "" }, "ip", at("12:00"));
    expect(r2.token).toBeTruthy();
  });

  it("blocks bots: honeypot and instant submit", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    expect((await bookToken(repo, form(1, { website: "http://spam" }), "ip", at("12:00"))).error).toBeTruthy();
    expect((await bookToken(repo, form(2, { elapsedMs: 200 }), "ip", at("12:00"))).error).toBeTruthy();
  });

  it("rate limits per IP", async () => {
    process.env.RATE_LIMIT_IP_MAX = "3";
    const repo = new MemoryRepository({ slots: longDay });
    const codes: (string | undefined)[] = [];
    for (let i = 0; i < 5; i++) codes.push((await bookToken(repo, form(i), "same-ip", at("12:00"))).error?.code);
    delete process.env.RATE_LIMIT_IP_MAX;
    expect(codes).toEqual([undefined, undefined, undefined, "rate_limited", "rate_limited"]);
  });
});

describe("returning patients", () => {
  it("lookup only says whether a number is registered, nothing about the person", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    await bookToken(repo, form(1, { fullName: "Priya Kumari Sharma", age: 41 }), "ip", at("12:00"));
    const r = await lookupPhone(repo, phoneN(1), "ip", at("12:00"));
    expect(r).toEqual({ returning: true });
    expect(JSON.stringify(r)).not.toMatch(/Priya|Sharma|41/);
    expect(await lookupPhone(repo, phoneN(2), "ip", at("12:00"))).toEqual({ returning: false });
  });

  it("a returning patient can book with just their phone", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    await bookToken(repo, form(1), "ip", at("12:00"));
    await leaveQueue(repo, (await repo.listTokens("2026-12-02#0"))[0].id, at("12:01"));
    const r = await bookToken(repo, { phone: phoneN(1) }, "ip", at("12:02"));
    expect(r.token).toBeTruthy();
  });
});

describe("public status", () => {
  it("never contains another patient's name or phone", async () => {
    const repo = new MemoryRepository({ slots: longDay });
    const now = at("12:00");
    const tokens = [];
    for (let i = 0; i < 8; i++) tokens.push((await bookToken(repo, form(i, { fullName: `Secretname${i} Surname${i}` }), `ip${i}`, now)).token!);
    await repo.callNext("2026-12-02#0", now);
    const status = await buildPublicStatus(repo, now, tokens[5].id);
    const text = JSON.stringify(status);
    for (let i = 0; i < 8; i++) {
      if (i === 5) continue;
      expect(text).not.toContain(`Secretname${i}`);
      expect(text).not.toContain(phoneN(i));
    }
    expect(status.my?.name).toBe("Secretname5 Surname5");
    expect(status.nowServing).toBe(1);
    expect(status.my?.ahead).toBe(4);
  });

  it("token refs are signed", () => {
    const ref = signRef("t_1");
    expect(verifyRef(ref)).toBe("t_1");
    expect(verifyRef(ref.replace("t_1", "t_2"))).toBeNull();
    expect(verifyRef("t_1.bad")).toBeNull();
  });
});
