import { NextResponse } from "next/server";
import timings from "../../../config/timings.json";
import { getRepository } from "../repo/memory";
import { buildPublicStatus } from "./public-status";
import { serverNow } from "./clock";
import { REF_COOKIE, verifyRef } from "./tokenref";

export const noStore = { "Cache-Control": "no-store" };

/**
 * Caller's address for rate limits. Prefer what the hosting platform sets itself. Otherwise take
 * the LAST x-forwarded-for entry (added by our own proxy); the first entry is client-supplied
 * and could be faked to dodge the limits.
 */
export function ipFrom(req: Request): string {
  const h = req.headers;
  const direct = h.get("x-vercel-forwarded-for") ?? h.get("x-real-ip");
  if (direct) return direct.trim();
  const xff = h.get("x-forwarded-for")?.split(",").map((x) => x.trim()).filter(Boolean);
  return xff?.[xff.length - 1] || "local";
}

/** Token ref from the httpOnly cookie, falling back to the header the page sends from localStorage. */
export function tokenIdFromRequest(req: Request): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  const fromCookie = cookie
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${REF_COOKIE}=`))
    ?.slice(REF_COOKIE.length + 1);
  return verifyRef(fromCookie ? decodeURIComponent(fromCookie) : null) ?? verifyRef(req.headers.get("x-token-ref"));
}

export function devNowFrom(req: Request): string | null {
  return new URL(req.url).searchParams.get("devNow");
}

export async function statusFor(tokenId: string | null, devNow: string | null) {
  return buildPublicStatus(getRepository(), serverNow(devNow), tokenId, { placeholderHours: !!timings.placeholder });
}

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: noStore });
}

export function setRefCookie(res: NextResponse, ref: string) {
  res.cookies.set({
    name: REF_COOKIE,
    value: ref,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24,
  });
}
