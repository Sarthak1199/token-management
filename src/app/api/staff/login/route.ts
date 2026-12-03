import { NextResponse } from "next/server";
import { z } from "zod";
import { ipFrom, noStore, parseBody } from "@/lib/server/http";
import { hit, isLimited } from "@/lib/server/ratelimit";
import { checkLogin, loginSetupProblem, makeSession, sameOrigin, STAFF_COOKIE } from "@/lib/server/staff-auth";

export const dynamic = "force-dynamic";

const body = z.object({ username: z.string().max(100), password: z.string().max(200) });

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ code: "forbidden", message: "This request was blocked." }, { status: 403, headers: noStore });
  // A settings mistake is different from a wrong password, and it should say so.
  const setup = loginSetupProblem();
  if (setup) {
    console.error(`[staff-login] ${setup}`);
    return NextResponse.json({ code: "not_configured", message: setup }, { status: 503, headers: noStore });
  }
  const parsed = await parseBody(req);
  if (!parsed.ok) return parsed.res;
  const b = body.safeParse(parsed.body);
  if (!b.success) return NextResponse.json({ code: "bad_request", message: "Enter your login ID and password." }, { status: 400, headers: noStore });

  // Many people know the shared password, so slow down guessing. Only FAILED attempts count, so a
  // stranger guessing wrong passwords cannot lock the receptionist out: a limit per address, and a
  // higher ceiling per login ID to cap guessing spread over many addresses.
  const windowMs = 10 * 60_000;
  const perIp = Number(process.env.LOGIN_RATE_LIMIT ?? 10);
  const perUser = Number(process.env.LOGIN_USER_RATE_LIMIT ?? 40);
  const ipKey = `login:ip:${ipFrom(req)}`;
  const userKey = `login:user:${b.data.username.trim().toLowerCase().slice(0, 100)}`;
  if (isLimited(ipKey, perIp, windowMs) || isLimited(userKey, perUser, windowMs)) {
    return NextResponse.json({ code: "rate_limited", message: "Too many attempts. Please wait a few minutes and try again." }, { status: 429, headers: noStore });
  }

  if (!checkLogin(b.data.username, b.data.password)) {
    hit(ipKey, Infinity, windowMs);
    hit(userKey, Infinity, windowMs);
    return NextResponse.json({ code: "bad_login", message: "Wrong login ID or password." }, { status: 401, headers: noStore });
  }
  const s = makeSession();
  const res = NextResponse.json({ ok: true }, { headers: noStore });
  res.cookies.set({ name: STAFF_COOKIE, value: s.value, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: s.maxAge });
  return res;
}
