import { describe, expect, it } from "vitest";
import { etaFromMinutes, minutesAheadOf, remainingQueueMinutes, tokensAhead } from "@/lib/domain/wait";
import { stageFor } from "@/lib/domain/stage";
import { DEFAULT_SETTINGS, type QueueToken } from "@/lib/domain/types";
import { formatDuration, formatClock } from "@/lib/time";
import { at } from "./helpers";
import { sessionsOnDate } from "@/lib/domain/schedule";
import { WED, wedSingle } from "./helpers";

const S = DEFAULT_SETTINGS; // consult 10, follow-up 6, procedure 20
const tok = (no: number, status: QueueToken["status"], visitType: QueueToken["visitType"]): QueueToken => ({
  id: `t${no}`,
  tokenNo: no,
  status,
  visitType,
  position: no,
});
const session = sessionsOnDate(wedSingle, WED)[0]; // 11:00-14:00

describe("wait estimate", () => {
  const queue = [
    tok(1, "serving", "Procedure"), // half = 10
    tok(2, "waiting", "Consult"), // 10
    tok(3, "waiting", "Follow-up"), // 6
    tok(4, "waiting", "Consult"), // 10
    tok(5, "held", "Consult"), // not counted
    tok(6, "done", "Consult"),
  ];
  it("remaining minutes = half of serving + all waiting", () => expect(remainingQueueMinutes(queue, S)).toBe(10 + 26));
  it("minutes ahead of a token", () => {
    expect(minutesAheadOf(queue[3], queue, S)).toBe(10 + 10 + 6);
    expect(tokensAhead(queue[3], queue)).toBe(2);
  });
  it("rounds to 5 minutes and gives a clock time", () => {
    const eta = etaFromMinutes(26, at("11:30"), session);
    expect(eta.waitMin).toBe(25);
    expect(formatClock(eta.atMs)).toBe("11:55 am");
  });
  it("before opening, wait is counted from opening time", () => {
    const eta = etaFromMinutes(26, at("10:30"), session);
    expect(eta.waitMin).toBe(55); // 30 min until 11:00 plus 26 min of work = 56, rounded to 55
    expect(formatClock(eta.atMs)).toBe("11:25 am");
  });
  it("formats durations", () => {
    expect(formatDuration(175)).toBe("2h 55m");
    expect(formatDuration(60)).toBe("1h");
    expect(formatDuration(40)).toBe("40m");
  });
});

describe("stages", () => {
  it.each([
    ["waiting", 9, "waiting"],
    ["waiting", 5, "near"],
    ["waiting", 3, "near"],
    ["waiting", 2, "almost"],
    ["waiting", 0, "almost"],
    ["serving", 0, "turn"],
    ["held", 0, "held"],
    ["done", 0, "done"],
  ] as const)("%s with %i ahead is %s", (status, ahead, expected) => {
    expect(stageFor(status, ahead, S)).toBe(expected);
  });
});
