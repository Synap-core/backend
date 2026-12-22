"use client";

/**
 * ONE kind's look, for the Default view section of the kind's own page: the
 * single `profiles.kindLooks` answer for that slug, and the cells' names
 * (`widgetDefinitions.listMeta`). Nothing is read for the other kinds (the
 * whole-pod read is In use's, `useKindLookRows`). The kind itself comes from
 * the page, which has already read it.
 */
import { useMemo } from "react";
import { trpc } from "../../../../../lib/trpc";
import { kindLooksT } from "./copy";
import {
  kindLookRows,
  lookAnswersOf,
  type KindLookRow,
  type ProfileLike,
} from "./kind-looks-model";

export function useKindLookRow(profile: ProfileLike) {
  const t = kindLooksT();
  const slug = profile.slug;
  const cells = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    staleTime: 60_000,
  });
  const look = trpc.profiles.kindLooks.useQuery(
    { profileSlugs: [slug], workspaceId: null },
    { staleTime: 30_000, retry: false }
  );
  const row = useMemo<KindLookRow | null>(() => {
    const cellNames = new Map(
      (cells.data ?? []).map((c) => [c.typeKey, c.name] as const)
    );
    const answers = lookAnswersOf(
      [[slug]],
      [{ isError: look.isError, data: look.data }]
    );
    return (
      kindLookRows([profile], answers, cellNames, {
        builtInCard: t("builtIn.card"),
        builtInPage: t("builtIn.page"),
      })[0] ?? null
    );
  }, [profile, slug, cells.data, look.isError, look.data, t]);
  return { row, retry: () => void look.refetch() };
}
