/**
 * /open/:type/:id — the signed-in web page for one object (`HOST_TYPES`), or a
 * card that names it.
 *
 * Auth: middleware enforces a valid Kratos session (no pod_admin role required —
 * every read door is user-floored and re-checks access server-side). `/open/*`
 * is in the `isSelfService` allowlist in `proxy.ts`, so an unauthenticated
 * visitor is bounced to `/login?return=/open/<type>/<id>` and comes back.
 *
 * Mostly read-only: the acts are the de-escalating ones (pause a rule, cancel
 * a session or a run, disconnect an agent), a session's owner-only run again /
 * revert, archiving a template, and turning a capability's verbs on — each
 * re-gated by its own door. A document's body and a conversation's latest
 * messages read here too. Authoring and replying are not on this page.
 * Known bounce kinds (proposal, settings, …)
 * never pretend to render here; a space opens on its Home for a member
 * (decision 0aff1d8a), its map a tab away (the link's `?layer=` opens on
 * it), and a project opens on its Home too (lane G2).
 *
 * `?flowType=` addresses a run (`{flowType, id}`); the public route forwards
 * it and the run page falls back to the resolver without it. `?surface=`
 * opens an object's page on one surface attached to it (Surfaces P3).
 * `?print=1` opens a document's print view (its Share → Download a copy).
 */

import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  CONSOLE_POD_ROLE_HEADER,
  CONSOLE_ROLE_HEADER,
  CONSOLE_VIEW_AS_HEADER,
  opensHome,
  parseViewAs,
  stampedConsoleRole,
} from "../../../../lib/route-policy";
import { OpenSurface } from "./OpenSurface";
import { CommandBarRole } from "../../../_lib/command-bar/command-bar";
import {
  openDocumentTitle,
  openRedirect,
  parseOpenParams,
  parseOpenPrintParam,
  parseOpenSurfaceParam,
} from "../../open-params";
import { packageUpdateOpenPath } from "../../open-model";
import { opensNormal } from "../../../_lib/object/views/versions-address";
import { parseMapLayer } from "../../../_lib/space-map/layer";

export const dynamic = "force-dynamic";

interface OpenPageProps {
  params: Promise<{ type: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Kinds whose page offers a pod admin something more (a space's or an
 * agent's console page, a template's space named from every space, pod-wide
 * verbs to turn on, removing an agent). It only shapes what is OFFERED —
 * every act re-checks the role server-side.
 */
const ROLE_AWARE_KINDS: ReadonlySet<string> = new Set([
  "workspace",
  "project",
  "playbook",
  "automation",
  "capability",
  "agent",
]);

export async function generateMetadata({
  params,
}: OpenPageProps): Promise<Metadata> {
  const { type, id } = await params;
  return { title: openDocumentTitle(parseOpenParams(type, id)) };
}

export default async function OpenPage({
  params,
  searchParams,
}: OpenPageProps) {
  const { type, id } = await params;
  const query = await searchParams;
  const { flowType, surface, layer, tab, print, space, subject } = query;
  // `/open/update/<slug>`: one template update's Review page.
  const update = packageUpdateOpenPath([type, id], space);
  if (update) redirect(update);
  const parsed = parseOpenParams(type, id);
  const h = await headers();
  // The console the reader is shown, stamped by the proxy ("View as"
  // included); null when the pod did not say. `/open` is self-service: it
  // gates nothing here. Read for two things: the Synap mark leads Home only
  // for a member or an admin (`opensHome`), and the role-aware kinds (a space's, a project's
  // and an agent's console pages are pod-admin only, so a member stays on
  // `/open`: a space's or a project's Home, an agent's receiver page,
  // `openRedirect`).
  const role = stampedConsoleRole(h.get(CONSOLE_ROLE_HEADER));
  const viewerIsPodAdmin =
    parsed.status !== "not-found" &&
    ROLE_AWARE_KINDS.has(parsed.type) &&
    role === "admin";
  // The review surface lives at /proposal/:id, a space's page at
  // /workspaces/:id (on its map, with the link's `?layer=`), a project's at
  // /projects/:id (on its Home), an agent's at /agents/:id: don't draw a card
  // for any.
  const focus = parseMapLayer(layer);
  const to = openRedirect(parsed, viewerIsPodAdmin, focus, {
    surface: parseOpenSurfaceParam(surface),
    tab: typeof tab === "string" ? tab : null,
    subject,
    normal: opensNormal(
      Object.entries(query).flatMap(([name, value]) =>
        typeof value === "string" ? [[name, value] as const] : []
      )
    ),
  });
  if (to) redirect(to);
  // Same identity plumbing as /proposal: an object link arriving from an
  // email or a CLI must say which pod it belongs to before it shows content.
  return (
    <>
      {/* The command bar offers what this reader's console does: `member`
          when the pod gave no answer (`_lib/command-bar`). */}
      <CommandBarRole
        role={role ?? "member"}
        view={parseViewAs(
          h.get(CONSOLE_POD_ROLE_HEADER),
          h.get(CONSOLE_VIEW_AS_HEADER)
        )}
      />
      <OpenSurface
        parsed={parsed}
        flowType={typeof flowType === "string" ? flowType : undefined}
        surface={parseOpenSurfaceParam(surface)}
        print={parseOpenPrintParam(print)}
        viewerIsPodAdmin={viewerIsPodAdmin}
        layer={focus}
        podHost={h.get("host") ?? undefined}
        identity={h.get("x-pod-admin-email") ?? undefined}
        canGoHome={opensHome(role)}
      />
    </>
  );
}
