import type { Stage, TokenStatus } from "./types";

/** When to start telling a waiting patient their turn is coming: 5 or fewer ahead, then 2 or fewer. */
export const NEAR_AHEAD = 5;
export const ALMOST_AHEAD = 2;

export function stageFor(status: TokenStatus, ahead: number): Stage {
  if (status === "serving") return "turn";
  if (status === "done") return "done";
  if (status === "skipped") return "skipped";
  if (ahead <= ALMOST_AHEAD) return "almost";
  if (ahead <= NEAR_AHEAD) return "near";
  return "waiting";
}
