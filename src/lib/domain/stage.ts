import type { ClinicSettings, Stage, TokenStatus } from "./types";

export function stageFor(status: TokenStatus, ahead: number, s: Pick<ClinicSettings, "nearAhead" | "almostAhead">): Stage | "left" {
  if (status === "serving") return "turn";
  if (status === "held") return "held";
  if (status === "done") return "done";
  if (status === "no_show") return "skipped";
  if (status === "left") return "left";
  if (ahead <= s.almostAhead) return "almost";
  if (ahead <= s.nearAhead) return "near";
  return "waiting";
}
