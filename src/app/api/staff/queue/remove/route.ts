import { removeToken, tokenIdSchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Remove a token from the queue (the screen asks for confirmation first). */
export const POST = (req: Request) => staffRoute(req, ({ repo, now, body }) => removeToken(repo, tokenIdSchema.parse(body).tokenId, now));
