"use client";

/**
 * Know-how › Personalities — ways of working any agent can take on (founder,
 * 10 Dec 2026), as a grid with their agents: rows are personalities, columns
 * the agents, a filled dot for the default and a ring for "can also be". A
 * row opens what the personality brings (its skills and rules). On a phone,
 * one card each, saying whose default it is.
 *
 * The reader's own agents are changed in the cell (the writes of the agent's
 * Knows tab, `useAgentPersonalityWrites`); the others are read. It never
 * changes access, said once in the corner.
 *
 * Reads: `personalities.list` (rows), `agentUsers.list` + `roster` (columns,
 * how each runs), `personalities.usedBy` once per personality (the cells),
 * `skills.list` (what each brings). An unread cell is never drawn as "none".
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { Check, ChevronRight, Lock, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import {
  resolveActionLabel,
  resolveAgentRunsOnLabel,
} from "@synap-core/types/vocabulary";
import { formatRelative } from "../../../../lib/format";
import { agentHref } from "../../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { HolderStack } from "../../../_lib/access/holder-stack";
import {
  changeHold,
  useAgentPersonalityWrites,
  type Hold,
} from "../../../_lib/knowhow/agent-personality-writes";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  knowhowHref,
  livePersonalities,
  personalityHref,
  personalityParts,
  type KnowhowSkillSource,
} from "../../../_lib/knowhow/knowhow-model";
import {
  PersonalityIcon,
  RuleIcon,
  SkillIcon,
} from "../../../_lib/knowhow/knowhow-parts";
import { useAgentPeople } from "../../../_lib/object/views/agent-object";
import { objectViewsT } from "../../../_lib/object/views/copy";
import { AgentMark, PersonAvatar } from "../../../_lib/object/provenance-chips";
import {
  WriteRefusal,
  writeRefusalDetail,
} from "../../../_lib/receipt/write-refusal";
import {
  agentListName,
  agentRunsOnOf,
  agentWakeSource,
  buildAgentRoster,
} from "../../agents/_lib/agent-roster";
import { en as agentsEn, fr as agentsFr } from "../../agents/_lib/copy";
import { GridFrame } from "../../components/access-grid/grid-frame";
import { GALLERY_GRID, GalleryCard } from "../../components/gallery-card";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { PersonalityForm } from "../_lib/personality-form";
import { personalityCells } from "../_lib/personality-grid-model";

const AGENTS_CATALOGS = { en: agentsEn, fr: agentsFr };

/** Columns: the reader's Synap AI, then their agents, then other people's. */
const RUNS_ON_ORDER = ["managed", "computer", "self"] as const;

interface AgentColumn {
  id: string;
  name: string;
  synapAi: boolean;
  mine: boolean;
  /** Whose it is, when it is someone else's. */
  owner: string | null;
  runsOn: (typeof RUNS_ON_ORDER)[number] | null;
}

interface GridRow {
  key: string;
  isGroup: boolean;
  expanded?: boolean;
  slug: string;
  name: string;
  /** A skill or rule under an open personality. */
  part?: { kind: "skill" | "rule"; id: string; name: string; on: boolean };
  /** How many refs no readable row answers (an open personality). */
  unknown?: number;
  onlyYou?: boolean;
  carries?: string;
}

