import { scheduleSchema, slotsFromSchedule } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Replace the weekly opening times (up to two timings a day). */
export const PUT = (req: Request) => staffRoute(req, ({ repo, body }) => repo.setSlots(slotsFromSchedule(scheduleSchema.parse(body))));
