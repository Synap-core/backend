"use client";

/**
 * `SearchModal` — Pod Console global search palette (⌘K).
 *
 * Categories indexed:
 *   • Spaces           → `trpc.workspaces.adminListAll`
 *   • Members (humans) → `trpc.workspaces.listPodMembers`
 *   • Agents           → `trpc.system.listUsers({ type: "agent" })`
 *   • Trusted issuers  → `trpc.trustedIssuers.list`
 *   • API keys         → `trpc.apiKeys.adminListAll` (stub: surfaces names only)
 *   • Everything else  → `trpc.knowledge.find` (the ONE find door, the same one
 *     the browser palette and `synap_find` use): entities, projects, goals,
 *     sessions, documents, views, automations, rules and skills. SERVER-side,
 *     floored per row by what the viewer may open, so a member searches them
 *     too. Each row opens through `/open/<id>` (the pod names the kind).
 *   • Proposals        → `trpc.proposals.list` (reviewable scope, every status)
 *   • Audit events     → `trpc.system.listAuditLogs` (stub: most recent 25)
 *
 * Where a result goes, and the words for its group and chip, come from
 * `SEARCH_DESTINATION` (lib/console-nav.ts) — the palette never names a page
 * itself. Selection lands on the receiver with `?focus=<id>` so it can scroll
 * the row into view + apply the temporary highlight ring. Two routes are
 * decided per row: a PENDING issuer is a decision and goes to Review, and a
 * workspace-scoped API key goes to `/keys?space=<id>&focus=<id>`, the Keys
 * list filtered to its space.
 *
 * A member only searches what they can open — proposals, in Review. The
 * other categories' reads are admin procedures and are never sent.
 *
 * Under what was typed, the bar also offers the pod's routes, the SAME ones
 * as Home's pill (`_lib/command-bar/intent-routes.tsx`, rules in
 * `routes-model.ts`): after what was found, "Start work" (a process the
 * words match strongly, then "Start work on") and "Keep" (a note).
 *
 * Keyboard model (a combobox: focus stays in the input, the highlighted
 * result is announced through `aria-activedescendant`):
 *   ⌘K / Ctrl+K  — toggle open
 *   ↑ / ↓        — move highlight
 *   Enter        — take the highlighted row. By default that is the first
 *                  DOOR (a found row, a process's page or ask form), never a
 *                  row that writes (`routes-model.ts`)
 *   ⌘/Ctrl+Enter — take the first route (Start work, else Keep)
 *   Esc          — close (HeroUI Modal default); while dictating, cancel the
 *                  recording; in a process's ask form, back to the list
 *
 * Empty state renders the first row of each category as the "default
 * landing" so the operator sees their pod at a glance.
 */

import { Input, Modal, ModalContent, ModalBody } from "@heroui/react";
import {
  AppWindow,
  Bot,
  Building2,
  CircleUser,
  ClipboardCheck,
  Database,
  FileText,
  FolderKanban,
  KeyRound,
  Laptop,
  LayoutGrid,
  Mailbox,
  ScrollText,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
  Workflow,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useOpenHref } from "../../_lib/beside/beside-door";
import type { DoorClick } from "../../_lib/beside/beside-model";
import type {
  CommandBarContext,
  CommandBarPage,
} from "@synap-core/types/cell-bridge";
import { useCommandBarHost } from "../../_lib/command-bar/command-bar-host";
import { handOver } from "../../_lib/open-door";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  buildObjectActionTitle,
  foundKindToken,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import {
  navItem,
  navVisibleTo,
  pendingIssuerHref,
  SEARCH_DESTINATION,
  type SearchCategory,
  navHref,
} from "../../../lib/console-nav";
import { navWord } from "./copy";
import { formatRelative } from "../../../lib/format";
import {
  foundSecondary,
  isFoundCategory,
  type FoundCategory,
} from "../../../lib/search-found";
import { keyHref } from "../keys/_lib/key-model";
import { trpc } from "../../../lib/trpc";
import {
  FindLine,
  KeyHints,
  processHref,
  RouteAsk,
  RouteFileLine,
  RouteGroupHeading,
  RouteRowView,
  RouteSaid,
  useIntentRoutes,
  useRowHighlight,
} from "../../_lib/command-bar/intent-routes";
import {
  AttachControl,
  AttachmentChip,
  InputSaid,
  useAttachment,
  useDictation,
  VoiceControl,
  VoiceMark,
} from "../../_lib/command-bar/input-extras";
import { withDictation } from "../../_lib/command-bar/voice-model";
import {
  canTake,
  intentRows,
  rowGroup,
  startRow,
  type IntentRow,
} from "../../_lib/command-bar/routes-model";
import { useHostPages } from "../../_lib/command-bar/use-host-pages";
import { useDebounced } from "../../_lib/picker/picker";
import { useConsoleRole } from "./side-nav-role";
import type { ConsoleRole } from "../../../lib/route-policy";
import { ResourceRowError } from "./resource-row";

