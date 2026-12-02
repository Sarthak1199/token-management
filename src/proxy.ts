import { NextResponse, type NextRequest } from "next/server";

/**
 * Optional: serve the customer page and the reception page on two different links from this one
 * project. Set both env vars to the two hostnames (no https://), for example
 *   CUSTOMER_HOST=lipygupta-token.vercel.app
 *   STAFF_HOST=lipygupta-reception.vercel.app
 * The reception host shows the reception login at its root; the customer host never serves reception.
 * With neither set, everything works on one link: customer at "/", reception at "/clinic".
 */
export function proxy(req: NextRequest) {
  const staffHost = process.env.STAFF_HOST;
  const customerHost = process.env.CUSTOMER_HOST;
  const host = (req.headers.get("host") ?? "").toLowerCase();
  const { pathname } = req.nextUrl;

  if (customerHost && host === customerHost.toLowerCase() && (pathname.startsWith("/clinic") || pathname.startsWith("/api/staff"))) {
    return new NextResponse("Not found", { status: 404 });
  }
  if (staffHost && host === staffHost.toLowerCase()) {
    if (pathname === "/") return NextResponse.rewrite(new URL("/clinic", req.url));
    const staffOnly = pathname.startsWith("/clinic") || pathname.startsWith("/api/staff") || pathname === "/privacy";
    if (!staffOnly) return new NextResponse("Not found", { status: 404 });
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/|favicon.ico|logo.webp|steps/).*)"] };
