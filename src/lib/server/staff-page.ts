import { cookies } from "next/headers";
import { STAFF_COOKIE, verifySession } from "./staff-auth";

/** For reception pages: is there a valid staff login cookie? */
export async function staffLoggedIn(): Promise<boolean> {
  return verifySession((await cookies()).get(STAFF_COOKIE)?.value);
}
