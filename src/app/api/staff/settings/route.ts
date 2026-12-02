import { settingsSchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Booking window: how long before opening bookings start, and how long before closing they stop. */
export const PUT = (req: Request) => staffRoute(req, ({ repo, body }) => repo.updateSettings(settingsSchema.parse(body)));
