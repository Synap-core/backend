"use client";

/**
 * The console the viewer is shown, as the proxy found it (the role and "View
 * as" headers, read by the `(admin)` layout). It decides what the nav, the ⌘K
 * palette and Home OFFER — never what data is readable: every procedure
 * behind those re-checks the session and role server-side, so a forged role
 * only shows links that 403.
 */

import { createContext, useContext, type ReactNode } from "react";
import type { ConsoleRole, ViewAs } from "../../../lib/route-policy";

// Default to the smaller console: a component rendered outside the provider
// must never offer admin pages.
const ConsoleRoleContext = createContext<ConsoleRole>("member");
const ViewAsContext = createContext<ViewAs>({
  podRole: null,
  viewAs: "member",
});

export function ConsoleRoleProvider({
  role,
  view,
  children,
}: {
  role: ConsoleRole;
  /** Who they are and the level they view as; just the role where unknown. */
  view?: ViewAs;
  children: ReactNode;
}) {
  return (
    <ConsoleRoleContext.Provider value={role}>
      <ViewAsContext.Provider value={view ?? { podRole: null, viewAs: role }}>
        {children}
      </ViewAsContext.Provider>
    </ConsoleRoleContext.Provider>
  );
}

/** The console shown: what a page offers is decided by this. */
export function useConsoleRole(): ConsoleRole {
  return useContext(ConsoleRoleContext);
}

/**
 * The viewer's pod role and the level they view the console as (decision
 * 7020a986): for the "View as" choice itself, and the few things only an
 * owner is shown. `podRole` is who they ARE, whatever they view as.
 */
export function useViewAs(): ViewAs {
  return useContext(ViewAsContext);
}
