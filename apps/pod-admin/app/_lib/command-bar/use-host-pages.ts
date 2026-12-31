"use client";

/**
 * Pod admin's pages for the bar's cell (`hostPages`, frame contract 41), for
 * the viewer the bar is mounted for: the console the sidebar reads
 * (`useConsoleRole`, `useViewAs`), the nav's own words
 * (`useNavWords`: the vocabulary door for a kind-backed page, the shell
 * catalog for the rest), the scope sidebar's words for a scope's Home and
 * Settings, and the vocabulary's noun for the scope.
 */

import { useMemo } from "react";
import type {
  CommandBarContext,
  CommandBarPage,
} from "@synap-core/types/cell-bridge";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { useNavWords } from "../../(admin)/components/side-nav";
import {
  useConsoleRole,
  useViewAs,
} from "../../(admin)/components/side-nav-role";
import { SCOPE_NAV_CATALOGS } from "../../(admin)/components/scope-nav/copy";
import { hostPages, hostPagesScope } from "./host-pages";

export function useHostPages(page: CommandBarContext): CommandBarPage[] {
  const role = useConsoleRole();
  const { viewAs } = useViewAs();
  const locale = useConsoleLocale();
  const nav = useNavWords();
  const t = useT(SCOPE_NAV_CATALOGS);
  const scope = hostPagesScope(page);
  const scopeKind = scope?.kind ?? null;
  const scopeId = scope?.id ?? null;
  // `useNavWords` answers a new object each render: the words change with
  // the locale only, so the list is built again only when it does.
  const words = useMemo(
    () => ({
      section: nav.section,
      page: nav.page,
      settings: nav.settings,
      settingsGroup: nav.settingsGroup,
      settingsPage: nav.settingsPage,
      scopeRow: (row: "home" | "settings") =>
        t(row === "home" ? "scope.row.home" : "scope.row.settings"),
      scope: (kind: "workspace" | "project") => resolveObjectNoun(kind, locale),
    }),
    [locale, t]
  );
  return useMemo(
    () =>
      hostPages({
        role,
        viewAs,
        scope: scopeKind && scopeId ? { kind: scopeKind, id: scopeId } : null,
        words,
      }),
    [role, viewAs, scopeKind, scopeId, words]
  );
}
