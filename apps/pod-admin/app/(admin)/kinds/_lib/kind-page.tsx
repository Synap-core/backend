"use client";

/**
 * A kind's own page, `/kinds/[slug]` (founder, 6-7 Dec 2026, decision
 * 8ec6b558: "a page per kind"; mockup 1d50c9d5, tab "A kind"): the home of
 * that kind of work. Since 21 Dec 2026 (lane Kind Home) it has four tabs, in
 * `?tab=`: Home (default dashboard, `kind-home.tsx`), Records, Work (the
 * lifecycle with the processes starting at each stage, `kind-home.tsx`) and
 * Settings (fields, lifecycle, default view, links, spaces). The header is
 * its mark, name and counts; each section answers its own loading, empty and
 * failed states:
 *   - its records: the entities list filtered to the kind, capped, with
 *     "Show all" into `/entities?kind=<slug>`;
 *   - its fields (`profiles.get` `effectiveProperties`, the pod-wide base);
 *   - its lifecycle, read from the kind's DECLARED lifecycle
 *     (`lifecycle.get`), never drawn by hand; none declared is a fact
 *     (PRECONDITION_FAILED), never a failed read;
 *   - its "Default view": how the kind is drawn everywhere (the card and the
 *     detail page), with the one move that changes it
 *     (`DefaultViewSection`; a role has none);
 *   - its links to other kinds, the processes that work it and the spaces
 *     using it (`profiles.adminKindsOverview`, shared with `/kinds`).
 * Shaping in `kind-cards-model.ts`. Editing a kind is not on this page.
 */

import { Tab, Tabs } from "@heroui/react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, type ReactNode } from "react";
import { isUnitTone } from "@synap-core/types/units";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { navHref, SEARCH_DESTINATION } from "../../../../lib/console-nav";
import { formatRelative } from "../../../../lib/format";
import { objectMark } from "../../../_lib/object/kind-icon";
import { toneMarkClass } from "../../../_lib/tone";
import { markChipStyle } from "../../components/gallery-card";
import { DefaultViewSection } from "../../display/_lib/kind-looks/default-view-section";
import {
  PageFallback,
  PageHeader,
  PageShell,
} from "../../components/page-header";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { kindsT } from "./copy";
import { KindHomeTab, KindWorkTab } from "./kind-home";
import {
  kindTabFromParam,
  KIND_TABS,
  type KindTab,
} from "../../../_lib/kind-home/model";
import {
  kindFields,
  kindLinkRows,
  lifecycleReadState,
  slugFromParam,
  type KindOverviewLike,
  type WireFieldLike,
} from "./kind-cards-model";

/** Records shown on the page; the rest is "Show all" in the entities list. */
export const KIND_RECORDS_SHOWN = 8;

const CHIP =
  "inline-flex items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-0.5 text-[12px] text-foreground/80 ring-1 ring-inset ring-foreground/10 hover:bg-foreground/[0.09] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus";

