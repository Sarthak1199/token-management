/** Read one cookie from a Cookie header. A malformed value (for example a lone "%") gives null, never an error. */
export function readCookie(header: string | null, name: string): string | null {
  const raw = (header ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}
