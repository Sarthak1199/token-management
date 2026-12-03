type Bucket = number[];
const buckets = new Map<string, Bucket>();
const STALE_MS = 60 * 60_000;

/** Drop keys nobody has touched for an hour, so the map cannot grow forever. */
function prune(now: number) {
  for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > STALE_MS) buckets.delete(k);
}

/** Simple in-memory sliding window. Phase 7 swaps this for a shared store. */
export function hit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  if (buckets.size > 5000) prune(now);
  const recent = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    buckets.set(key, recent);
    return false;
  }
  recent.push(now);
  buckets.set(key, recent);
  return true;
}

/** Has this key already used up its allowance in the window? Looks only; does not count. */
export function isLimited(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  return (buckets.get(key) ?? []).filter((t) => now - t < windowMs).length >= max;
}

export function resetRateLimits() {
  buckets.clear();
}

export const limits = () => ({
  /** Per phone number. */
  max: Number(process.env.RATE_LIMIT_MAX ?? 5),
  /** Per IP. Higher, because the clinic Wi-Fi and mobile carriers put many patients behind one address. */
  maxIp: Number(process.env.RATE_LIMIT_IP_MAX ?? 40),
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MIN ?? 10) * 60_000,
});
