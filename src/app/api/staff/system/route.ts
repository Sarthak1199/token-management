import { z } from "zod";
import { setSystem } from "@/lib/server/staff";
import { staffRoute } from "@/lib/server/staff-http";

export const dynamic = "force-dynamic";
/** Token system On/Off switch. Off pauses new tokens; people already in the queue keep their place. */
export const POST = (req: Request) => staffRoute(req, ({ repo, body }) => setSystem(repo, z.object({ on: z.boolean() }).parse(body).on));
