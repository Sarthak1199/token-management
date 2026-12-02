import { devNowFrom, json, statusFor, tokenIdFromRequest } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return json(await statusFor(tokenIdFromRequest(req), devNowFrom(req)));
}
