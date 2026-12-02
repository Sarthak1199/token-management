import { z } from "zod";
import { lookupPhone } from "@/lib/server/booking";
import { devNowFrom, ipFrom, json } from "@/lib/server/http";
import { serverNow } from "@/lib/server/clock";
import { getRepository } from "@/lib/repo/memory";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = z.object({ phone: z.string() }).safeParse(await req.json().catch(() => null));
  if (!body.success) return json({ code: "bad_request", message: "Enter a 10 digit mobile number" }, 400);
  const r = await lookupPhone(getRepository(), body.data.phone, ipFrom(req), serverNow(devNowFrom(req)));
  if ("error" in r && r.error) return json({ code: r.error.code, message: r.error.message }, r.error.status);
  return json(r);
}
