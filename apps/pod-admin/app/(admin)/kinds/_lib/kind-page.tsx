"use client";

/**
 * A kind's own page, `/kinds/[slug]` (founder, 22 Dec 2026, concept
 * d5b0277c "Kind Home: the concept", replacing the first Kind Home): where
 * that kind of work lives. The Sources frame: `ObjectPage` with a side
 * panel, its header and its 24px rhythm, ONE filled button per state (the
 * next move), three tabs in `?tab=` (Home, Records, Work; a brand-new empty
 * kind has none) and NO Settings tab: what it held is an item of the ⋯ menu.
 * Opened inside a space (`?scope=workspace:<id>`), a record is made in it.
 *
 * The kind's chosen Home is a renderer binding (`entity-profile`) picked with
 * the existing Home picker and written through the one look write; until
 * someone chooses one, the default design (`kind-home.tsx`) is drawn.
 * Shaping is in `_lib/kind-home/model.ts`; the page reads once and hands each
 * tab the same answers (`kind-reads.ts`).
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { withArticle } from "@synap-core/types/automations";
import { profilePlural } from "@synap-core/types/lens";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { navHref } from "../../../../lib/console-nav";
import { openPath } from "../../../open/open-shell";
import { useReplaceParams } from "../../../../lib/use-replace-params";
import { BESIDE_PARAM } from "../../../_lib/beside/beside-model";
import { objectMark } from "../../../_lib/object/kind-icon";
import { ObjectPage } from "../../../_lib/object/object-page";
import {
  HomePicker,
  ScopeHome,
  useKindHomeControl,
  type HomeScope,
} from "../../../_lib/scope-home/scope-home";
import { markChipStyle } from "../../components/gallery-card";
import { PageShell } from "../../components/page-header";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { scopeOf } from "../../components/scope-nav/scope";
import { SectionCard } from "../../components/section-card";
import { SegmentedChoice } from "../../components/segmented-choice";
import { spaceSourcesHref } from "../../workspaces/[id]/_lib/space-tabs";
import { kindsT } from "./copy";
import type { KindCtx } from "./kind-context";
import { EmptyKind, KindHomeTab } from "./kind-home";
import {
  kindFields,
  slugFromParam,
  type KindOverviewLike,
  type WireFieldLike,
} from "./kind-cards-model";
import { HowItLooks, KindRail } from "./kind-rail";
import { KindRecordsTab } from "./kind-records";
import { useKindReads } from "./kind-reads";
import { MarkSheet, NewRecordSheet } from "./kind-sheets";
import { KindWorkTab, StageInspector } from "./kind-work";
import {
  kindShape,
  kindTabFromParam,
  nextMove,
  tabsFor,
  type KindTab,
} from "../../../_lib/kind-home/model";

/** What the side panel shows: the facts, or ONE inspector in their place. */
type Side = { type: "facts" } | { type: "stage"; key: string };

