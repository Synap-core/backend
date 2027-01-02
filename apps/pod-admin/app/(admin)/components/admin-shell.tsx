"use client";

/**
 * Client-side wrapper for the console layout. Owns the cross-cut state the
 * chrome shares:
 *
 *   1. `navOpen` — the phone nav drawer (< md).
 *
 * The ⌘K command bar is NOT here: it is mounted once for every signed-in
 * page, `/open` included, in the root providers (`app/_lib/command-bar`).
 * This shell reports the console it shows to it, and its search triggers open
 * it.
 *
 * Above every page: the new devices asking the signed-in person to confirm
 * it's them ("Add this device", founder decision of 9 Nov 2026), so a
 * device they already use sees the request wherever they are. Nothing is
 * drawn when nobody asks.
 *
 * The TopNav reads operator email + pod host from the parent server
 * layout (cookie / header — not state), and gets the search and drawer
 * triggers as props. The viewer's role arrives the same
 * way, with the level they chose to view as (`view-as.tsx`, a banner while it
 * is below their own), and is provided to the nav, palette and Home through
 * `ConsoleRoleProvider`.
 *
 * The side nav and the phone drawer are Settings' own on a page of Settings,
 * the scope's own while a space or a project is open, the pod's everywhere
 * else (`scope-nav/shell-nav.tsx`). The person's own pages
 * (`/my-devices`, `/settings/security`) are drawn in it too, so it must draw
 * with no role and in a recovery session.
 */

import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { settingsHref } from "../../../lib/console-nav";
import type { ConsoleRole, ViewAs } from "../../../lib/route-policy";
import { DeviceLinkRequests } from "../../_lib/presence/device-link/DeviceLinkRequests";
import { BesideHost } from "../../_lib/beside/beside-host";
import { BesideSlot } from "../../_lib/beside/beside-panel";
import { useDesktopWindow } from "../../_lib/desktop-window";
import {
  useCommandBar,
  useCommandBarRole,
} from "../../_lib/command-bar/command-bar";
import { AllSettingsButton } from "./scope-nav/settings-side-nav";
import { ShellNavDrawer, ShellSideNav } from "./scope-nav/shell-nav";
import { TopNav } from "./top-nav";
import {
  ConsoleRoleProvider,
  useConsoleRole,
  useViewAs,
} from "./side-nav-role";
import { useAskRoleAgain } from "./use-ask-role-again";
import { useAttentionLive } from "./use-attention-live";
import { ViewAsBanner } from "./view-as";

/**
 * Operator identity context — exposes the signed-in operator's email to
 * any client component below the AdminShell. The email is injected
 * server-side from `proxy.ts` (`x-pod-admin-email`) and threaded
 * through the layout so action handlers (e.g. Members → Remove user) can
 * compare against the target row to disable destructive self-actions.
 */
const OperatorEmailContext = createContext<string | undefined>(undefined);

export function useOperatorEmail(): string | undefined {
  return useContext(OperatorEmailContext);
}

interface AdminShellProps {
  operatorEmail?: string;
  operatorName?: string;
  podHost?: string;
  role: ConsoleRole;
  /** Their pod role and the level they view the console as. */
  view: ViewAs;
  /** The pod left a read unanswered: `role` is a stand-in, ask again. */
  unsettled?: boolean;
  children: ReactNode;
}

export function AdminShell({
  operatorEmail,
  operatorName,
  podHost,
  role,
  view,
  unsettled = false,
  children,
}: AdminShellProps) {
  const [navOpen, setNavOpen] = useState(false);
  const closeNav = useCallback(() => setNavOpen(false), []);
  // The person's sign-in page draws the requests itself, a failed read
  // included: never twice.
  const ownRequests = usePathname() === settingsHref("profile");
  // One window of the desktop app: the page alone. What waits for the person
  // (a device asking to be let in) stays, it is not a bar.
  const pageOnly = useDesktopWindow();
  const bar = useCommandBar();
  const openSearch = useCallback(() => bar?.open(), [bar]);
  // The needs-you reads refresh when the pod says what they count changed
  // (one socket per tab, decision 9e1e17fb).
  useAttentionLive();
  useAskRoleAgain(unsettled);

  return (
    <ConsoleRoleProvider role={role} view={view}>
      <ConsoleRoleToCommandBar />
      <OperatorEmailContext.Provider value={operatorEmail}>
        {/* The host holds the whole shell, the top bar and the nav
              drawer too: a chat row in the drawer (640 to 768 px) opens
              its room beside like the side nav's (`app/_lib/beside`). */}
        <BesideHost email={operatorEmail} canSwitchOff>
          <div className="flex h-dvh min-h-0 flex-col">
            {!pageOnly && (
              <TopNav
                operatorEmail={operatorEmail}
                operatorName={operatorName}
                podHost={podHost}
                onOpenSearch={openSearch}
                onOpenNav={() => setNavOpen(true)}
              />
            )}
            <div className="flex min-h-0 flex-1">
              {!pageOnly && <ShellSideNav />}
              <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
                <ViewAsBanner />
                {ownRequests ? null : <DeviceLinkRequests placement="banner" />}
                {!pageOnly && (
                  <AllSettingsButton onOpen={() => setNavOpen(true)} />
                )}
                {children}
              </main>
              {/* An object a page opens, beside it (`app/_lib/beside`). */}
              <BesideSlot placement="shell" />
            </div>
            {!pageOnly && (
              <ShellNavDrawer
                isOpen={navOpen}
                onClose={closeNav}
                onOpenSearch={openSearch}
                podHost={podHost}
                operatorEmail={operatorEmail}
                operatorName={operatorName}
              />
            )}
          </div>
        </BesideHost>
      </OperatorEmailContext.Provider>
    </ConsoleRoleProvider>
  );
}

/** The console this shell shows, told to the bar. */
function ConsoleRoleToCommandBar() {
  useCommandBarRole(useConsoleRole(), useViewAs());
  return null;
}
