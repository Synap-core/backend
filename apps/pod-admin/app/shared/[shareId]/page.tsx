/**
 * /shared/[shareId] — one page somebody shared with this person by name. Any
 * signed-in account may open the address (`lib/route-policy.ts`); the pod
 * answers only the account the share names (`shares.openPage`).
 */

import type { Metadata } from "next";
import { SharedPage } from "../../_lib/shared-page/shared-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Shared page",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function SharedPageRoute({
  params,
}: {
  params: Promise<{ shareId: string }>;
}) {
  const { shareId } = await params;
  return <SharedPage shareId={shareId} />;
}