export function KindPage() {
  const t = kindsT();
  const router = useRouter();
  const search = useSearchParams();
  const replaceParams = useReplaceParams();
  const { slug: rawSlug } = useParams<{ slug: string }>();
  const slug = slugFromParam(rawSlug);

  const profileRead = trpc.profiles.get.useQuery(
    { identifier: slug },
    { enabled: slug.length > 0, retry: false, staleTime: 60_000 }
  );
  // The ONE count door ("how many X"): the listing rule and the read floor,
  // as the Home total and the Records frame apply them.
  const counts = trpc.entities.countByProfileAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const overview = trpc.profiles.adminKindsOverview.useQuery(undefined, {
    staleTime: 60_000,
  });
  const workspaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const profile = profileRead.data?.profile as
    | {
        id: string;
        slug: string;
        displayName: string;
        plural?: string | null;
        workspaceId?: string | null;
        profileKind?: string | null;
        uiHints?: unknown;
      }
    | undefined;
  const reads = useKindReads(slug, !!profile);

  const [side, setSide] = useState<Side>({ type: "facts" });
  const [adding, setAdding] = useState(false);
  const [sheet, setSheet] = useState<"new" | "mark" | "look" | null>(null);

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

  const homeScope: HomeScope = {
    of: "profile",
    id: slug,
    name: profile?.displayName || slug,
    // The space its views are listed in: the kind's own, else the first that
    // uses it (a pod-wide kind has no home space of its own).
    workspaceId: profile?.workspaceId ?? mine?.spaceIds[0] ?? null,
    // Drawn, it counts the kind across the whole pod, as Records does
    // (founder, 27 Dec 2026): never the one space its views are listed in.
    readsIn: null,
  };
  const homeControl = useKindHomeControl(homeScope);

  const plural = profile
    ? profilePlural({ ...profile, name: profile.displayName })
    : humanizeToken(slug);
  const crumbs = [
    { label: t("kinds.crumb"), href: navHref("kinds") },
    { label: plural },
  ];

  if (profileRead.isLoading) {
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "profile",
            noun: "",
            title: humanizeToken(slug),
            breadcrumb: crumbs,
          }}
        >
          <ResourceRowSkeleton count={3} />
        </ObjectPage>
      </PageShell>
    );
  }
  if (!profile) {
    // A read that answered nothing is not found; a failed read says so with
    // Try again: never one for the other.
    const missing =
      !profileRead.error || profileRead.error.data?.code === "NOT_FOUND";
    return (
      <PageShell width="wide">
        <ObjectPage
          header={{
            kind: "profile",
            noun: "",
            title: humanizeToken(slug),
            breadcrumb: crumbs,
          }}
        >
          {missing ? (
            <SectionCard title={t("page.notFound")}>
              <p className="type-caption text-foreground/70">
                {t("page.notFoundHint")}
              </p>
              <Link
                href={navHref("kinds")}
                className="self-start type-meta font-medium text-primary hover:underline"
              >
                {t("page.back")}
              </Link>
            </SectionCard>
          ) : (
            <ResourceRowError
              message={t("failed.title")}
              hint={
                <p className="type-meta text-foreground/70">
                  {t("failed.body")}
                </p>
              }
              retrying={profileRead.isFetching}
              onRetry={() => void profileRead.refetch()}
            />
          )}
        </ObjectPage>
      </PageShell>
    );
  }

  const name = profile.displayName || profile.slug;
  const role = profile.profileKind === "role";
  const hints = profile.uiHints as {
    icon?: string | null;
    color?: string | null;
    description?: string | null;
  } | null;
  const mark = objectMark(profile.slug, {
    profile: {
      slug: profile.slug,
      label: name,
      uiHints: hints,
      profileKind: profile.profileKind ?? null,
    },
  });
  const recordCount = counts.isSuccess
    ? (counts.data.counts[profile.slug] ?? 0)
    : null;
  const shapeUnknown = !role && recordCount === null && counts.isLoading;
  const shape = kindShape(role, recordCount);
  const tabs = tabsFor(shape);
  const tab = kindTabFromParam(search.get("tab"));
  const shownTab: KindTab = tabs.includes(tab) ? tab : "home";
  const fields = kindFields(
    (profileRead.data?.effectiveProperties ?? []) as readonly WireFieldLike[]
  );
  // A record made here counts in the space the page was opened in.
  const inside = scopeOf("/kinds", search);
  const spaceId = inside?.kind === "workspace" ? inside.id : undefined;

  const ctx: KindCtx = {
    slug: profile.slug,
    profileId: profile.id,
    name,
    role,
    shape,
    mark: { Icon: mark.Icon, color: mark.color },
    reads,
    recordCount,
    fields,
    processes: mine ? mine.processes : null,
    processesRead: overview.isLoading
      ? "loading"
      : mine || overview.isSuccess
        ? "ready"
        : "failed",
    onRetryProcesses: () => void overview.refetch(),
    openStage: (key) => {
      setSide({ type: "facts" });
      replaceParams((p) => {
        p.set("tab", "records");
        p.set("stage", key);
      });
    },
    // A record opens on its own page, never the pod-wide entities list.
    openRecord: (id) => router.push(openPath("entity", id)),
  };

  const waiting =
    reads.running?.records.filter((r) => r.work.some((w) => w.asksYou)) ?? [];
  const move = nextMove({
    read: shapeUnknown ? "loading" : "ready",
    shape,
    asksYou: waiting.length,
    editing: adding,
  });

  const primary: ReactNode =
    move.kind === "none" ? (
      adding ? (
        <Button size="sm" variant="flat" radius="md" isDisabled>
          {t("move.quiet")}
        </Button>
      ) : null
    ) : (
      <Button
        size="sm"
        color="primary"
        radius="md"
        onPress={() => {
          if (move.kind === "new") setSheet("new");
          else if (move.kind === "mark") setSheet("mark");
          else if (waiting[0]) ctx.openRecord(waiting[0].entityId);
        }}
      >
        {move.kind === "new"
          ? t("move.new", { name })
          : move.kind === "mark"
            ? t("move.mark", { name })
            : t("move.waiting", { n: move.n })}
      </Button>
    );

  const copyAi = async (request: "empty.ai.request" | "menu.ai.request") => {
    try {
      await navigator.clipboard.writeText(
        t(request, { name, slug: profile.slug })
      );
      addToast({ title: t("menu.ai.copied"), color: "default" });
    } catch {
      addToast({ title: t("section.failed"), color: "danger" });
    }
  };
  const overflow = (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={t("menu.label")}
          title={t("menu.label")}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={t("menu.label")}>
        {[
          ...(role
            ? []
            : [
                <DropdownItem key="look" onPress={() => setSheet("look")}>
                  {t("menu.look")}
                </DropdownItem>,
              ]),
          ...(shape === "empty"
            ? [
                <DropdownItem
                  key="setup"
                  onPress={() => void copyAi("empty.ai.request")}
                >
                  {t("empty.ai")}
                </DropdownItem>,
              ]
            : []),
          <DropdownItem key="ai" onPress={() => void copyAi("menu.ai.request")}>
            {t("menu.ai")}
          </DropdownItem>,
        ]}
      </DropdownMenu>
    </Dropdown>
  );

  const countOf = (k: KindTab): string | null => {
    const fmt = (n: number) => n.toLocaleString();
    if (k === "records")
      return !role && recordCount !== null ? fmt(recordCount) : null;
    if (k === "work")
      return ctx.processes
        ? t("tab.count.work", { n: ctx.processes.length })
        : null;
    return null;
  };

  const selectTab = (next: KindTab) => {
    setSide({ type: "facts" });
    setAdding(false);
    replaceParams((p) => {
      p.delete("stage");
      p.delete("space");
      p.delete("view");
      if (next === "home") p.delete("tab");
      else p.set("tab", next);
    });
  };

  const description = hints?.description?.trim() || null;
  const tabStrip =
    tabs.length > 0 ? (
      <SegmentedChoice<KindTab>
        ariaLabel={t("tabs.aria")}
        radio
        active={shownTab}
        onSelect={selectTab}
        options={tabs.map((k) => {
          const n = countOf(k);
          return {
            key: k,
            label: n ? `${t(`tab.${k}`)} ${n}` : t(`tab.${k}`),
          };
        })}
      />
    ) : null;

  const body: ReactNode = shapeUnknown ? (
    <ResourceRowSkeleton count={3} />
  ) : shownTab === "records" ? (
    <KindRecordsTab ctx={ctx} />
  ) : shownTab === "work" ? (
    <KindWorkTab
      ctx={ctx}
      onSelectStage={(key) => setSide({ type: "stage", key })}
    />
  ) : shape === "empty" ? (
    <EmptyKind
      noun={{
        one: name,
        other: plural,
        gender: "n",
        elides: withArticle(name).startsWith("an "),
      }}
      description={description}
      sourcesHref={spaceId ? spaceSourcesHref(spaceId) : navHref("sources")}
      onCreate={() => setSheet("new")}
    />
  ) : role ? (
    <KindHomeTab ctx={ctx} />
  ) : (
    <ScopeHome
      scope={homeScope}
      control={homeControl}
      unbound={<KindHomeTab ctx={ctx} />}
    />
  );

  const looksOf = {
    id: profile.id,
    slug: profile.slug,
    displayName: profile.displayName,
    workspaceId: profile.workspaceId ?? null,
    profileKind: profile.profileKind ?? null,
  };
  // One side at a time: a record open beside the page (`?beside=`, the admin
  // shell's panel, whose state is the address) takes the kind panel's place.
  const recordBeside = Boolean(search.get(BESIDE_PARAM));
  const rail: ReactNode =
    side.type === "stage" && shownTab === "work" ? (
      <StageInspector
        ctx={ctx}
        stageKey={side.key}
        onClose={() => setSide({ type: "facts" })}
        onAdding={setAdding}
      />
    ) : (
      <KindRail
        ctx={ctx}
        profile={looksOf}
        mine={mine}
        spaceNames={spaceNames}
      />
    );

  return (
    <PageShell width="wide">
      <ObjectPage
        header={{
          kind: "profile",
          profile: {
            slug: profile.slug,
            label: name,
            uiHints: hints,
            profileKind: profile.profileKind ?? null,
          },
          noun: "",
          mark: (
            <span
              aria-hidden
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
              style={markChipStyle(mark.color)}
            >
              <mark.Icon size={22} />
            </span>
          ),
          title: plural,
          // With no records, its one card says it.
          summary: shape === "empty" ? undefined : (description ?? undefined),
          status: role
            ? { kind: "unknown", label: t("card.role") }
            : shape === "empty"
              ? { kind: "unknown", label: t("mark.empty") }
              : null,
          primaryAction: primary,
          overflow,
          breadcrumb: crumbs,
        }}
        strip={
          <>
            {overview.isError && (
              <ResourceRowError
                message={t("section.failed")}
                onRetry={() => void overview.refetch()}
              />
            )}
            {tabStrip}
          </>
        }
        rail={recordBeside ? undefined : rail}
        railLabel={t("rail.label", { name })}
      >
        {body}
      </ObjectPage>
      <HomePicker scope={homeScope} control={homeControl} />
      {sheet === "look" && (
        <HowItLooks
          profile={looksOf}
          homeScope={homeScope}
          homeControl={homeControl}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "new" && (
        <NewRecordSheet
          slug={profile.slug}
          name={name}
          workspaceId={spaceId}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "mark" && (
        <MarkSheet
          slug={profile.slug}
          name={name}
          workspaceId={spaceId}
          onClose={() => setSheet(null)}
        />
      )}
    </PageShell>
  );
}
