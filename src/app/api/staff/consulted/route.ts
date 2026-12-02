import { buildConsulted, consultedQuerySchema } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";

/**
 * Patients who have finished their consultation.
 * ?range=today (default) | 7d | 30d | custom&from=YYYY-MM-DD&to=YYYY-MM-DD
 */
export const GET = (req: Request) =>
  staffRoute(req, async ({ repo, now, url }) => ({
    consulted: await buildConsulted(repo, consultedQuerySchema.parse(Object.fromEntries(url.searchParams)), now),
  }));
