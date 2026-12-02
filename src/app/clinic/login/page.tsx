import { redirect } from "next/navigation";
import LoginForm from "@/components/LoginForm";
import { DEMO_STAFF, showDemoHint } from "@/lib/server/staff-auth";
import { staffLoggedIn } from "@/lib/server/staff-page";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reception Login | Token Management" };

export default async function Login() {
  if (await staffLoggedIn()) redirect("/clinic");
  return <LoginForm demo={showDemoHint() ? DEMO_STAFF : null} />;
}
