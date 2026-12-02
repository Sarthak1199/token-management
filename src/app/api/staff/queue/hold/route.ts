import { holdServing, servingGuardSchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Hold the token that is being served. */
export const POST = (req: Request) => staffRoute(req, ({ repo, now, body }) => holdServing(repo, now, servingGuardSchema.parse(body).servingId));
