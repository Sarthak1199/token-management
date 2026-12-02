import { NextResponse } from "next/server";
import { bookToken } from "@/lib/server/booking";
import { devNowFrom, ipFrom, noStore, setRefCookie, statusFor } from "@/lib/server/http";
import { serverNow } from "@/lib/server/clock";
import { getRepository } from "@/lib/repo/memory";
import { signRef } from "@/lib/server/tokenref";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const devNow = devNowFrom(req);
  const body = await req.json().catch(() => null);
  const r = await bookToken(getRepository(), body, ipFrom(req), serverNow(devNow));
  if ("error" in r && r.error) {
    return NextResponse.json(r.error, { status: r.error.status, headers: noStore });
  }
  const token = r.token!;
  const status = await statusFor(token.id, devNow);
  const res = NextResponse.json({ ref: signRef(token.id), existing: r.existing, status }, { headers: noStore });
  setRefCookie(res, signRef(token.id));
  return res;
}
