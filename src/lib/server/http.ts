import { NextResponse } from "next/server";
import { getRepository } from "../repo";
import { buildPublicStatus } from "./public-status";
import { serverNow } from "./clock";
import { readCookie } from "./cookies";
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
  return verifyRef(readCookie(req.headers.get("cookie"), REF_COOKIE)) ?? verifyRef(req.headers.get("x-token-ref"));
}

export function devNowFrom(req: Request): string | null {
  return new URL(req.url).searchParams.get("devNow");
}

export async function statusFor(tokenId: string | null, devNow: string | null) {
  return buildPublicStatus(getRepository(), serverNow(devNow), tokenId);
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

// ---------- Request bodies ----------

const MAX_BODY_BYTES = 20_000; // a booking or a staff action is a few hundred bytes

export class BodyError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Read a JSON request body safely: small, and really JSON. An empty body is `{}`.
 * Refusing other content types also closes a door for cross-site form tricks.
 */
export async function readJson(req: Request): Promise<unknown> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) throw new BodyError(413, "That request is too large.");
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw new BodyError(413, "That request is too large.");
  if (!text.trim()) return {};
  if (!/^application\/json\b/i.test(req.headers.get("content-type") ?? "")) throw new BodyError(415, "Send the request as JSON.");
  try {
    return JSON.parse(text);
  } catch {
    throw new BodyError(400, "That request is not valid JSON.");
  }
}

/** Same, but turns a bad body into the JSON error response. */
export async function parseBody(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: NextResponse }> {
  try {
    return { ok: true, body: await readJson(req) };
  } catch (e) {
    if (e instanceof BodyError) return { ok: false, res: json({ code: "bad_body", message: e.message }, e.status) };
    throw e;
  }
}
