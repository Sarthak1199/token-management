import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { signingSecret } from "./secrets";

/**
 * One shared staff login for the receptionist and the doctor (no roles).
 *
 * Memory mode (local demo): a built-in demo login works when no env vars are set.
 * Anywhere else: STAFF_USERNAME and STAFF_PASSWORD must be set, or login is disabled.
 * Phase 5 moves the password into Supabase Auth.
 */
export const DEMO_STAFF = { username: "lipy.reception", password: "LipyDesk@2026" };

export const STAFF_COOKIE = "lg_staff";
export const SESSION_DAYS = 30;

const isDemoAllowed = () => (process.env.DATA_MODE ?? "memory") === "memory" && process.env.NODE_ENV !== "production";

const MIN_PASSWORD = 10;

export function staffCredentials(): { username: string; password: string } | null {
  // Pasting into a dashboard often adds a trailing space or line break; ignore those.
  const username = process.env.STAFF_USERNAME?.trim();
  const password = process.env.STAFF_PASSWORD?.trim();
  if (username && password) {
    // A short shared password is easy to guess, so it is refused outside local development.
    if (password.length < MIN_PASSWORD && !isDemoAllowed()) return null;
    return { username, password };
  }
  return isDemoAllowed() ? DEMO_STAFF : null;
}

/** Why login is switched off, for the person fixing the settings (never reveals the values). */
export function loginSetupProblem(): string | null {
  if (staffCredentials()) return null;
  const password = process.env.STAFF_PASSWORD?.trim();
  if (!process.env.STAFF_USERNAME?.trim() || !password) return "Reception login is not set up yet. Set STAFF_USERNAME and STAFF_PASSWORD in the project settings, then redeploy.";
  return `STAFF_PASSWORD is too short. Use at least ${MIN_PASSWORD} characters, then redeploy.`;
}

export const showDemoHint = () => isDemoAllowed() && !(process.env.STAFF_USERNAME && process.env.STAFF_PASSWORD);

/** The key also depends on the current login, so changing the password logs everyone out. */
const key = () => {
  const c = staffCredentials();
  const fingerprint = c ? createHash("sha256").update(`${c.username}\n${c.password}`).digest("hex") : "no-login";
  return `staff:${signingSecret("STAFF_SESSION_SECRET")}:${fingerprint}`;
};
const sign = (v: string) => createHmac("sha256", key()).update(v).digest("base64url");

function safeEqual(a: string, b: string) {
  const x = createHmac("sha256", "cmp").update(a).digest();
  const y = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(x, y);
}

export function checkLogin(username: string, password: string): boolean {
  const c = staffCredentials();
  if (!c) return false;
  // Evaluate both so timing does not reveal which one was wrong.
  const u = safeEqual(username.trim().toLowerCase(), c.username.toLowerCase());
  const p = safeEqual(password, c.password);
  return u && p;
}

/** Signed cookie value: "<expiresAtMs>.<signature>". */
export function makeSession(now = Date.now()): { value: string; maxAge: number } {
  const exp = now + SESSION_DAYS * 86_400_000;
  return { value: `${exp}.${sign(String(exp))}`, maxAge: SESSION_DAYS * 86_400 };
}

export function verifySession(value: string | null | undefined, now = Date.now()): boolean {
  if (!value) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < now) return false;
  return safeEqual(sig, sign(exp));
}

export function readCookie(header: string | null, name: string): string | null {
  const raw = (header ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  return raw ? decodeURIComponent(raw) : null;
}

export const isStaffRequest = (req: Request) => verifySession(readCookie(req.headers.get("cookie"), STAFF_COOKIE));

/**
 * CSRF guard for state-changing staff routes: when the browser says where the request came from,
 * it must be this same site. (The cookie is also SameSite=Lax.)
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === (req.headers.get("host") ?? new URL(req.url).host);
  } catch {
    return false;
  }
}
