"use client";

/**
 * Which side nav the console shell draws: Settings' own (`SettingsSideNav`)
 * on an address of Settings (decision 7020a986); the scope's own
 * (`ScopeSideNav`, plan c3968cb8 S2) while a space or a project is open
 * (`scopeOf`); the pod's (`SideNav`) everywhere else, so leaving either
 * brings the console's nav back. The phone drawer follows the same choice.
 *
 * `useSearchParams` sits under a Suspense boundary whose fallback is the
 * pod's nav: the shell never waits on it. Settings is decided by the path
 * alone, above that boundary.
 */
import { Suspense, useEffect, type ComponentProps } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { isSettingsPath } from "../../../../lib/console-nav";
import { NavDrawer, SideNav } from "../side-nav";
import { scopeOf } from "./scope";
import { ScopeNavDrawer, ScopeSideNav } from "./scope-side-nav";
import { keepCameFrom } from "./settings-came-from";
import { SettingsNavDrawer, SettingsSideNav } from "./settings-side-nav";

function useInSettings(): boolean {
  return isSettingsPath(usePathname() ?? "");
}

function useShellScope() {
  return scopeOf(usePathname() ?? "", useSearchParams());
}

function ShellSideNavInner() {
  const scope = useShellScope();
  const pathname = usePathname() ?? "";
  const query = useSearchParams()?.toString();
  // Settings leads back here.
  useEffect(
    () => keepCameFrom(query ? `${pathname}?${query}` : pathname),
    [pathname, query]
  );
  // Keyed by scope: a new space starts from its own state.
  return scope ? (
    <ScopeSideNav key={`${scope.kind}:${scope.id}`} scope={scope} />
  ) : (
    <SideNav />
  );
}

export function ShellSideNav() {
  if (useInSettings()) return <SettingsSideNav />;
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
  if (useInSettings()) {
    return (
      <SettingsNavDrawer
        isOpen={props.isOpen}
        onClose={props.onClose}
        onOpenSearch={props.onOpenSearch}
      />
    );
  }
  return (
    <Suspense fallback={<NavDrawer {...props} />}>
      <ShellNavDrawerInner {...props} />
    </Suspense>
  );
}
