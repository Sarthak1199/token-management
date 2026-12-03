import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getRepository } from "../repo";
import type { Repository } from "../repo/types";
import { serverNow } from "./clock";
import { BodyError, devNowFrom, noStore, readJson } from "./http";
import { isStaffRequest, sameOrigin } from "./staff-auth";
import { buildStaffState, StaffError } from "./staff";

type Ctx = { repo: Repository; now: number; body: unknown; url: URL };

const fail = (code: string, message: string, status: number, extra: object = {}) =>
  NextResponse.json({ code, message, ...extra }, { status, headers: noStore });

/**
 * Wraps a staff route: login required, same-origin for changes, input errors as friendly JSON.
 * After a change it returns the fresh reception state, so the screen updates from one response.
 */
export async function staffRoute(req: Request, work?: (c: Ctx) => Promise<unknown>) {
  if (!isStaffRequest(req)) return fail("unauthorized", "Please log in again.", 401);
  const mutating = req.method !== "GET";
  if (mutating && !sameOrigin(req)) return fail("forbidden", "This request was blocked.", 403);

  const repo = getRepository();
  const now = serverNow(devNowFrom(req));
  try {
    let result: unknown;
    if (work) {
      const body = mutating ? await readJson(req) : undefined;
      result = await work({ repo, now, body, url: new URL(req.url) });
    }
    // A GET that only reads (history) does not need to rebuild the whole reception state.
    const readOnlyPayload = req.method === "GET" && work;
    return NextResponse.json({ ok: true, ...((result as object) ?? {}), ...(readOnlyPayload ? {} : { state: await buildStaffState(repo, now) }) }, { headers: noStore });
  } catch (e) {
    if (e instanceof BodyError) return fail("bad_body", e.message, e.status);
    if (e instanceof StaffError) return fail(e.code, e.message, e.status);
    if (e instanceof ZodError) return fail("invalid", e.issues[0]?.message ?? "Please check the values.", 422);
    throw e;
  }
}
