"use client";

/**
 * Which side nav the console shell draws (plan c3968cb8 S2): the scope's own
 * (`ScopeSideNav`) while a space or a project is open (`scopeOf`), the
 * pod's (`SideNav`) everywhere else, so leaving the scope brings the
 * console's nav back. The phone drawer follows the same choice.
 *
 * `useSearchParams` sits under a Suspense boundary whose fallback is the
 * pod's nav: the shell never waits on it.
 */
import { Suspense, type ComponentProps } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { NavDrawer, SideNav } from "../side-nav";
import { scopeOf } from "./scope";
import { ScopeNavDrawer, ScopeSideNav } from "./scope-side-nav";

function useShellScope() {
  return scopeOf(usePathname() ?? "", useSearchParams());
}

function ShellSideNavInner() {
  const scope = useShellScope();
  // Keyed by scope: a new space starts from its own state.
  return scope ? (
    <ScopeSideNav key={`${scope.kind}:${scope.id}`} scope={scope} />
  ) : (
    <SideNav />
  );
}

export function ShellSideNav() {
  return (
    <Suspense fallback={<SideNav />}>
      <ShellSideNavInner />
    </Suspense>
  );
}

type DrawerProps = ComponentProps<typeof NavDrawer>;

function ShellNavDrawerInner(props: DrawerProps) {
  const scope = useShellScope();
  return scope ? (
    <ScopeNavDrawer
      key={`${scope.kind}:${scope.id}`}
      scope={scope}
      isOpen={props.isOpen}
      onClose={props.onClose}
    />
  ) : (
    <NavDrawer {...props} />
  );
}

export function ShellNavDrawer(props: DrawerProps) {
  return (
    <Suspense fallback={<NavDrawer {...props} />}>
      <ShellNavDrawerInner {...props} />
    </Suspense>
  );
}