interface SearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** What the bar opens on (Home's pill hands over what was typed there). */
  initialQuery?: string;
}

/** The fallback bar searches the whole pod, wherever it is opened. */
const POD_WIDE_PAGE = {
  workspaceId: null,
  projectId: null,
} as CommandBarContext;

type ResultCategory = SearchCategory | FoundCategory | "page";

export interface SearchResult {
  id: string;
  category: ResultCategory;
  primary: string;
  secondary?: string;
  /** Where to navigate on selection. */
  href: string;
}

/** The catalogs asked of the find door, and the wire kinds each answers with. */
const FIND_CATALOGS = [
  "entities",
  "projects",
  "goals",
  "sessions",
  "documents",
  "views",
  "automations",
  "skills",
] as const;
/** The vocabulary token each catalog's rows are (a goal is the `track` kind). */
const FIND_CATALOG_TOKEN: Record<(typeof FIND_CATALOGS)[number], string> = {
  entities: "entity",
  projects: "project",
  goals: "track",
  sessions: "session",
  documents: "document",
  views: "view",
  automations: "automation",
  skills: "skill",
};
const FIND_LIMIT_PER_CATALOG = 8;
const FIND_MIN_CHARS = 2;
const FIND_DEBOUNCE_MS = 250;

// ─── Category presentation ──────────────────────────────────────────

const CATEGORY_ICON: Record<ResultCategory, LucideIcon> = {
  workspace: Building2,
  person: CircleUser,
  agent: Bot,
  computer: Laptop,
  issuer: ShieldCheck,
  "api-key": KeyRound,
  entity: Database,
  proposal: ClipboardCheck,
  audit: Mailbox,
  project: FolderKanban,
  goal: Target,
  session: Workflow,
  document: FileText,
  view: LayoutGrid,
  automation: Zap,
  rule: ScrollText,
  skill: Sparkles,
  page: AppWindow,
};

/** Group heading, row chip (the destination page's nav word) and icon. */
export function categoryMeta(category: ResultCategory) {
  if (category === "page") {
    return { label: "Go to", tab: "Go to", Icon: CATEGORY_ICON.page };
  }
  if (isFoundCategory(category)) {
    const token = foundKindToken(category);
    return {
      label: resolveObjectNounPlural(token),
      tab: resolveObjectNoun(token),
      Icon: CATEGORY_ICON[category],
    };
  }
  const dest = SEARCH_DESTINATION[category];
  return {
    label: dest.label,
    tab: navWord(dest.nav),
    Icon: CATEGORY_ICON[category],
  };
}

// Per-bucket truncation so a noisy category doesn't crowd the others. Shared
// with the server-side `entities.adminList` limit so its page and the bucket
// cap can never disagree.
const PER_CATEGORY_WHEN_QUERIED = 8;
const PER_CATEGORY_DEFAULT = 4;

// What a person looks for first (their own objects) comes before the pod's
// machinery (members, agents, keys, audit).
const CATEGORY_ORDER: ResultCategory[] = [
  "workspace",
  "entity",
  "project",
  "goal",
  "session",
  "document",
  "view",
  "automation",
  "rule",
  "skill",
  "page",
  "proposal",
  "person",
  "agent",
  "computer",
  "issuer",
  "api-key",
  "audit",
];

/**
 * The categories this viewer's palette asks for: only those whose destination
 * they may open (a result that lands on /forbidden is not a result). A
 * member's never include an admin door, and their reads are never sent.
 */
export function reachableSearchCategories(role: ConsoleRole): SearchCategory[] {
  return CATEGORY_ORDER.filter(
    (c): c is SearchCategory =>
      c !== "page" &&
      !isFoundCategory(c) &&
      (role === "admin" || !SEARCH_DESTINATION[c].adminOnly) &&
      navVisibleTo(navItem(SEARCH_DESTINATION[c].nav), role)
  );
}

