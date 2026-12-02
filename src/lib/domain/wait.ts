import { MS, roundTo5 } from "../time";
import type { ClinicSettings, QueueToken, Session, VisitType } from "./types";

export function minutesFor(type: VisitType, s: ClinicSettings): number {
  if (type === "Follow-up") return s.minutesFollowup;
  if (type === "Procedure") return s.minutesProcedure;
  return s.minutesConsult;
}

const byPosition = (a: QueueToken, b: QueueToken) => a.position - b.position;

export function waitingList<T extends QueueToken>(queue: T[]): T[] {
  return queue.filter((t) => t.status === "waiting").sort(byPosition);
}

/** Half of the serving patient's minutes plus everyone waiting. */
export function remainingQueueMinutes(queue: QueueToken[], s: ClinicSettings): number {
  const serving = queue.find((t) => t.status === "serving");
  const half = serving ? minutesFor(serving.visitType, s) / 2 : 0;
  return half + waitingList(queue).reduce((sum, t) => sum + minutesFor(t.visitType, s), 0);
}

/** Minutes of work ahead of a given waiting token (serving half-counted). */
export function minutesAheadOf(token: QueueToken, queue: QueueToken[], s: ClinicSettings): number {
  const serving = queue.find((t) => t.status === "serving");
  const half = serving ? minutesFor(serving.visitType, s) / 2 : 0;
  const before = waitingList(queue).filter((t) => t.position < token.position);
  return half + before.reduce((sum, t) => sum + minutesFor(t.visitType, s), 0);
}

export function tokensAhead(token: QueueToken, queue: QueueToken[]): number {
  return waitingList(queue).filter((t) => t.position < token.position).length;
}

export type Eta = { waitMin: number; atMs: number };

/**
 * Wait from `now` until the work ahead is done. If the clinic has not opened
 * yet the wait is counted from the opening time.
 */
export function etaFromMinutes(workMin: number, now: number, session: Session): Eta {
  const start = Math.max(now, session.opensAt);
  const atMs = start + workMin * MS.MIN;
  const waitMin = roundTo5((atMs - now) / MS.MIN);
  const rounded = now + waitMin * MS.MIN;
  return { waitMin, atMs: rounded };
}
