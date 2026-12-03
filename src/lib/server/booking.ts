import { z } from "zod";
import { ageSchema, genderSchema, nameSchema, normalisePhone } from "../domain/patient";
import type { BookingState } from "../domain/types";
import type { Repository } from "../repo/types";
import { hit, limits } from "./ratelimit";
import { resolveNow } from "./session";

export type BookError = { code: string; message: string; status: number };

const MIN_FILL_MS = 1500;

export const ALREADY_IN_QUEUE = "You're already in the queue or getting consulted right now.";

export const closedMessages: Record<BookingState, string> = {
  day_closed: "Bookings are closed right now.",
  before_window: "Bookings have not opened yet.",
  early_booking: "",
  open: "",
  bookings_stopped: "No more tokens are being accepted today.",
  paused: "The doctor is not seeing more patients currently. Please reach out to the reception or call 9811728073 for more details.",
};

const bookSchema = z.object({
  phone: z.string(),
  fullName: z.string().optional(),
  age: z.union([z.string(), z.number()]).optional(),
  gender: z.string().optional(),
  marketingConsent: z.boolean().optional(),
  /** Honeypot: real people never fill this. */
  website: z.string().optional(),
  /** How long the form was open, measured in the browser. */
  elapsedMs: z.number().optional(),
});

export async function lookupPhone(repo: Repository, phoneRaw: string, ip: string, now: number) {
  const { maxIp, windowMs } = limits();
  if (!hit(`lookup:ip:${ip}`, maxIp * 2, windowMs, now)) return { error: tooMany() };
  const phone = normalisePhone(phoneRaw);
  if (!phone) return { error: { code: "bad_phone", message: "Enter a 10 digit mobile number", status: 400 } satisfies BookError };
  const patient = await repo.findByPhone(phone);
  // Without OTP anyone could try any number, so this says nothing about the person: only whether
  // the number is already registered. The first name is shown after booking, to the owner of the token.
  return { returning: !!patient };
}

const tooMany = (): BookError => ({ code: "rate_limited", message: "Too many attempts. Please try again in a few minutes.", status: 429 });

export async function bookToken(repo: Repository, raw: unknown, ip: string, now: number) {
  const parsed = bookSchema.safeParse(raw);
  if (!parsed.success) return { error: { code: "bad_request", message: "Please check your details and try again.", status: 400 } satisfies BookError };
  const input = parsed.data;

  const { max, maxIp, windowMs } = limits();
  if (!hit(`book:ip:${ip}`, maxIp, windowMs, now)) return { error: tooMany() };

  // Bots: honeypot filled or form submitted impossibly fast. Pretend it went fine-ish, give nothing.
  if (input.website || (input.elapsedMs !== undefined && input.elapsedMs < MIN_FILL_MS)) {
    return { error: { code: "bad_request", message: "Please take a moment to check your details and try again.", status: 400 } satisfies BookError };
  }

  const phone = normalisePhone(input.phone);
  if (!phone) return { error: { code: "bad_phone", message: "Enter a 10 digit mobile number", status: 400 } satisfies BookError };
  if (!hit(`book:phone:${phone}`, max, windowMs, now)) return { error: tooMany() };

  // Independent reads, started together. Settings are read fresh: a booking must see a switch-off at once.
  const [existing, { result, session, queue }] = await Promise.all([repo.findByPhone(phone), resolveNow(repo, now, { fresh: true })]);
  const closed = (state: BookingState) => ({ error: { code: state, message: closedMessages[state] || closedMessages.day_closed, status: 409 } satisfies BookError });

  // Already in the queue, being seen, or on hold: one token at a time per phone number.
  if (existing && queue.some((t) => t.patientId === existing.id && ["waiting", "serving"].includes(t.status))) {
    return { error: { code: "already_in_queue", message: ALREADY_IN_QUEUE, status: 409 } satisfies BookError };
  }
  if (!result.canBook) return closed(result.state);

  // Only the name is required. Age and gender are optional; blank keeps what is saved.
  const fullNameIn = input.fullName?.trim() ? input.fullName : existing?.fullName;
  const ageBlank = input.age === undefined || String(input.age).trim() === "";
  const genderBlank = !input.gender;
  const name = nameSchema.safeParse(fullNameIn);
  const age = ageBlank ? ({ success: true, data: existing?.age ?? null } as const) : ageSchema.safeParse(input.age);
  const gender = genderBlank ? ({ success: true, data: existing?.gender ?? null } as const) : genderSchema.safeParse(input.gender);
  if (!name.success || !age.success || !gender.success) {
    const fields: Record<string, string> = {};
    if (!name.success) fields.fullName = name.error.issues[0].message;
    if (!age.success) fields.age = age.error.issues[0].message;
    if (!gender.success) fields.gender = gender.error.issues[0].message;
    return { error: { code: "invalid", message: "Please check the highlighted fields.", status: 422, fields } as BookError & { fields: Record<string, string> } };
  }

  const patient = await repo.upsertByPhone(
    phone,
    { fullName: name.data, age: age.data, gender: gender.data, marketingConsent: input.marketingConsent },
    now,
  );

  const issued = await repo.issueToken(session!, patient.id, now, () => {
    // Same rules again at the moment of issuing.
    return result.canBook ? null : result.state;
  });

  if (!issued.ok) {
    const state = issued.reason as BookingState;
    return { error: { code: state, message: closedMessages[state] || "Bookings are closed right now.", status: 409 } satisfies BookError };
  }
  return { token: issued.token, existing: issued.existing };
}

export async function leaveQueue(repo: Repository, tokenId: string, now: number) {
  const t = await repo.getToken(tokenId);
  if (!t || t.status !== "waiting") return false;
  await repo.skipToken(tokenId, now); // leaving the queue is recorded as skipped
  return true;
}
