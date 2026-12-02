import { istToEpoch } from "../time";

/**
 * The server is the clock. In memory mode outside production, `?devNow=YYYY-MM-DDTHH:MM` (IST)
 * pretends it is that time so every state can be checked by hand. It is ignored otherwise.
 */
export function serverNow(devNow?: string | null): number {
  const devAllowed = (process.env.DATA_MODE ?? "memory") === "memory" && process.env.NODE_ENV !== "production";
  if (devAllowed && devNow) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(devNow);
    if (m) return istToEpoch(m[1], m[2]);
  }
  return Date.now();
}
