import { NextResponse } from "next/server";
import { getRepository } from "@/lib/repo";

export const dynamic = "force-dynamic";

/** For checking a deployment: does the app reach its database, and how fast? Reveals nothing else. */
export async function GET() {
  const started = Date.now();
  try {
    await getRepository().ping();
    return NextResponse.json({ ok: true, mode: process.env.DATA_MODE ?? "memory", dbMs: Date.now() - started }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
