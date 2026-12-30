"use client";

/**
 * Pod admin's items for the bar's cell (`hostItems`, frame contract 59) and
 * the run of a pick. The theme switch is the one Settings' own uses
 * (next-themes `setTheme`); the apps are the pod's "your apps" read, asked
 * once the bar is mounted so the first ⌘K already has them. While it is not
 * answered, or when it failed, there are no app rows (and no section that
 * would claim the person has none).
 */

import { useCallback, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import type { CommandBarHostItem } from "@synap-core/types/cell-bridge";
import {
  buildActionLabel,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { leaveBy } from "../object/content/leave-holds";
import { COMMAND_BAR_CATALOGS } from "./copy";
import { hostItems, runHostItem } from "./host-items";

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
  const built = useMemo(
    () =>
      hostItems({
        theme,
        pinned: apps.data?.apps ?? [],
        external: apps.data?.externalApps ?? [],
        cells: cells.data ?? [],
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
          makeCell: buildActionLabel({ action: "create", objectKind: "cell" }),
          makeCellKeywords: t("item.makeCell.keywords").split(","),
          cells: resolveObjectNounPlural("cell"),
        },
      }),
    [theme, apps.data, cells.data, t]
  );
  const targets = useRef(built.targets);
  targets.current = built.targets;
  const run = useCallback(
    (id: string) =>
      runHostItem(targets.current, id, {
        setTheme,
        push: (href) => leaveBy(() => router.push(href)),
        // The person's pick inside the frame activates this window too.
        openExternal: (url) =>
          void window.open(url, "_blank", "noopener,noreferrer"),
      }),
    [setTheme, router]
  );
  return { items: built.items, run };
}
