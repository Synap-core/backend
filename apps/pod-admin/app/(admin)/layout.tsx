import { headers } from "next/headers";
import type { ReactNode } from "react";
import {
  CONSOLE_POD_ROLE_HEADER,
  CONSOLE_ROLE_HEADER,
  CONSOLE_UNSETTLED_HEADER,
  CONSOLE_VIEW_AS_HEADER,
  parseConsoleRole,
  parseViewAs,
} from "../../lib/route-policy";
import { AdminShell } from "./components/admin-shell";

/**
 * `(admin)` layout — wraps every console page in TopNav + the side nav, the
 * person's own Settings pages included (their gate is by address,
 * `route-policy.ts`), so the shell stays mounted between them. A recovery
 * lands on `/settings/security`: the shell reads no address and refuses
 * nobody, and with no role stamped it draws a member's console.
 *
 * Server-renders the chrome and pulls the viewer's identity and role from
 * headers the proxy injects (`x-pod-admin-email`, `x-pod-console-role`).
 * The role, and the level they chose to view as, only shape what is offered;
 * every read behind the pages is gated server-side regardless. Next keeps
 * this layout between its pages, so when the pod did not answer, the shell
 * asks for it again (`use-ask-role-again.ts`). The shell is a client
 * component because its refresh, search and drawer need browser APIs.
 */

export default async function AdminLayout({
  children,
}: {
  children: ReactNode;
}) {
  const h = await headers();
  const operatorEmail = h.get("x-pod-admin-email") ?? undefined;
  const operatorName = h.get("x-pod-admin-name") ?? undefined;
  const role = parseConsoleRole(h.get(CONSOLE_ROLE_HEADER));
  const view = parseViewAs(
    h.get(CONSOLE_POD_ROLE_HEADER),
    h.get(CONSOLE_VIEW_AS_HEADER)
  );

  // Pod host — read from the inbound `host` header (works in any deploy
  // shape: dev :4040, prod *.synap.live, custom domain).
  const podHost = h.get("host") ?? undefined;

  return (
    <AdminShell
      operatorEmail={operatorEmail}
      operatorName={operatorName}
      podHost={podHost}
      role={role}
      view={view}
      unsettled={h.get(CONSOLE_UNSETTLED_HEADER) === "1"}
    >
      {children}
    </AdminShell>
  );
}
