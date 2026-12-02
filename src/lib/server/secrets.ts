/**
 * Signing secrets for cookies. Anywhere but local development they must be set to a long random
 * string, otherwise the app refuses to sign anything (a guessable default would let anyone forge
 * a staff login or someone else's token).
 */
export function signingSecret(name: "TOKEN_COOKIE_SECRET" | "STAFF_SESSION_SECRET"): string {
  const v = process.env[name];
  if (v && v.length >= 16) return v;
  if (process.env.NODE_ENV === "production") {
    throw new Error(`${name} must be set to a random string of at least 16 characters.`);
  }
  return "dev-only-secret-not-for-production";
}
