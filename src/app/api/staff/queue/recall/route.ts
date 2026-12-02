import { putBack, tokenIdSchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Put a held token back at the front of the line. */
export const POST = (req: Request) => staffRoute(req, ({ repo, now, body }) => putBack(repo, tokenIdSchema.parse(body).tokenId, now));
