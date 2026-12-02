import { NextResponse } from "next/server";
import { noStore } from "@/lib/server/http";
import { sameOrigin, STAFF_COOKIE } from "@/lib/server/staff-auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ code: "forbidden", message: "This request was blocked." }, { status: 403, headers: noStore });
  const res = NextResponse.json({ ok: true }, { headers: noStore });
  res.cookies.delete(STAFF_COOKIE);
  return res;
}
