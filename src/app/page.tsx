import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import PipelineBoard from "@/components/pipeline-board";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const email = await getCurrentUser();
  if (!email) redirect("/login");
  return <PipelineBoard email={email} />;
}
