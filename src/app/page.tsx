import { cookies } from "next/headers";
import PatientApp from "@/components/PatientApp";
import { statusFor } from "@/lib/server/http";
import { REF_COOKIE, verifyRef } from "@/lib/server/tokenref";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const devNow = typeof sp.devNow === "string" ? sp.devNow : null;
  const cookie = (await cookies()).get(REF_COOKIE)?.value;
  const initial = await statusFor(verifyRef(cookie), devNow);
  return <PatientApp initial={initial} />;
}
