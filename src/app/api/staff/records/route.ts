import { buildPatients, buildVisits, recordsQuerySchema } from "@/lib/server/records";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";

/**
 * Read-only records for the Database tab.
 *   ?view=visits   every token (any state) with the patient's details, by visit date
 *   ?view=patients every registered patient with visit counts, by registration date
 * plus ?range=today (default) | 7d | 30d | custom&from=YYYY-MM-DD&to=YYYY-MM-DD
 */
export const GET = (req: Request) =>
  staffRoute(req, async ({ repo, now, url }) => {
    const q = recordsQuerySchema.parse(Object.fromEntries(url.searchParams));
    return { records: q.view === "patients" ? await buildPatients(repo, q, now) : await buildVisits(repo, q, now) };
  });
