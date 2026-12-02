import { deriveBookingState, type StateResult } from "../domain/state";
import { sessionsOnDate } from "../domain/schedule";
import type { ClinicSettings, Session, Slot } from "../domain/types";
import { istParts } from "../time";
import type { Repository, Token } from "../repo/types";

const PENDING = ["waiting", "serving", "held"];

export type Resolved = {
  result: StateResult;
  settings: ClinicSettings;
  slots: Slot[];
  /** The running session, or null when there is none. */
  session: Session | null;
  /** Tokens of the running session (empty when there is none). */
  queue: Token[];
};

/**
 * The single place that answers "what is happening right now". Both the customer page and the
 * reception view use it, so they can never disagree.
 *
 * A session that is past its closing time but still has patients waiting, serving or on hold
 * stays running, so reception can finish the queue after closing time.
 */
export async function resolveNow(repo: Repository, now: number): Promise<Resolved> {
  const { settings, slots } = await repo.getConfig();

  // One read for everything that happened today; sessions and queues are worked out from it.
  const today = istParts(now).date;
  let todays = await repo.listTokensForDate(today);

  // A session past its closing time that still has patients stays running, so the queue can be finished.
  const ended = sessionsOnDate(slots, today)
    .filter((s) => s.closesAt <= now)
    .sort((a, b) => b.closesAt - a.closesAt);
  const overrun = ended.find((s) => todays.some((t) => t.sessionId === s.id && PENDING.includes(t.status))) ?? null;

  const result = deriveBookingState({ now, slots, settings, overrun });
  const session = result.active ? result.session : null;
  // The in-memory demo seeds sample patients the first time a session is looked at.
  if (session && (await repo.ensureSession(session, now))) todays = await repo.listTokensForDate(today);
  const queue = session ? todays.filter((t) => t.sessionId === session.id) : [];
  return { result, settings, slots, session, queue };
}
