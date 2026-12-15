"use client";

/**
 * The viewer's console role, as the proxy found it (`x-pod-console-role`,
 * read by the `(admin)` layout). It decides what the nav, the ⌘K palette and
 * Home OFFER — never what data is readable: every procedure behind those
 * re-checks the session and role server-side, so a forged role only shows
 * links that 403.
 */

import { createContext, useContext, type ReactNode } from "react";
import type { ConsoleRole, OperationsChoice } from "../../../lib/route-policy";

// Default to the smaller console: a component rendered outside the provider
// must never offer admin pages.
const ConsoleRoleContext = createContext<ConsoleRole>("member");

export function ConsoleRoleProvider({
  role,
  children,
}: {
  role: ConsoleRole;
  children: ReactNode;
}) {
  return (
    <ConsoleRoleContext.Provider value={role}>
      {children}
    </ConsoleRoleContext.Provider>
  );
}

export function useConsoleRole(): ConsoleRole {
  return useContext(ConsoleRoleContext);
}

/**
 * The pod OWNER's own "Show pod operations" choice (`on` / `off`), as the
 * proxy stamped it (`x-pod-console-operations`, founder 15 Dec 2026); null for
 * anyone else, so only an owner is offered the switch. It is NOT the role:
 * with operations off the owner is shown the member console and keeps every
 * owner power.
 */
const OwnerOperationsContext = createContext<OperationsChoice | null>(null);

export function OwnerOperationsProvider({
  choice,
  children,
}: {
  choice: OperationsChoice | null;
  children: ReactNode;
}) {
  return (
    <OwnerOperationsContext.Provider value={choice}>
      {children}
    </OwnerOperationsContext.Provider>
  );
}

export function useOwnerOperations(): OperationsChoice | null {
  return useContext(OwnerOperationsContext);
}
