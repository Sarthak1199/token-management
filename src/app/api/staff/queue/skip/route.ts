import { skipToken, tokenIdSchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Skip a token (the patient did not show up). They are listed with the consulted patients as a no-show. */
export const POST = (req: Request) => staffRoute(req, ({ repo, now, body }) => skipToken(repo, tokenIdSchema.parse(body).tokenId, now));
