/**
 * `/open/<id>` — the resolver page for an id that arrived WITHOUT a kind.
 *
 * Every MCP tool result and create response links `${PUBLIC_URL}/open/<id>`.
 * The public route can only type what changes its own HTTP answer, so for a
 * human browser it 302s every other uuid here (`apps/api/src/open-dispatch.ts`,
 * `podAdminResolveTarget`). This page asks `diagnose.resolveOpen` — the
 * user-floored "what is this id?" door the desktop uses — WITH the reader's
 * cookie, then replaces itself with `/open/<kind>/<id>` (hosted, or the named
 * "opens in the app" card) or `/proposal/<id>`.
 *
 * The question is asked HERE, on the server, and an openable answer is a
 * redirect before any page is sent: asked from the browser it cost the page's
 * boot, a round trip and a client navigation before the object's own reads
 * could start (MEASURED 11 Dec 2026, /open/<bento view>: the view's reads
 * started 1.1 s after the answer came back). Any other outcome (not a uuid,
 * nothing you can see, a failed lookup) is the client page's to say, with the
 * server's answer handed over so it is not asked twice.
 *
 * WHY the segment is called `type`: Next.js requires one slug name per level,
 * and `/open/[type]/[id]` already owns this one. Here the single segment IS
 * the id.
 */

import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  openPathForResolved,
  packageUpdateOpenPath,
  withLinkTab,
  type ResolvedOpen,
} from "../open-model";
import { callPodQuery } from "../../../lib/pod-trpc";
import { isUuid } from "../../../lib/format";
import { ReceiverIdentityProvider } from "../../_lib/receiver-shell";
import { ResolveOpen } from "./resolve-open";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Opening…" };

export default async function OpenBareIdPage({
  params,
  searchParams,
}: {
  params: Promise<{ type: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { type: id } = await params;
  // `/open/updates` is a keyword, not an id: Marketplace › Updates.
  const updates = packageUpdateOpenPath([id]);
  if (updates) redirect(updates);
  const h = await headers();
  const trimmed = id.trim();
  const read = isUuid(trimmed)
    ? await callPodQuery<ResolvedOpen>(
        "diagnose.resolveOpen",
        { id: trimmed },
        h
      )
    : null;
  const resolved = read?.ok ? read.data : undefined;
  const target = withLinkTab(
    resolved ? openPathForResolved(resolved) : null,
    (await searchParams)?.tab
  );
  if (target) redirect(target);
  return (
    <ReceiverIdentityProvider
      podHost={h.get("host") ?? undefined}
      identity={h.get("x-pod-admin-email") ?? undefined}
    >
      <ResolveOpen id={trimmed} initial={resolved} />
    </ReceiverIdentityProvider>
  );
}
