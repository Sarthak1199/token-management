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
  const [settings, slots] = await Promise.all([repo.getSettings(), repo.getSlots()]);

  let overrun: Session | null = null;
  const ended = sessionsOnDate(slots, istParts(now).date)
    .filter((s) => s.closesAt <= now)
    .sort((a, b) => b.closesAt - a.closesAt);
  for (const s of ended) {
    if ((await repo.listTokens(s.id)).some((t) => PENDING.includes(t.status))) {
      overrun = s;
      break;
    }
  }

  const result = deriveBookingState({ now, slots, settings, overrun });
  let queue: Token[] = [];
  const session = result.active ? result.session : null;
  if (session) {
    await repo.ensureSession(session, now);
    queue = await repo.listTokens(session.id);
  }
  return { result, settings, slots, session, queue };
}
