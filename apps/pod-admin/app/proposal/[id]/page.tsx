/**
 * /proposal/[id] — the web review surface for a single governed proposal.
 *
 * This is the MAIN view an AI-sent review link lands on: the pod's `/open/<id>`
 * deep-link (served by the Hono API) 302s a `proposal` here, so accept /
 * reject / modify happen on this page.
 *
 * Auth: middleware enforces a valid Kratos session (no pod_admin role required —
 * a proposal reviewer is usually a workspace editor; `proposals.get`/`.approve`
 * re-check editor role server-side). `/proposal/*` is in the `isSelfService`
 * allowlist in `proxy.ts`, so an unauthenticated visitor is bounced to
 * `/login?return=/proposal/<id>` and comes straight back.
 *
 * v1 renders a compact, stack-native (HeroUI) view. The richer per-kind diff
 * rendering (the shared `@synap-core/proposal-ui` renderer) is a later upgrade
 * once those packages are published to the registry pod-admin consumes.
 */

import { headers } from "next/headers";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import {
  CONSOLE_ROLE_HEADER,
  opensHome,
  stampedConsoleRole,
} from "../../../lib/route-policy";
import { ProposalReview } from "./ProposalReview";
import { readSheetParams } from "./sheet-model";
import { ReceiverBeside } from "../../_lib/beside/beside-panel";

export const dynamic = "force-dynamic";

interface ProposalPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ProposalPage({
  params,
  searchParams,
}: ProposalPageProps) {
  const { id } = await params;
  // `?details=1` keeps the full request card: without it a request about one
  // existing object opens on that object (`proposalOpenPath`).
  const sp = await searchParams;
  const { details } = sp;
  // `?sheet=1`: the compact confirm sheet an app opens in a popup.
  const sheet = readSheetParams(sp);
  // Same header plumbing the (admin) layout uses. A decision surface reached
  // from an email has to say WHICH pod it speaks for and who the reader is
  // signed in as — without that, a legitimate approval request is
  // indistinguishable from a phishing page.
  const h = await headers();
  // The console the reader is shown, stamped by the proxy ("View as"
  // included): the page offers only that console's doors (a space it names,
  // as a provenance link). It gates nothing here; the pod gave no answer →
  // the member's page.
  const stamped = stampedConsoleRole(h.get(CONSOLE_ROLE_HEADER));
  const role = stamped ?? "member";
  const identity = h.get("x-pod-admin-email") ?? undefined;
  if (sheet) {
    // The sheet is the pod's own view and nothing else: no room beside it, no
    // door into the console, and (proxy) never inside a frame.
    return (
      <ConsoleRoleProvider role={role}>
        <ProposalReview
          proposalId={id}
          details
          podHost={h.get("host") ?? undefined}
          identity={identity}
          canGoHome={false}
          sheet={sheet}
        />
      </ConsoleRoleProvider>
    );
  }
  return (
    <ConsoleRoleProvider role={role}>
      {/* A room the request names (an outbound message's) opens beside the
          review, as in the console (`app/_lib/beside`). */}
      <ReceiverBeside email={identity} canSwitchOff={opensHome(stamped)}>
        <ProposalReview
          proposalId={id}
          details={details === "1"}
          podHost={h.get("host") ?? undefined}
          identity={identity}
          canGoHome={opensHome(stamped)}
        />
      </ReceiverBeside>
    </ConsoleRoleProvider>
  );
}