export default function PersonalitiesPage() {
  const t = useT(KNOWHOW_CATALOGS);
  const ta = useT(AGENTS_CATALOGS);
  const tv = objectViewsT();
  const locale = useConsoleLocale();
  const router = useRouter();

  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const rows = useMemo(
    () => livePersonalities(personalities.data?.personalities ?? []),
    [personalities.data]
  );
  const skills = useAllSkills({ includeExpired: true });
  const known = skills.skills as readonly KnowhowSkillSource[] | null;
  const usage = trpc.useQueries((q) =>
    rows.map((p) =>
      q.personalities.usedBy(
        { slug: p.slug },
        { staleTime: 30_000, retry: false }
      )
    )
  );
  const list = trpc.agentUsers.list.useQuery(
    { includeComputers: false },
    { staleTime: 30_000 }
  );
  const roster = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
  });
  const { viewerId, ownerName } = useAgentPeople();

  const agents = ((): AgentColumn[] => {
    const wakes = agentWakeSource(roster);
    const columns = buildAgentRoster(list.data ?? [], [], viewerId, (iso) =>
      formatRelative(iso)
    ).map(({ row }): AgentColumn => {
      const mine = !!viewerId && row.createdByUserId === viewerId;
      return {
        id: row.id,
        name: agentListName(row, viewerId, ownerName, {
          synapAi: ta("synapAi.name"),
          synapAiOf: (owner) => ta("synapAi.of", { owner }),
        }),
        synapAi: !!row.isPersonalAgent,
        mine,
        owner: mine ? null : ownerName(row.createdByUserId),
        // Unread, nothing is said about how it runs.
        runsOn: wakes.status === "read" ? agentRunsOnOf(row, wakes) : null,
      };
    });
    const rank = (a: AgentColumn) =>
      (a.mine ? (a.synapAi ? 0 : 1) : 2) * 10 +
      (a.runsOn ? RUNS_ON_ORDER.indexOf(a.runsOn) : 0);
    return columns.sort(
      (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)
    );
  })();

  const holders = new Map(rows.map((p, i) => [p.slug, usage[i]?.data?.agents]));
  const cells = new Map(
    personalityCells(
      rows.map((p) => p.slug),
      agents.map((a) => a.id),
      holders
    ).map((r) => [r.slug, r.cells])
  );
  const usageFailed = usage.filter((u) => u.isError);

  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<string | null>(null);
  const writes = useAgentPersonalityWrites();

  const stateWord: Record<Hold, string> = {
    default: t("personality.default"),
    also: tv("agent.pers.canAlso"),
    none: tv("agent.pers.none"),
  };

  /** What each brings, by kind; null while the skills are unread. */
  const broughtBy = new Map(
    rows.map((p) => [p.slug, known ? personalityParts(p, known) : null])
  );
  const carriesOf = (slug: string): string => {
    const parts = broughtBy.get(slug);
    if (!parts) return "";
    return [
      parts.skills.length > 0
        ? t("personality.marks.skills", { n: parts.skills.length })
        : null,
      parts.rules.length > 0
        ? t("personality.marks.rules", { n: parts.rules.length })
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  const gridRows = rows.flatMap((p): GridRow[] => {
    const parts = broughtBy.get(p.slug);
    const brings = parts
      ? [
          ...parts.skills.map((s) => ({ kind: "skill" as const, ...s })),
          ...parts.rules.map((r) => ({ kind: "rule" as const, ...r })),
        ]
      : [];
    const unknown = parts?.unknown.length ?? 0;
    const expandable = brings.length + unknown > 0;
    const expanded = expandable && open.has(p.slug);
    const head: GridRow = {
      key: p.slug,
      isGroup: expandable,
      expanded,
      slug: p.slug,
      name: p.name,
      onlyYou: p.scope === "person",
      carries: carriesOf(p.slug),
    };
    if (!expanded) return [head];
    return [
      head,
      ...brings.map((part): GridRow => ({
        key: `${p.slug}/${part.id}`,
        isGroup: false,
        slug: p.slug,
        name: part.name,
        part,
      })),
      ...(unknown > 0
        ? [
            {
              key: `${p.slug}/unknown`,
              isGroup: false,
              slug: p.slug,
              name: p.name,
              unknown,
            },
          ]
        : []),
    ];
  });

  const toggle = (slug: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(slug)) next.add(slug);
      return next;
    });

  const loading = personalities.isLoading || list.isLoading;

  return (
    <PageShell>
      <PageHeader
        title={t("section.personalities")}
        actions={
          <Button
            size="sm"
            color="primary"
            radius="md"
            startContent={<Plus className="h-4 w-4" aria-hidden />}
            onPress={() => setCreating(true)}
          >
            {t("personality.new")}
          </Button>
        }
      />
      {creating && <PersonalityForm onClose={() => setCreating(false)} />}
      {loading ? (
        <ResourceRowSkeleton count={3} />
      ) : personalities.isError ? (
        <ResourceRowError
          message={t("personalities.failed")}
          onRetry={() => void personalities.refetch()}
        />
      ) : rows.length === 0 ? (
        <ResourceRowEmpty message={t("personalities.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          {list.isError && (
            <ResourceRowError
              message={ta("list.failed")}
              onRetry={() => void list.refetch()}
            />
          )}
          {usageFailed.length > 0 && (
            <ResourceRowError
              message={t("personality.usageFailed")}
              onRetry={() => usageFailed.forEach((u) => void u.refetch())}
            />
          )}
          {skills.isError && (
            <ResourceRowError
              message={t("skills.failed")}
              onRetry={() => skills.refetch()}
            />
          )}
          {writes.failed && (
            <WriteRefusal
              focus
              title={tv("agent.pers.writeFailed")}
              detail={writeRefusalDetail(writes.failed)}
            />
          )}

          <div className="hidden md:block">
            <GridFrame<GridRow, AgentColumn>
              ariaLabel={t("personality.grid")}
              corner={
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5" aria-hidden />
                  {t("personality.lock")}
                </span>
              }
              columns={agents}
              columnHeader={(a) => <AgentHead agent={a} />}
              rows={gridRows}
              rowHeader={(row) =>
                row.part ? (
                  <PartHead part={row.part} />
                ) : row.unknown ? (
                  <span className="block pl-9 text-foreground/55">
                    {t("personality.unknown", { n: row.unknown })}
                  </span>
                ) : (
                  <PersonalityHead row={row} />
                )
              }
              cell={(row, agent) => {
                if (row.part || row.unknown) return null;
                const at = agents.indexOf(agent);
                const hold = cells.get(row.slug)?.[at] ?? null;
                if (hold === null) return null;
                if (!agent.mine && hold === "none") return null;
                const ariaLabel = t("personality.grid.cell", {
                  personality: row.name,
                  agent: agent.name,
                  state: stateWord[hold],
                });
                const mark = (
                  <HoldMark
                    hold={hold}
                    word={stateWord[hold]}
                    dim={!agent.mine}
                  />
                );
                if (!agent.mine)
                  return { ariaLabel, content: mark, inert: true };
                const key = `${row.slug}|${agent.id}`;
                return {
                  ariaLabel,
                  content: (
                    <CellMenu
                      label={ariaLabel}
                      hold={hold}
                      words={stateWord}
                      removeWord={resolveActionLabel(
                        "remove",
                        "imperative",
                        locale
                      )}
                      isOpen={menu === key}
                      pending={writes.pending}
                      onOpenChange={(o) => setMenu(o ? key : null)}
                      onPick={(to) =>
                        void changeHold(writes, {
                          agentUserId: agent.id,
                          slug: row.slug,
                          from: hold,
                          to,
                        })
                      }
                    >
                      {mark}
                    </CellMenu>
                  ),
                };
              }}
              onToggle={toggle}
              onWhy={(row, agent) => {
                if (!row.part && !row.unknown && agent.mine)
                  setMenu(`${row.slug}|${agent.id}`);
              }}
              onOpenRow={(row) =>
                router.push(
                  row.part
                    ? knowhowHref("admin", row.part.kind, row.part.id)
                    : personalityHref(row.slug)
                )
              }
            />
          </div>

          <div className={`${GALLERY_GRID} md:hidden`}>
            {rows.map((p) => {
              const held = holders.get(p.slug) ?? [];
              const holding = agents.filter((a) =>
                held.some((h) => h.agentUserId === a.id)
              );
              const defaults = holding.filter((a) =>
                held.some((h) => h.agentUserId === a.id && h.isDefault)
              );
              return (
                <GalleryCard
                  key={p.id}
                  href={personalityHref(p.slug)}
                  Icon={PersonalityIcon}
                  title={p.name}
                  chip={
                    p.scope === "person" ? t("personality.onlyYou") : undefined
                  }
                  description={carriesOf(p.slug) || undefined}
                  foot={
                    holding.length > 0 ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <HolderStack
                          holders={holding.map((a) => ({
                            id: a.id,
                            name: a.name,
                            kind: "agent" as const,
                            ai: a.synapAi,
                          }))}
                          label={t("personality.marks.agents", {
                            n: holding.length,
                          })}
                        />
                        {defaults.length > 0 && (
                          <span>
                            {t("personality.defaultFor", {
                              names: defaults.map((a) => a.name).join(", "),
                            })}
                          </span>
                        )}
                      </span>
                    ) : undefined
                  }
                />
              );
            })}
          </div>
        </div>
      )}
    </PageShell>
  );
}