export function KindPage() {
  const t = kindsT();
  const router = useRouter();
  const search = useSearchParams();
  const tab = kindTabFromParam(search.get("tab"));
  const { slug: rawSlug } = useParams<{ slug: string }>();
  const slug = slugFromParam(rawSlug);

  const profileRead = trpc.profiles.get.useQuery(
    { identifier: slug },
    { enabled: slug.length > 0, retry: false, staleTime: 60_000 }
  );
  const counts = trpc.entities.adminListProfiles.useQuery(
    {},
    { staleTime: 60_000 }
  );
  const overview = trpc.profiles.adminKindsOverview.useQuery(undefined, {
    staleTime: 60_000,
  });
  const lifecycle = trpc.lifecycle.get.useQuery(
    { profileSlug: slug, workspaceId: null },
    { enabled: slug.length > 0, retry: false, staleTime: 60_000 }
  );
  const workspaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });

  const profile = profileRead.data?.profile as
    | {
        id: string;
        slug: string;
        displayName: string;
        workspaceId?: string | null;
        profileKind?: string | null;
        uiHints?: unknown;
      }
    | undefined;
  const role = profile?.profileKind === "role";
  const records = trpc.entities.adminList.useQuery(
    { profileSlug: slug, limit: KIND_RECORDS_SHOWN, offset: 0 },
    { enabled: !!profile && !role, staleTime: 30_000 }
  );

  useEffect(() => {
    if (profileRead.error) redirectToLoginIfUnauthorized(profileRead.error);
  }, [profileRead.error]);

  const mine: KindOverviewLike | null = useMemo(() => {
    if (!overview.isSuccess || !profile) return null;
    const rows = overview.data as readonly KindOverviewLike[];
    return (
      rows.find((o) => o.profileId === profile.id) ??
      rows.find((o) => o.slug === profile.slug) ??
      null
    );
  }, [overview.isSuccess, overview.data, profile]);
  const spaceNames = useMemo(
    () => new Map((workspaces.data ?? []).map((w) => [w.id, w.name] as const)),
    [workspaces.data]
  );

  if (profileRead.isLoading) return <PageFallback />;
  if (!profile) {
    // A read that answered nothing is not found; a failed read says so with
    // Retry: never one for the other.
    const missing =
      !profileRead.error || profileRead.error.data?.code === "NOT_FOUND";
    return (
      <PageShell>
        <ResourceRowError
          message={missing ? t("page.notFound") : t("page.failed")}
          hint={
            missing ? (
              <p className="text-tiny text-foreground/65">
                {t("page.notFoundHint")}
              </p>
            ) : undefined
          }
          onRetry={missing ? undefined : () => void profileRead.refetch()}
        />
      </PageShell>
    );
  }

  const name = profile.displayName || profile.slug;
  const mark = objectMark(profile.slug, {
    profile: {
      slug: profile.slug,
      label: name,
      uiHints: profile.uiHints as { icon?: string | null } | null,
      profileKind: profile.profileKind ?? null,
    },
  });
  const recordCount = counts.isSuccess
    ? (counts.data.find((c) => c.profileSlug === profile.slug)?.count ?? 0)
    : null;
  const summary = [
    role ? t("card.role") : null,
    recordCount !== null && !role
      ? t("page.records", { n: recordCount })
      : null,
    mine ? t("page.spaces", { n: mine.spaceIds.length }) : null,
  ].filter((s): s is string => s !== null);
  const fields = kindFields(
    (profileRead.data?.effectiveProperties ?? []) as readonly WireFieldLike[]
  );
  const lifecycleState = lifecycleReadState({
    isLoading: lifecycle.isLoading,
    isError: lifecycle.isError,
    errorCode: lifecycle.error?.data?.code,
  });
  const links = kindLinkRows(mine);
  const homeProps = {
    slug: profile.slug,
    role,
    recordCount,
    mark,
    processes: mine ? mine.processes : null,
    processesRead: (overview.isLoading
      ? "loading"
      : mine || overview.isSuccess
        ? "ready"
        : "failed") as "loading" | "failed" | "ready",
    onRetryProcesses: () => void overview.refetch(),
  };
  const overviewSection = (body: ReactNode) =>
    overview.isLoading ? (
      <ResourceRowSkeleton count={2} />
    ) : overview.isError ? (
      <ResourceRowError
        message={t("links.failed")}
        onRetry={() => void overview.refetch()}
      />
    ) : (
      body
    );

  return (
    <PageShell>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <span
              aria-hidden
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={markChipStyle(mark.color)}
            >
              <mark.Icon size={20} />
            </span>
            {name}
          </span>
        }
        description={summary.length > 0 ? summary.join(" · ") : undefined}
      />

      <Tabs
        aria-label={t("tabs.aria")}
        size="sm"
        radius="md"
        variant="underlined"
        selectedKey={tab}
        onSelectionChange={(k) => {
          const next = k as KindTab;
          const q = new URLSearchParams(search.toString());
          if (next === "home") q.delete("tab");
          else q.set("tab", next);
          const qs = q.toString();
          router.replace(qs ? `?${qs}` : "?", { scroll: false });
        }}
      >
        {KIND_TABS.map((k) => (
          <Tab key={k} title={t(`tab.${k}`)} />
        ))}
      </Tabs>

      <div className="flex flex-col gap-4">
        {tab === "home" && <KindHomeTab {...homeProps} />}
        {tab === "work" && <KindWorkTab {...homeProps} />}
        {tab === "records" && (
          <SectionCard
            title={t("section.records")}
            count={!role && records.isSuccess ? records.data.total : undefined}
            actions={
              !role && records.isSuccess && records.data.total > 0 ? (
                <Link
                  href={navHref("entities", { kind: profile.slug })}
                  className="text-[12.5px] font-medium text-primary hover:underline"
                >
                  {t("records.showAll", { n: records.data.total })}
                </Link>
              ) : undefined
            }
          >
            {role ? (
              <ResourceRowEmpty message={t("records.role")} />
            ) : records.isError ? (
              <ResourceRowError
                message={t("records.failed")}
                onRetry={() => void records.refetch()}
              />
            ) : !records.data ? (
              <ResourceRowSkeleton count={3} />
            ) : records.data.items.length === 0 ? (
              <ResourceRowEmpty message={t("records.none")} />
            ) : (
              <div className="-mx-2 divide-y divide-foreground/[0.05]">
                {records.data.items.map((r) => (
                  <ResourceRow
                    key={r.id}
                    Icon={mark.Icon}
                    primary={r.title?.trim() || t("records.untitled")}
                    secondary={t("records.where", {
                      space: r.workspaceName ?? t("records.podWide"),
                      when: formatRelative(r.createdAt),
                    })}
                    onSelect={() =>
                      router.push(SEARCH_DESTINATION.entity.href(r.id))
                    }
                  />
                ))}
              </div>
            )}
          </SectionCard>
        )}
        {tab === "settings" && (
          <>
            <SectionCard title={t("section.fields")} count={fields.length}>
              {fields.length === 0 ? (
                <ResourceRowEmpty message={t("fields.none")} />
              ) : (
                <ul className="-mx-2 divide-y divide-foreground/[0.05]">
                  {fields.map((f) => (
                    <li
                      key={f.slug}
                      className="flex flex-wrap items-center gap-2 px-2 py-2 text-[13px]"
                    >
                      <span className="font-medium text-foreground">
                        {f.label}
                      </span>
                      <span className="text-[12px] text-foreground/55">
                        {f.type}
                      </span>
                      {f.required && (
                        <span className="rounded bg-foreground/[0.06] px-1.5 py-px text-[11px] text-foreground/70">
                          {t("fields.required")}
                        </span>
                      )}
                      {f.isLifecycle && (
                        <span className="rounded bg-primary/10 px-1.5 py-px text-[11px] text-primary">
                          {t("fields.lifecycle")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>

            <SectionCard title={t("section.lifecycle")}>
              {lifecycleState === "loading" ? (
                <ResourceRowSkeleton count={1} />
              ) : lifecycleState === "failed" ? (
                <ResourceRowError
                  message={t("lifecycle.failed")}
                  onRetry={() => void lifecycle.refetch()}
                />
              ) : lifecycleState === "none" || !lifecycle.data ? (
                <ResourceRowEmpty message={t("lifecycle.none")} />
              ) : (
                <ol className="flex flex-wrap items-center gap-1.5">
                  {lifecycle.data.options.map((o, i) => (
                    <li
                      key={o.key}
                      className="inline-flex items-center gap-1.5"
                    >
                      {i > 0 && (
                        <ArrowRight
                          aria-hidden
                          className="h-3.5 w-3.5 text-foreground/40"
                        />
                      )}
                      <span
                        className={`rounded-md px-2 py-0.5 text-[12px] ring-1 ring-inset ${
                          isUnitTone(o.tone)
                            ? toneMarkClass(o.tone)
                            : "bg-foreground/[0.06] text-foreground/75 ring-foreground/10"
                        }`}
                      >
                        {o.label}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </SectionCard>

            {!role && (
              <DefaultViewSection
                profile={{
                  id: profile.id,
                  slug: profile.slug,
                  displayName: profile.displayName,
                  workspaceId: profile.workspaceId ?? null,
                  profileKind: profile.profileKind ?? null,
                }}
              />
            )}

            <SectionCard
              title={t("section.links")}
              count={mine ? links.length : undefined}
            >
              {overviewSection(
                links.length === 0 ? (
                  <ResourceRowEmpty message={t("links.none")} />
                ) : (
                  <ul className="-mx-2 divide-y divide-foreground/[0.05]">
                    {links.map((l) => (
                      <li
                        key={l.key}
                        className="flex flex-wrap items-center gap-2 px-2 py-2 text-[13px]"
                      >
                        <span className="font-medium text-foreground">
                          {l.relation}
                        </span>
                        {l.direction === "out" ? (
                          <ArrowRight
                            aria-label={t("link.out")}
                            className="h-3.5 w-3.5 text-foreground/50"
                          />
                        ) : (
                          <ArrowLeft
                            aria-label={t("link.in")}
                            className="h-3.5 w-3.5 text-foreground/50"
                          />
                        )}
                        <Link href={l.other.href} className={CHIP}>
                          {l.other.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )
              )}
            </SectionCard>

            <SectionCard
              title={t("section.spaces")}
              count={mine ? mine.spaceIds.length : undefined}
            >
              {overviewSection(
                !mine || mine.spaceIds.length === 0 ? (
                  <ResourceRowEmpty message={t("spaces.none")} />
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {mine.spaceIds.flatMap((id) => {
                      const spaceName = spaceNames.get(id);
                      return spaceName
                        ? [
                            <Link
                              key={id}
                              href={`${navHref("spaces")}/${encodeURIComponent(id)}`}
                              className={CHIP}
                            >
                              {spaceName}
                            </Link>,
                          ]
                        : [];
                    })}
                  </div>
                )
              )}
            </SectionCard>
          </>
        )}
      </div>
    </PageShell>
  );
}
