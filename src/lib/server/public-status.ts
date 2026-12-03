import { stageFor } from "../domain/stage";
import { etaFromMinutes, minutesAheadOf, remainingQueueMinutes, tokensAhead } from "../domain/wait";
import type { BookingState, Slot, Stage, TokenStatus, VisitType } from "../domain/types";
import { displayPhone } from "../domain/patient";
import type { Repository } from "../repo/types";
import { resolveNow } from "./session";
import { signRef } from "./tokenref";

/** What one token holder sees about their own token. Nothing about anyone else. */
export type MyToken = {
  ref: string;
  tokenNo: number;
  status: TokenStatus;
  stage: Stage;
  ahead: number;
  waitMin: number;
  etaAtMs: number;
  visitType: VisitType;
  name: string;
  phone: string;
};

export type TimingRow = { opens: string; closes: string; bookFromMin: number; bookUntilMin: number };

export type PublicStatus = {
  serverNow: number;
  state: BookingState;
  canBook: boolean;
  /** A session is running (or still finishing its queue). */
  active: boolean;
  /** Token number being served, or null. Never a name. */
  nowServing: number | null;
  sessionStarted: boolean;
  opensAt: number | null;
  closesAt: number | null;
  bookingOpensAt: number | null;
  bookingStopsAt: number | null;
  nextBookingAt: number | null;
  /** When the clinic next opens (later today or the next working day). */
  nextOpensAt: number | null;
  /** Approximate wait for a new token. */
  newWaitMin: number | null;
  newEtaAtMs: number | null;
  leadOpenMin: number;
  leadStopMin: number;
  timings: { day: number; rows: TimingRow[] }[];
  my: MyToken | null;
};

export async function buildPublicStatus(
  repo: Repository,
  now: number,
  myTokenId: string | null,
): Promise<PublicStatus> {
  const { result, settings, slots, session, queue } = await resolveNow(repo, now);

  const serving = queue.find((t) => t.status === "serving");
  let newWaitMin: number | null = null;
  let newEtaAtMs: number | null = null;
  if (session) {
    const eta = etaFromMinutes(remainingQueueMinutes(queue, settings), now, session);
    newWaitMin = eta.waitMin;
    newEtaAtMs = eta.atMs;
  }

  let my: MyToken | null = null;
  if (myTokenId && session) {
    const t = queue.find((x) => x.id === myTokenId);
    if (t && t.status !== "left") {
      const patient = await repo.getById(t.patientId);
      const ahead = t.status === "waiting" ? tokensAhead(t, queue) : 0;
      const work = t.status === "waiting" ? minutesAheadOf(t, queue, settings) : 0;
      const eta = etaFromMinutes(work, now, session);
      my = {
        ref: signRef(t.id),
        tokenNo: t.tokenNo,
        status: t.status,
        stage: stageFor(t.status, ahead, settings) as Stage,
        ahead,
        waitMin: t.status === "waiting" ? eta.waitMin : 0,
        etaAtMs: eta.atMs,
        visitType: t.visitType,
        name: patient?.fullName ?? "",
        phone: patient ? displayPhone(patient.phoneE164) : "",
      };
    }
  }

  const timings = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
    day,
    rows: slots
      .filter((s: Slot) => s.day === day)
      .sort((a, b) => a.slotIdx - b.slotIdx)
      .map((s) => {
        const o = toMin(s.opens);
        const c = toMin(s.closes);
        return {
          opens: s.opens,
          closes: s.closes,
          bookFromMin: Math.max(0, o - settings.bookingOpenLeadMin),
          bookUntilMin: c - settings.bookingStopLeadMin,
        };
      }),
  }));

  return {
    serverNow: now,
    state: result.state,
    canBook: result.canBook,
    active: result.active,
    nowServing: serving?.tokenNo ?? null,
    sessionStarted: queue.some((t) => t.status === "serving" || t.status === "done" || t.status === "no_show"),
    opensAt: session?.opensAt ?? null,
    closesAt: session?.closesAt ?? null,
    bookingOpensAt: result.window?.opensAt ?? null,
    bookingStopsAt: result.window?.stopsAt ?? null,
    nextBookingAt: result.nextBookingAt,
    nextOpensAt: result.nextOpensAt,
    newWaitMin,
    newEtaAtMs,
    leadOpenMin: settings.bookingOpenLeadMin,
    leadStopMin: settings.bookingStopLeadMin,
    timings,
    my,
  };
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