/** A column: the agent's face and name, how it runs, whose it is. */
function AgentHead({ agent }: { agent: AgentColumn }) {
  const locale = useConsoleLocale();
  return (
    <span
      className={`flex flex-col items-start gap-1 ${agent.mine ? "" : "opacity-60"}`}
    >
      <AgentMark name={agent.name} size="sm" ai={agent.synapAi} />
      <span className="flex max-w-full items-center gap-1.5">
        <Link
          href={agentHref(agent.id)}
          className="truncate font-medium text-foreground hover:underline"
        >
          {agent.name}
        </Link>
        {agent.owner && (
          <span title={agent.owner}>
            <PersonAvatar name={agent.owner} />
          </span>
        )}
      </span>
      {agent.runsOn && (
        <span className="type-label text-foreground/55">
          {resolveAgentRunsOnLabel(agent.runsOn, locale)}
        </span>
      )}
    </span>
  );
}

/** A personality's row header: open what it brings, or its page. */
function PersonalityHead({ row }: { row: GridRow }) {
  const t = useT(KNOWHOW_CATALOGS);
  return (
    <span className="flex min-w-0 items-center gap-2 py-1.5">
      {row.isGroup ? (
        <ChevronRight
          role="img"
          aria-label={t("personality.grid.open", { name: row.name })}
          className={`h-3.5 w-3.5 shrink-0 text-foreground/40 transition-transform ${row.expanded ? "rotate-90" : ""}`}
        />
      ) : (
        <span aria-hidden className="inline-block w-3.5 shrink-0" />
      )}
      <PersonalityIcon
        className="h-4 w-4 shrink-0 text-foreground/40"
        aria-hidden
      />
      <span className="flex min-w-0 flex-col">
        <Link
          href={personalityHref(row.slug)}
          // Opening the page never also folds the row (click or Enter).
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className="truncate font-medium text-foreground hover:underline"
        >
          {row.name}
        </Link>
        {(row.carries || row.onlyYou) && (
          <span className="truncate text-foreground/60">
            {[row.carries, row.onlyYou ? t("personality.onlyYou") : null]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </span>
    </span>
  );
}

/** A skill or rule under its personality: its name, a door to its page. */
function PartHead({ part }: { part: NonNullable<GridRow["part"]> }) {
  const t = useT(KNOWHOW_CATALOGS);
  const Icon = part.kind === "rule" ? RuleIcon : SkillIcon;
  return (
    <span className="flex min-w-0 items-center gap-2 pl-9">
      <Icon className="h-4 w-4 shrink-0 text-foreground/40" aria-hidden />
      <Link
        href={knowhowHref("admin", part.kind, part.id)}
        tabIndex={-1}
        className="max-w-[260px] truncate text-foreground/80 hover:underline"
      >
        {part.name}
      </Link>
      {!part.on && (
        <span className="type-label text-status-stale">{t("mark.off")}</span>
      )}
    </span>
  );
}

/** A filled dot for the default, a ring for "can also be", each with its word. */
function HoldMark({
  hold,
  word,
  dim,
}: {
  hold: Hold;
  word: string;
  dim: boolean;
}) {
  if (hold === "none") return null;
  return (
    <span
      data-hold={hold}
      title={word}
      className={`inline-flex items-center gap-2 whitespace-nowrap text-foreground/80 ${dim ? "opacity-50" : ""}`}
    >
      <span
        aria-hidden
        className={`h-2.5 w-2.5 shrink-0 rounded-full ${hold === "default" ? "bg-foreground" : "ring-2 ring-inset ring-foreground"}`}
      />
      {word}
    </span>
  );
}

/** A cell of the reader's own agent: Default / Can also be / Remove. */
function CellMenu({
  label,
  hold,
  words,
  removeWord,
  isOpen,
  pending,
  onOpenChange,
  onPick,
  children,
}: {
  label: string;
  hold: Hold;
  words: Record<Hold, string>;
  removeWord: string;
  isOpen: boolean;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (to: Hold) => void;
  children: ReactNode;
}) {
  const items: Array<{ key: Hold; label: string }> = [
    { key: "default", label: words.default },
    { key: "also", label: words.also },
    ...(hold === "none" ? [] : [{ key: "none" as const, label: removeWord }]),
  ];
  return (
    // The menu is portalled, but its clicks still bubble through React to the
    // cell, which would open it again.
    <span className="flex h-full" onClick={(e) => e.stopPropagation()}>
      <Dropdown
        placement="bottom-start"
        isOpen={isOpen}
        onOpenChange={onOpenChange}
      >
        <DropdownTrigger>
          <button
            type="button"
            // The cell holds the grid's one tab stop (Enter opens this).
            tabIndex={-1}
            aria-label={label}
            disabled={pending}
            className="flex h-full min-h-8 w-full min-w-16 items-center text-left"
          >
            {children}
          </button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={label}
          items={items}
          onAction={(key) => onPick(String(key) as Hold)}
        >
          {(item) => (
            <DropdownItem
              key={item.key}
              endContent={
                item.key === hold ? (
                  <Check className="h-4 w-4" aria-hidden />
                ) : null
              }
            >
              {item.label}
            </DropdownItem>
          )}
        </DropdownMenu>
      </Dropdown>
    </span>
  );
}
