import { z } from "zod";
import { lookupPhone } from "@/lib/server/booking";
import { devNowFrom, ipFrom, json, parseBody } from "@/lib/server/http";
import { serverNow } from "@/lib/server/clock";
import { getRepository } from "@/lib/repo";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const parsed = await parseBody(req);
  if (!parsed.ok) return parsed.res;
  const body = z.object({ phone: z.string().max(40) }).safeParse(parsed.body);
  if (!body.success) return json({ code: "bad_request", message: "Enter a 10 digit mobile number" }, 400);
  const r = await lookupPhone(getRepository(), body.data.phone, ipFrom(req), serverNow(devNowFrom(req)));
  if ("error" in r && r.error) return json({ code: r.error.code, message: r.error.message }, r.error.status);
  return json(r);
}
