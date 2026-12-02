import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => staffRoute(req);
