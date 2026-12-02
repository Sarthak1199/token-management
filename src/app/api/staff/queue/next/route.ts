import { callNext, servingGuardSchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Done, call next. */
export const POST = (req: Request) => staffRoute(req, ({ repo, now, body }) => callNext(repo, now, servingGuardSchema.parse(body).servingId));
