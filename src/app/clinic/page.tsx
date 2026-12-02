import { redirect } from "next/navigation";
import ClinicApp from "@/components/ClinicApp";
import { Footer } from "@/components/StaticSections";
import { getRepository } from "@/lib/repo/memory";
import { serverNow } from "@/lib/server/clock";
import { buildStaffState } from "@/lib/server/staff";
import { staffLoggedIn } from "@/lib/server/staff-page";

export const dynamic = "force-dynamic";

export default async function Clinic({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!(await staffLoggedIn())) redirect("/clinic/login");
  const sp = await searchParams;
  const devNow = typeof sp.devNow === "string" ? sp.devNow : null;
  return (
    <>
      <ClinicApp initial={await buildStaffState(getRepository(), serverNow(devNow))} />
      <Footer />
    </>
  );
}
