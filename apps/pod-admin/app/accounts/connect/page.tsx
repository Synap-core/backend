/**
 * /accounts/connect — retired as a page (founder, 23 Dec 2026: ONE Sources
 * page, no second place to connect an account). Every old link ends on the
 * one connect step, "Add a source" at its service step
 * (`/sources/add?step=service&service=<id>`), keeping the params the link
 * carries (`_lib/landing-model.ts`). Kept as a redirect so an AI's earlier
 * ask, a skill and a bookmark still land somewhere. Never `/connect`: that
 * route mints keys.
 */

import { redirect } from "next/navigation";
import { readLandingParams, sourcesConnectPath } from "./_lib/landing-model";

export const dynamic = "force-dynamic";

export default async function AccountsConnectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<never> {
  const p = readLandingParams(await searchParams);
  redirect(
    sourcesConnectPath({
      service: p.service,
      askId: p.askId,
      ask: p.ask,
      proposalId: p.proposalId,
      returnTo: p.returnTo,
    })
  );
}
