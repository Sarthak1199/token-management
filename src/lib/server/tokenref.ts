import { createHmac, timingSafeEqual } from "node:crypto";
import { signingSecret } from "./secrets";

const secret = () => signingSecret("TOKEN_COOKIE_SECRET");

/** Opaque signed reference to a token id. Safe to keep in a cookie or localStorage. */
export function signRef(tokenId: string): string {
  const sig = createHmac("sha256", secret()).update(tokenId).digest("base64url");
  return `${tokenId}.${sig}`;
}

export function verifyRef(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const i = ref.lastIndexOf(".");
  if (i < 1) return null;
  const id = ref.slice(0, i);
  const given = Buffer.from(ref.slice(i + 1));
  const expected = Buffer.from(createHmac("sha256", secret()).update(id).digest("base64url"));
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

export const REF_COOKIE = "lg_token";