/** The pod's pages the words name; none while nothing is typed. */
export function pageResults(
  pages: readonly CommandBarPage[],
  words: string
): SearchResult[] {
  const q = words.trim().toLowerCase();
  if (!q) return [];
  return pages
    .filter((page) =>
      [page.title, ...(page.keywords ?? [])].join(" ").toLowerCase().includes(q)
    )
    .map((page) => ({
      id: page.id,
      category: "page",
      primary: page.title,
      secondary: page.subtitle,
      href: page.path,
    }));
}

// ─── The search itself ─────────────────────────────────────────────

/**
 * What the pod's search answers for `query`: the ONE set of reads and the ONE
 * result list behind every place a person types to find something, the ⌘K
 * bar (`SearchModal`) and Home's pill (`_lib/projects-home/home-pill.tsx`).
 * Nothing is asked while `active` is false.
 */
export function usePodSearch({
  active: isOpen,
  query,
}: {
  active: boolean;
  query: string;
}) {
  const role = useConsoleRole();
  const reachable = useMemo(() => reachableSearchCategories(role), [role]);
  const can = (c: SearchCategory) => isOpen && reachable.includes(c);

  // The pod's own pages, the ones the bar's cell is told (`host-pages.ts`).
  const pages = useHostPages(POD_WIDE_PAGE);

  // ─── Queries (cached 30s, only loaded while the search is active) ──────

  // Spaces: every space for a pod admin; a member's own spaces for a member
  // (`workspaces.list`, Lane M: Spaces is a member page, its admin read is
  // not theirs). Also names a proposal's workspace.
  const isAdmin = role === "admin";
  const adminWsQuery = trpc.workspaces.adminListAll.useQuery(undefined, {
    enabled: can("workspace") && isAdmin,
    staleTime: 30_000,
  });
  const memberWsQuery = trpc.workspaces.list.useQuery(undefined, {
    enabled: can("workspace") && !isAdmin,
    staleTime: 30_000,
  });
  const wsQuery = isAdmin ? adminWsQuery : memberWsQuery;

  const peopleQuery = trpc.workspaces.listPodMembers.useQuery(undefined, {
    enabled: can("person"),
    staleTime: 30_000,
  });

  const agentsQuery = trpc.system.listUsers.useQuery(
    { type: "agent", limit: 200 },
    { enabled: can("agent"), staleTime: 30_000 }
  );

  const computersQuery = trpc.machines.adminList.useQuery(undefined, {
    enabled: can("computer"),
    staleTime: 30_000,
  });

  const issuersQuery = trpc.trustedIssuers.list.useQuery(undefined, {
    enabled: can("issuer"),
    staleTime: 30_000,
  });

  const apiKeysQuery = trpc.apiKeys.adminListAll.useQuery(undefined, {
    enabled: can("api-key"),
    staleTime: 30_000,
  });

  // The find door: entities and every other object a person can open, found
  // by their words, SERVER-side and floored per row (a member searches them
  // too). Typing settles for a beat before the pod is asked.
  const text = query.trim();
  const settledQuery = useDebounced(
    text.length >= FIND_MIN_CHARS ? text : "",
    FIND_DEBOUNCE_MS
  );
  /** What the find door answered is for the words typed now. */
  const findCurrent = settledQuery === text;
  const findQuery = trpc.knowledge.find.useQuery(
    {
      query: settledQuery,
      catalogs: [...FIND_CATALOGS],
      limit: FIND_LIMIT_PER_CATALOG,
    },
    {
      enabled: isOpen && settledQuery.length > 0,
      staleTime: 15_000,
      retry: 0,
    }
  );

  // `workspaceId` OMITTED — the server then floors on the viewer's lens ∪ what
  // they authored (`scope-conditions.ts`), which is every proposal they may
  // already review. `null` would have meant pod-wide only.
  const proposalsQuery = trpc.proposals.list.useQuery(
    // A result is a title and a status, never a body.
    { status: "all", limit: 100, detail: "summary" },
    { enabled: can("proposal"), staleTime: 15_000 }
  );

  const auditQuery = trpc.system.listAuditLogs.useQuery(
    { limit: 25 },
    { enabled: can("audit"), staleTime: 15_000 }
  );

  // The list reads behind the rows. One still in flight is PENDING (the rows
  // can still change), one that failed is SAID: neither is an empty list
  // (`data ?? []` below only shapes what a read did answer).
  type ListRead = {
    isLoading: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
  const everyList: ReadonlyArray<readonly [SearchCategory, ListRead]> = [
    ["workspace", wsQuery],
    ["person", peopleQuery],
    ["agent", agentsQuery],
    ["computer", computersQuery],
    ["issuer", issuersQuery],
    ["api-key", apiKeysQuery],
    ["proposal", proposalsQuery],
    ["audit", auditQuery],
  ];
  const lists = everyList.filter(([category]) => can(category));
  const listsPending = lists.some(([, read]) => read.isLoading);
  const failedLists = lists.filter(([, read]) => read.isError);
  const listsFailedKey = failedLists.map(([category]) => category).join(",");
  const listsFailed = useMemo(
    () =>
      (listsFailedKey ? listsFailedKey.split(",") : []).map(
        (c) => SEARCH_DESTINATION[c as SearchCategory].label
      ),
    [listsFailedKey]
  );

  // ─── Build flat result list ──────────────────────────────────────

  const results = useMemo<SearchResult[]>(() => {
    const q = query.trim().toLowerCase();
    const matches: SearchResult[] = [];

    // With no query we show the most-recent few in each bucket.
    const cap = q ? PER_CATEGORY_WHEN_QUERIED : PER_CATEGORY_DEFAULT;

    // Workspaces
    // A member's rows (`workspaces.list`) carry no member count and name
    // their type `workspaceType`: the line says only what the row holds.
    const wsItems = (wsQuery.data ?? []) as unknown as Array<{
      id: string;
      name: string;
      memberCount?: number;
      type?: string;
      workspaceType?: string;
    }>;
    let bucket: SearchResult[] = [];
    for (const ws of wsItems) {
      const type = ws.type ?? ws.workspaceType ?? "";
      const hay = `${ws.name} ${type}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: ws.id,
        category: "workspace",
        primary: ws.name,
        secondary:
          typeof ws.memberCount === "number"
            ? `${ws.memberCount} member${ws.memberCount === 1 ? "" : "s"} · ${type}`
            : type,
        href: SEARCH_DESTINATION.workspace.href(ws.id),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    // People (humans)
    bucket = [];
    const peopleItems = peopleQuery.data ?? [];
    for (const p of peopleItems) {
      const hay = `${p.name ?? ""} ${p.email}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: p.id,
        category: "person",
        primary: p.name ?? p.email,
        secondary: `${p.email} · ${p.primaryRole} · ${p.workspaceCount} ws`,
        // One person's page is the admin's: a member lands on their row.
        href: isAdmin
          ? SEARCH_DESTINATION.person.href(p.id)
          : navHref("members", { focus: p.id }),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    // Agents
    bucket = [];
    const agentItems = agentsQuery.data?.users ?? [];
    for (const a of agentItems) {
      const meta = (a.agentMetadata ?? {}) as { agentType?: string };
      // A computer is an agent user too, but it has its own page and bucket.
      // Read off the row itself, so a failed computers read never lets one
      // through as an agent.
      if (meta.agentType === MACHINE_AGENT_TYPE) continue;
      const hay = `${a.name ?? ""} ${a.email}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: a.id,
        category: "agent",
        primary: a.name ?? a.email,
        secondary: `${meta.agentType ?? "agent"} · ${a.workspaceMembershipCount} ws`,
        href: SEARCH_DESTINATION.agent.href(a.id),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    // Computers
    bucket = [];
    for (const c of computersQuery.data ?? []) {
      const hay =
        `${c.name} ${c.hostname ?? ""} ${c.owner?.name ?? ""}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: c.id,
        category: "computer",
        primary: c.name,
        secondary: [
          c.hostname,
          c.owner?.name,
          `${c.agents.length} agent${c.agents.length === 1 ? "" : "s"}`,
        ]
          .filter(Boolean)
          .join(" · "),
        href: SEARCH_DESTINATION.computer.href(c.id),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    // Trusted issuers
    bucket = [];
    const issuerItems = (issuersQuery.data ?? []) as unknown as Array<{
      id: string;
      displayName: string;
      issuerUrl: string;
      status: string;
    }>;
    for (const i of issuerItems) {
      const hay = `${i.displayName} ${i.issuerUrl}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: i.id,
        category: "issuer",
        primary: i.displayName,
        secondary: `${i.issuerUrl} · ${resolveStatusLabel(i.status)}`,
        // Pending = a decision, which lives in Review; decided ones are
        // listed under Pod security.
        href:
          i.status === "pending"
            ? pendingIssuerHref(i.id)
            : SEARCH_DESTINATION.issuer.href(i.id),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    // API keys — opened where a Keys row opens (`keyHref`: the holder's page,
    // else the space a key is confined to); a pod-wide key with no holder
    // page is focused on the Keys list.
    bucket = [];
    const keyItems = apiKeysQuery.data ?? [];
    for (const k of keyItems) {
      const hay = `${k.keyName} ${k.keyPrefix}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: k.id,
        category: "api-key",
        primary: k.keyName,
        secondary: `${k.keyPrefix}… · ${k.isActive ? "active" : "revoked"}`,
        href: keyHref(k) ?? SEARCH_DESTINATION["api-key"].href(k.id),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    // Found objects — ranked and floored by the pod; this list only presents
    // them. A kind is named through the ONE vocabulary door, never the raw
    // wire token. Each opens through `/open/<id>`: the pod resolves the kind.
    // Only for the words typed NOW: while typing rests, the last answer is
    // for other words, and a row of it under Enter would open the wrong page.
    for (const catalog of findCurrent ? FIND_CATALOGS : []) {
      const block = findQuery.data?.[catalog];
      if (!block || "error" in block) continue;
      bucket = [];
      for (const o of block.matches) {
        const category: ResultCategory =
          o.kind === "entity"
            ? "entity"
            : isFoundCategory(o.kind)
              ? o.kind
              : "entity";
        bucket.push({
          id: o.id,
          category,
          primary: o.title,
          secondary: foundSecondary(o),
          href: o.open,
        });
        if (bucket.length >= cap) break;
      }
      matches.push(...bucket);
    }

    // Proposals — labelled via the ONE vocabulary door (never a bare UUID or
    // raw `proposalType`/`targetType` token).
    bucket = [];
    const proposalItems = proposalsQuery.data?.items ?? [];
    for (const p of proposalItems) {
      const title = buildObjectActionTitle({
        action: p.proposalType,
        objectKind: p.targetType,
        objectName: p.targetName ?? undefined,
      });
      // Workspace names come from the palette's own Workspaces query — the
      // proposal row carries only `workspaceId`, and a cross-workspace result
      // list with no scope is ambiguous.
      const workspaceLabel =
        p.workspaceId == null
          ? "Pod-wide"
          : (wsItems.find((w) => w.id === p.workspaceId)?.name ?? "Workspace");
      const hay =
        `${title} ${p.proposalType} ${p.targetType} ${workspaceLabel}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: p.id,
        category: "proposal",
        primary: title,
        secondary: `${resolveStatusLabel(p.status)} · ${workspaceLabel} · ${formatRelative(p.createdAt)}`,
        href: SEARCH_DESTINATION.proposal.href(p.id),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    // Pages — only once words are typed: the menu already lists them.
    matches.push(...pageResults(pages, q).slice(0, cap));

    // Audit events — most recent first; backend already returns newest-first.
    bucket = [];
    const auditItems = auditQuery.data?.events ?? [];
    for (const ev of auditItems) {
      const hay =
        `${ev.action} ${ev.subjectType} ${ev.eventType}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      bucket.push({
        id: ev.id,
        category: "audit",
        primary: `${ev.action} · ${ev.subjectType}`,
        secondary: formatRelative(ev.timestamp),
        href: SEARCH_DESTINATION.audit.href(ev.id),
      });
      if (bucket.length >= cap) break;
    }
    matches.push(...bucket);

    return matches;
  }, [
    query,
    wsQuery.data,
    peopleQuery.data,
    agentsQuery.data,
    computersQuery.data,
    issuersQuery.data,
    apiKeysQuery.data,
    findQuery.data,
    findCurrent,
    proposalsQuery.data,
    auditQuery.data,
    isAdmin,
    pages,
  ]);

  // A catalog or a list whose read failed is said, never folded into "no
  // matches".
  const failedCatalogs = useMemo(() => {
    if (!findQuery.data) return [] as string[];
    return FIND_CATALOGS.filter((c) => {
      const block = findQuery.data?.[c];
      return !!block && "error" in block;
    }).map((c) => resolveObjectNounPlural(FIND_CATALOG_TOKEN[c]));
  }, [findQuery.data]);
  const failedFind = useMemo(
    () => [...listsFailed, ...failedCatalogs],
    [listsFailed, failedCatalogs]
  );
  const findFailed = findQuery.isError || failedFind.length > 0;

  // Group results for the visible list — order follows CATEGORY_ORDER so
  // the operator's eye walks down a stable shape.
  const groupedResults = useMemo(() => {
    const buckets = new Map<ResultCategory, SearchResult[]>();
    for (const r of results) {
      const arr = buckets.get(r.category) ?? [];
      arr.push(r);
      buckets.set(r.category, arr);
    }
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      items: buckets.get(cat) ?? [],
    })).filter((g) => g.items.length > 0);
  }, [results]);

  return {
    reachable,
    results,
    groupedResults,
    findFailed,
    /** The whole find read failed (else `failedFind` names the catalogs). */
    findErrored: findQuery.isError,
    /** Words were typed and the find door has not answered them yet. */
    searching:
      text.length >= FIND_MIN_CHARS && (!findCurrent || findQuery.isFetching),
    /** A list read behind the rows has not answered yet. */
    listsPending,
    /** The lists whose read failed, by their group's name. */
    listsFailed,
    failedFind,
    /** Asks again what failed: the lists, and the find when it did. */
    retryFind: () => {
      for (const [, read] of failedLists) void read.refetch();
      if (findQuery.isError || failedCatalogs.length > 0) {
        void findQuery.refetch();
      }
    },
  };
}

// ─── Component ─────────────────────────────────────────────────────

/**
 * @deprecated Use the one ⌘K bar: `@synap-core/react/command-bar`, or the
 * `command-bar` renderer cell (decision 9974ccc7, founder 22 Dec 2026).
 * Kept until its ideas move into the one bar; no new features here.
 * It still opens as the fallback while the bar cell starts or when it failed
 * (`_lib/command-bar/resolved-command-bar.tsx`).
 */
export function SearchModal({
  isOpen,
  onClose,
  initialQuery = "",
}: SearchModalProps) {
  const router = useRouter();
  const role = useConsoleRole();
  // Alone on its page: no backdrop, no top offset.
  const bare = useCommandBarHost() !== null;
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const optionId = (idx: number) => `${listboxId}-option-${idx}`;
  // The same file and dictation controls as Home's pill (`input-extras.tsx`).
  const attach = useAttachment();
  const attached = attach.file !== null;
  const voice = useDictation({
    onText: (said) => setQuery((q) => withDictation(q, said)),
    // Mounted closed on every page: ask about dictation once it opens.
    active: isOpen,
  });
  const listening = voice.phase !== "idle";

  // Reset internal state every time the modal opens — operators expect a
  // clean slate, not whatever they typed last time (Home's pill hands over
  // what was typed there).
  const clearAttachment = attach.clear;
  const cancelVoice = voice.cancel;
  useEffect(() => {
    if (isOpen) {
      setQuery(initialQuery);
    } else {
      // Closed: the file is let go and the microphone stops; nothing that
      // was being said is sent.
      clearAttachment();
      cancelVoice();
    }
    // Only opening and closing run this; the two closers do the same thing
    // on every draw.
  }, [isOpen, initialQuery]);

  // Auto-focus the input on open. HeroUI sometimes steals focus during
  // its open transition; fire on a microtask to win the race.
  useEffect(() => {
    if (!isOpen) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [isOpen]);

  const {
    reachable,
    results,
    groupedResults,
    findFailed,
    findErrored,
    failedFind,
    retryFind,
    searching,
    listsPending,
    // A file has no door to a find: with one attached, nothing is searched.
  } = usePodSearch({ active: isOpen && !attached, query });

  const typed = query.trim();
  const openHref = useOpenHref();
  const routes = useIntentRoutes({
    active: isOpen,
    query,
    attachment: attach.file,
    onGo: (href) => {
      openHref(href);
      onClose();
    },
    // Words typed while the note was being saved are not the note: kept.
    onKept: (saved) => setQuery((q) => (q.trim() === saved ? "" : q)),
    onFileSent: attach.clear,
  });
  // The rows in the order they are DRAWN (group by group), so the highlight
  // and Enter always name the same row.
  const found = useMemo(
    () => groupedResults.flatMap((g) => g.items),
    [groupedResults]
  );
  const rows = intentRows<SearchResult, NonNullable<typeof routes.process>>({
    typed,
    find: found,
    findKey: (r) => `${r.category}-${r.id}`,
    process: routes.process,
    attached,
  });
  // With a file nothing is searched: only the routes can still settle.
  const settling =
    (!attached && (searching || listsPending)) || routes.settling;
  const idxOf = (key: string) => rows.findIndex((r) => r.key === key);
  const highlight = useRowHighlight(rows, typed);
  const activeIdx = highlight.activeIdx;

  function take(row: IntentRow<SearchResult> | undefined, click?: DoorClick) {
    // While the bar listens or writes, nothing is taken.
    if (!row || listening || !canTake(row, settling)) return;
    if (row.kind === "find") {
      openHref(row.result.href, click);
      onClose();
    } else if (row.kind === "process" && row.how.act === "page") {
      const href = processHref(role, row.process.id);
      if (!handOver(href)) router.push(href);
      onClose();
    } else routes.take(row);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // A key that confirms a composition (accents, CJK) is not a command.
    if (e.nativeEvent.isComposing) return;
    if (listening) {
      // Esc while dictating cancels the recording; the bar stays open.
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        voice.cancel();
      }
      return;
    }
    // While a process asks for its inputs the rows are not drawn: no key
    // moves or takes one.
    if (routes.asking) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      highlight.move(e.key);
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Enter takes the highlighted row: a door unless the person moved to
      // a route. Cmd/Ctrl+Enter is the explicit act that starts.
      take(
        rows[e.metaKey || e.ctrlKey ? startRow(rows, activeIdx) : activeIdx]
      );
    }
  }

  const routeRow = (row: (typeof rows)[number]) => {
    if (row.kind === "find") return null;
    const idx = idxOf(row.key);
    return (
      <RouteRowView
        key={row.key}
        id={optionId(idx)}
        row={row}
        typed={typed}
        attachedName={attach.file?.name}
        active={idx === activeIdx}
        matchFailed={routes.matchFailed}
        onSelect={() => take(row)}
        onHover={() => highlight.hover(row)}
      />
    );
  };
  const routeGroup = (group: "start" | "keep") => {
    const items = rows.filter((r) => rowGroup(r) === group);
    if (items.length === 0) return null;
    const headingId = `${listboxId}-${group}`;
    return (
      <div role="group" aria-labelledby={headingId} className="px-2 pb-1">
        <RouteGroupHeading id={headingId} group={group} />
        {items.map(routeRow)}
      </div>
    );
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      placement="top"
      size="xl"
      hideCloseButton
      backdrop={bare ? "transparent" : "opaque"}
      classNames={{
        base: bare ? "m-0 sm:m-0" : "mt-[10vh]",
        wrapper: "items-start",
      }}
    >
      <ModalContent>
        {() => (
          <ModalBody className="gap-0 p-0">
            <div className="border-b border-foreground/[0.06] px-4 py-3">
              <Input
                ref={inputRef}
                size="md"
                radius="md"
                variant="flat"
                placeholder={`Search this pod… ${reachable
                  .map((c) => SEARCH_DESTINATION[c].label.toLowerCase())
                  .join(", ")}`}
                value={query}
                onValueChange={(next) => {
                  setQuery(next);
                  attach.dismiss();
                  voice.dismiss();
                }}
                onKeyDown={handleKeyDown}
                isReadOnly={listening}
                startContent={
                  <span className="flex min-w-0 shrink-0 items-center gap-2">
                    <Search className="h-3.5 w-3.5 shrink-0 text-foreground/45" />
                    <AttachmentChip attach={attach} />
                    <VoiceMark voice={voice} />
                  </span>
                }
                endContent={
                  <span className="flex shrink-0 items-center gap-0.5">
                    <AttachControl
                      attach={attach}
                      size="sm"
                      isDisabled={routes.pending || listening}
                    />
                    <VoiceControl
                      voice={voice}
                      size="sm"
                      isDisabled={routes.pending}
                    />
                  </span>
                }
                aria-label="Pod Console search"
                role="combobox"
                aria-expanded={rows.length > 0}
                aria-busy={settling}
                aria-controls={routes.asking ? undefined : listboxId}
                aria-autocomplete="list"
                aria-activedescendant={
                  activeIdx >= 0 && !routes.asking
                    ? optionId(activeIdx)
                    : undefined
                }
                classNames={{
                  inputWrapper: "h-10 bg-transparent shadow-none",
                  input: "type-caption",
                }}
              />
            </div>

            <InputSaid attach={attach} voice={voice} />
            {routes.asking && (
              <RouteAsk
                routes={routes}
                onBack={() => inputRef.current?.focus()}
              />
            )}
            <div
              id={listboxId}
              role="listbox"
              aria-label="Search results"
              hidden={!!routes.asking}
              className="max-h-[60vh] overflow-y-auto py-2"
            >
              <>
                {attached ? null : results.length === 0 ? (
                  typed ? (
                    <FindLine
                      words={typed}
                      settling={settling}
                      failed={findFailed}
                    />
                  ) : (
                    <SearchEmpty categories={reachable} />
                  )
                ) : (
                  groupedResults.map((g) => {
                    const meta = categoryMeta(g.category);
                    const headingId = `${listboxId}-${g.category}`;
                    return (
                      <div
                        key={g.category}
                        role="group"
                        aria-labelledby={headingId}
                        className="px-2 pb-1"
                      >
                        <div
                          id={headingId}
                          className="px-2 py-1 type-label font-medium uppercase tracking-wider text-foreground/65"
                        >
                          {meta.label}
                        </div>
                        {g.items.map((r) => {
                          const idx = idxOf(`${r.category}-${r.id}`);
                          return (
                            <SearchRow
                              key={`${r.category}-${r.id}`}
                              id={optionId(idx)}
                              result={r}
                              active={idx === activeIdx}
                              onSelect={(_, click) => take(rows[idx], click)}
                              onHover={() => highlight.hover(rows[idx]!)}
                            />
                          );
                        })}
                      </div>
                    );
                  })
                )}
                {routeGroup("start")}
                {routeGroup("keep")}
              </>
            </div>

            {!routes.asking && <RouteFileLine attached={attached} />}
            <RouteSaid routes={routes} onDoor={onClose} />

            {findFailed && (
              <div className="border-t border-foreground/[0.06] px-4 py-2">
                <ResourceRowError
                  compact
                  message={
                    findErrored
                      ? "Couldn’t search your objects."
                      : `Couldn’t search: ${failedFind.join(", ")}.`
                  }
                  onRetry={retryFind}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-3 border-t border-foreground/[0.06] px-4 py-2 type-label text-foreground/65">
              <KeyHints esc="close" />
              <span className="tabular">
                {results.length} result{results.length === 1 ? "" : "s"}
              </span>
            </div>
          </ModalBody>
        )}
      </ModalContent>
    </Modal>
  );
}

// ─── Sub-components ─────────────────────────────────────────────────

export function SearchRow({
  id,
  result,
  active,
  onSelect,
  onHover,
}: {
  id: string;
  result: SearchResult;
  active: boolean;
  onSelect: (r: SearchResult, click: DoorClick) => void;
  onHover: () => void;
}) {
  const meta = categoryMeta(result.category);
  const Icon = meta.Icon;

  // An option, not a button: focus stays in the input and the keyboard moves
  // the highlight there; a pointer picks the row directly.
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      onClick={(click) => onSelect(result, click)}
      onMouseEnter={onHover}
      className={[
        "cursor-pointer",
        "flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left",
        "transition-colors",
        active
          ? "bg-foreground/[0.07] text-foreground"
          : "text-foreground/85 hover:bg-content2/50",
      ].join(" ")}
    >
      <Icon
        className="h-4 w-4 shrink-0 text-foreground/45"
        strokeWidth={2}
        aria-hidden
      />
      <div className="min-w-0 flex-1 flex flex-col">
        <span className="truncate type-meta font-medium">{result.primary}</span>
        {result.secondary && (
          <span className="truncate type-label text-foreground/65">
            {result.secondary}
          </span>
        )}
      </div>
      <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 type-label tracking-wider text-foreground/65">
        {meta.tab}
      </span>
    </div>
  );
}

/** Nothing typed and nothing to list yet: what the bar searches. */
function SearchEmpty({ categories }: { categories: SearchCategory[] }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
      <p className="type-meta text-foreground/65">
        Type to search across the pod.
      </p>
      <p className="type-label text-foreground/65">
        {categories.map((c) => SEARCH_DESTINATION[c].label).join(" · ")}
      </p>
    </div>
  );
}
