import { isStaffRequest } from "@/lib/server/staff-auth";
import { qrPng, qrSvg } from "@/lib/server/qr";

export const dynamic = "force-dynamic";

/** The permanent clinic QR. ?format=svg|png, add &download=1 to save it as a file. */
export async function GET(req: Request) {
  if (!isStaffRequest(req)) return new Response("Please log in again.", { status: 401 });
  const url = new URL(req.url);
  const png = url.searchParams.get("format") === "png";
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (url.searchParams.get("download")) headers["Content-Disposition"] = `attachment; filename="lipy-gupta-token-qr.${png ? "png" : "svg"}"`;
  if (png) return new Response(new Uint8Array(await qrPng()), { headers: { ...headers, "Content-Type": "image/png" } });
  return new Response(await qrSvg(), { headers: { ...headers, "Content-Type": "image/svg+xml" } });
}
