import { setVisitType, tokenIdSchema, visitTypeSchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
export const POST = (req: Request) =>
  staffRoute(req, ({ repo, now, body }) => {
    const b = tokenIdSchema.extend({ visitType: visitTypeSchema }).parse(body);
    return setVisitType(repo, b.tokenId, b.visitType, now);
  });
