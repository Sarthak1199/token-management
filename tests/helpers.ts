import { istToEpoch } from "@/lib/time";
import type { Slot } from "@/lib/domain/types";

/** Wednesday 2 Dec 2026 is day 2; Sunday 6 Dec 2026 is day 6. */
export const WED = "2026-12-02";
export const SUN = "2026-12-06";
export const at = (hhmm: string, date = WED) => istToEpoch(date, hhmm);

export const wedSingle: Slot[] = [{ day: 2, slotIdx: 0, opens: "11:00", closes: "14:00" }];
export const wedDouble: Slot[] = [
  { day: 2, slotIdx: 0, opens: "10:00", closes: "14:00" },
  { day: 2, slotIdx: 1, opens: "16:00", closes: "20:00" },
];
