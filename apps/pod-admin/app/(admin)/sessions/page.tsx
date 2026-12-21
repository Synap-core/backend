/**
 * /sessions?root=<id> — Sessions: every session opened under one root, branch
 * by branch (a Collection page: header, then the tree). Reached from a session
 * page's Sub-sessions ("Open all branches"). The Jobs list left the console
 * (founder, 16 Nov 2026), so a bare `/sessions` still lands on Home, and
 * `/sessions?focus=<id>` on its object (`WORK_MOVED_TO_APP`).
 */

import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageFallback } from "../components/page-header";
import { SessionsPage } from "./_lib/sessions-page";

export const dynamic = "force-dynamic";

export default async function Sessions({
  searchParams,
}: {
  searchParams: Promise<{ root?: string | string[] }>;
}) {
  const { root } = await searchParams;
  if (typeof root !== "string" || !root) redirect("/home");
  return (
    <Suspense fallback={<PageFallback />}>
      <SessionsPage root={root} />
    </Suspense>
  );
}
