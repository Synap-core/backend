"use client";

/**
 * Pod admin's items for the bar's cell (`hostItems`, frame contract 59) and
 * the run of a pick. The theme switch is the one Settings' own uses
 * (next-themes `setTheme`); the apps are the pod's "your apps" read, asked
 * once the bar is mounted so the first ⌘K already has them. While it is not
 * answered, or when it failed, there are no app rows (and no section that
 * would claim the person has none).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import type { CommandBarHostItem } from "@synap-core/types/cell-bridge";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { desktopOpener } from "../../../lib/desktop-app";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { leaveBy } from "../object/content/leave-holds";
import { handOver } from "../open-door";
import { showReceipt } from "../receipt/decision-receipt-toast";
import { useCommandBarHost } from "./command-bar-host";
import { commandBarContextOf } from "./command-bar-slot";
import { COMMAND_BAR_CATALOGS } from "./copy";
import { desktopSubjectOf, hostItems, runHostItem } from "./host-items";

export interface HostItemsDoor {
  items: CommandBarHostItem[];
  run: (id: string) => void;
}

export function useHostItems(): HostItemsDoor {
  const { theme, setTheme } = useTheme();
  const router = useRouter();
  const t = useT(COMMAND_BAR_CATALOGS);
  const apps = trpc.preferences.yourApps.useQuery(undefined, {
    staleTime: 60_000,
  });
  const cells = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    staleTime: 60_000,
  });
  const host = useCommandBarHost();
  const app = host?.app ?? null;
  const desktop = host?.items;
  const pathname = usePathname();
  const subject = useMemo(
    () => desktopSubjectOf(commandBarContextOf(pathname, null).anchor),
    [pathname]
  );
  // Asked of the app once, when a page first has a subject: an app that does
  // not list the act gets no row.
  const asks = subject !== null;
  const [opener, setOpener] =
    useState<Awaited<ReturnType<typeof desktopOpener>>>(null);
  useEffect(() => {
    if (!asks) return;
    let live = true;
    void desktopOpener().then((open) => {
      if (live) setOpener(() => open);
    });
    return () => {
      live = false;
    };
  }, [asks]);
  const built = useMemo(
    () =>
      hostItems({
        desktop,
        theme,
        pinned: apps.data?.apps ?? [],
        external: apps.data?.externalApps ?? [],
        cells: cells.data ?? [],
        asDesktop: opener ? subject : null,
        words: {
          theme: {
            light: t("item.theme.light"),
            dark: t("item.theme.dark"),
            system: t("item.theme.system"),
          },
          themeGroup: t("item.theme.group"),
          themeKeywords: t("item.theme.keywords").split(","),
          apps: t("item.apps"),
          pinned: t("item.pinned"),
          cells: resolveObjectNounPlural("cell"),
          asDesktop: t("item.asDesktop"),
        },
      }),
    [desktop, theme, apps.data, cells.data, opener, subject, t]
  );
  const targets = useRef(built.targets);
  targets.current = built.targets;
  const run = useCallback(
    (id: string) =>
      runHostItem(targets.current, id, {
        setTheme,
        push: (href) =>
          leaveBy(() => {
            if (!handOver(href)) router.push(href);
          }),
        // The person's pick inside the frame activates this window too.
        openExternal: (url) => {
          if (!handOver(url)) window.open(url, "_blank", "noopener,noreferrer");
        },
        // An act on the computer needs the person's own key or click (it
        // activates this window too): a message from the frame is not one.
        desktop: (item) => {
          if (navigator.userActivation?.isActive) app?.run(item);
        },
        // Not only the palette's window: any page of the pod in the app.
        asDesktop: (subject) => {
          if (!navigator.userActivation?.isActive) return;
          void opener?.(subject).then((error) => {
            if (error)
              showReceipt({
                title: t("item.asDesktop.failed"),
                description: error,
                tone: "danger",
                undo: false,
              });
          });
        },
      }),
    [setTheme, router, app, opener, t]
  );
  return { items: built.items, run };
}
