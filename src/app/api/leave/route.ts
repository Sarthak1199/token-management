import { NextResponse } from "next/server";
import { leaveQueue } from "@/lib/server/booking";
import { devNowFrom, noStore, statusFor, tokenIdFromRequest } from "@/lib/server/http";
import { serverNow } from "@/lib/server/clock";
import { getRepository } from "@/lib/repo/memory";
import { REF_COOKIE } from "@/lib/server/tokenref";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const devNow = devNowFrom(req);
  const id = tokenIdFromRequest(req);
  if (!id) return NextResponse.json({ code: "no_token", message: "We could not find your token." }, { status: 404, headers: noStore });
  const ok = await leaveQueue(getRepository(), id, serverNow(devNow));
  if (!ok) return NextResponse.json({ code: "cannot_leave", message: "This token cannot be cancelled now." }, { status: 409, headers: noStore });
  const res = NextResponse.json({ status: await statusFor(null, devNow) }, { headers: noStore });
  res.cookies.delete(REF_COOKIE);
  return res;
}
