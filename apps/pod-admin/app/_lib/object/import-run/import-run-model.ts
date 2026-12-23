/**
 * How an import run's Items section is arranged — pure. The pod decides each
 * item's status and every count (`focusSessions.importRun`, the server's
 * `import-run-model.ts`); this only orders what it answered, drops what is
 * empty (OMIT) and names each row's door. No status, count or stage is
 * derived here; the shapes are the door's own (inferred from the router).
 */
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { objectPage } from "../content/markdown-model";
import { workItems, type WorkRead } from "../work-model";
import type { RunOutcome } from "../../../(admin)/health/_lib/health-page-model";

type RunRead = inferRouterOutputs<AppRouter>["focusSessions"]["importRun"];
export type RunView = Extract<RunRead, { status: "import" }>;
export type RunCounts = RunView["counts"];
export type ItemStatus = keyof RunView["items"];
export type RunItem = RunView["items"][ItemStatus]["rows"][number];

/**
 * Where each group sits on the page: what needs the person first. Typed by
 * the door's statuses, so a status the pod adds or drops fails the typecheck
 * here (and `import-run-section.test.tsx` checks every one is placed).
 */
const PLACE: Record<ItemStatus | "needs_a_home", number> = {
  failed: 0,
  proposed: 1,
  needs_a_home: 2,
  waiting: 3,
  skipped: 4,
  created: 5,
};

/** Every group the page can draw, in page order. */
export const GROUP_ORDER = (
  Object.keys(PLACE) as Array<keyof typeof PLACE>
).sort((a, b) => PLACE[a] - PLACE[b]);

export type RunGroup =
  | {
      kind: "status";
      status: ItemStatus;
      total: number;
      rows: RunItem[];
    }
  | { kind: "home"; count: number; paths: string[] };

/** The groups with something in them, in page order (an empty one is OMITTED). */
export function runGroups(view: RunView): RunGroup[] {
  return GROUP_ORDER.flatMap((key): RunGroup[] => {
    if (key === "needs_a_home") {
      return view.needsAHome ? [{ kind: "home", ...view.needsAHome }] : [];
    }
    const entry = view.items[key];
    return entry.total > 0
      ? [{ kind: "status", status: key, total: entry.total, rows: entry.rows }]
      : [];
  });
}

export type ReconcilePart =
  | "source"
  | "staged"
  | "alreadyInPod"
  | "emptySkipped"
  | "unchanged"
  | "needsAHome"
  | "surplus";

/**
 * The reconcile line, part by part. A number the run did not record, and a
 * zero, are not drawn; the one that does not add up is marked. What never
 * reached the pod is not a part: it is its own line, with what to do
 * (`counts.unaccounted`), kept apart from Failed.
 */
export function reconcileParts(
  counts: RunCounts
): Array<{ key: ReconcilePart; n: number; warn: boolean }> {
  const parts: Array<{ key: ReconcilePart; n: number; warn: boolean }> = [];
  const add = (key: ReconcilePart, n: number | null, warn = false) => {
    if (n) parts.push({ key, n, warn });
  };
  add("source", counts.source);
  add("staged", counts.staged);
  add("alreadyInPod", counts.alreadyInPod);
  add("emptySkipped", counts.emptySkipped);
  add("unchanged", counts.unchanged);
  add("needsAHome", counts.needsAHome);
  add("surplus", counts.surplus, true);
  return parts;
}

/**
 * True when a re-import has something to list: a change, a conflict or a
 * file missing from the source (the parts its section names and rows). A
 * first import, or a re-run that changed nothing, reads a `reimport` with
 * all of them zero: its section is OMITTED, never a heading over nothing
 * (S3 run 6121331d, 17 Dec).
 */
export function reimportShown(
  reimport: RunView["reimport"]
): reimport is NonNullable<RunView["reimport"]> {
  return (
    !!reimport &&
    (reimport.changed > 0 ||
      reimport.conflicts > 0 ||
      reimport.missing > 0 ||
      reimport.rows.changed.length > 0 ||
      reimport.rows.missing.length > 0)
  );
}

/** True when the run has nothing at all to show beyond its counts. */
export function runIsEmpty(view: RunView): boolean {
  return (
    view.counts.staged === 0 &&
    view.counts.source === null &&
    !view.needsAHome &&
    !reimportShown(view.reimport) &&
    !view.folders
  );
}

/**
 * Where an item row opens, as the pod said (`opens`): the review of the
 * proposal its status comes from, else its staged source; nothing when the
 * source is gone.
 */
export function itemHref(item: RunItem): string | null {
  if (item.opens === "proposal" && item.proposalId) {
    return objectPage("proposal", item.proposalId);
  }
  return item.opens === "source" ? objectPage("document", item.id) : null;
}

/** The path, unless it only repeats the title (`Weekly review.md`). */
export function pathToShow(title: string, path: string | null): string | null {
  if (!path) return null;
  const file = path.split("/").pop() ?? path;
  const name = title.trim();
  return file === name || file === `${name}.md` ? null : path;
}

/**
 * The Import playbook's stage keys, as the import door moves a run through
 * them (`IMPORT_STAGE_KEYS`, `packages/api/src/services/import/import-playbook.ts`;
 * a mirror pinned equal by `import-run-model.test.ts`). The page never shows
 * a key: a stage's words are the name its session holds.
 */
export const IMPORT_RUN_STAGE_KEYS = [
  "collect",
  "structure",
  "review",
  "commit",
] as const;

/** The stages in which the pod is still bringing items in and reading them. */
const MOVING_STAGES: ReadonlySet<string> = new Set(["collect", "structure"]);

/** How often the page reads the run again while its items still move. */
export const IMPORT_RUN_REFETCH_MS = 15_000;

/** The stage an import run stands on, from the page's work read; null = none it could read. */
export function importRunStage(
  read: WorkRead,
  sessionId: string
): { key: string; name: string } | null {
  const item = workItems(read).find((i) => i.sessionId === sessionId);
  if (!item || item.stages.status !== "ok" || !item.stages.current) {
    return null;
  }
  const key = item.stages.current;
  const stage = item.stages.items.find((s) => s.key === key);
  return { key, name: stage?.name || key };
}

/** True while the run is in a stage that still brings items in or reads them. */
export function importRunMoving(stageKey: string | null | undefined): boolean {
  return !!stageKey && MOVING_STAGES.has(stageKey);
}

/** The refetch of a read that follows the run: on while it moves, else off. */
export function importRunRefetchMs(
  stageKey: string | null | undefined
): number | false {
  return importRunMoving(stageKey) ? IMPORT_RUN_REFETCH_MS : false;
}

/**
 * The header's ONE filled button is "Review {n} items" when the run stands
 * on Review and items wait for it (founder product question B, default);
 * the Items section's own small door then steps aside.
 */
export function reviewLeads(
  stageKey: string | null | undefined,
  proposed: number
): boolean {
  return stageKey === "review" && proposed > 0;
}

/** Where a background read stands, from `metadata.run.progress` (the corpus job writes it). */
export type RunProgressLine =
  | { kind: "files"; n: number; total: number }
  | { kind: "part"; chunk: number; chunks: number }
  | { kind: "reading"; total: number }
  | { kind: "failed" };

const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;

/**
 * The progress line of a run: files read of the total, else the part it is
 * on, else how many it reads; a stopped read says so. A finished one, one
 * no background job drives, or a malformed value: none.
 */
export function runProgressOf(metadata: unknown): RunProgressLine | null {
  const run = (metadata as { run?: unknown } | null | undefined)?.run;
  const progress =
    run && typeof run === "object"
      ? (run as { progress?: unknown }).progress
      : undefined;
  if (!progress || typeof progress !== "object") return null;
  const p = progress as Record<string, unknown>;
  if (p.state === "failed") return { kind: "failed" };
  if (p.state !== "running") return null;
  const total = count(p.filesTotal) ?? 0;
  const n = count(p.filesProcessed);
  if (n !== null && total > 0) return { kind: "files", n, total };
  const chunk = count(p.chunk);
  const chunks = count(p.chunks);
  if (chunk !== null && chunks) return { kind: "part", chunk, chunks };
  return total > 0 ? { kind: "reading", total } : null;
}

// ─── What the run made (its result page, decision 99b638b1) ─────────────────

/**
 * What an import run MADE, as the run read answers it (`made`, the server's
 * `import-run-made.ts`): the records its approved proposals created, by kind;
 * the projects and views they made; and the ONE invitation to have an AI draw
 * the vault's home (null: the pod has no playbook for it, OMIT). Null until a
 * proposal of the run is approved.
 */
export interface RunMade {
  total: number;
  byKind: Array<{ kind: string; n: number }>;
  projects: Array<{ id: string; name: string; reused: boolean }>;
  views: Array<{ id: string; name: string; viewType: string }>;
  workspaceId: string | null;
  homeInvite: { playbookId: string; params: { what: string } } | null;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;
const whole = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;

/**
 * The run read's `made`, narrowed. The door returns it typed; this reads it
 * through a narrow until the generated router types carry it (then it is
 * `RunView["made"]`). A malformed row is dropped, never drawn as made.
 */
export function runMadeOf(read: unknown): RunMade | null {
  const made = isObj(read) && isObj(read.made) ? read.made : null;
  if (!made) return null;
  const total = whole(made.total) ?? 0;
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const byKind = list(made.byKind).flatMap((k) => {
    const kind = isObj(k) ? text(k.kind) : null;
    const n = isObj(k) ? whole(k.n) : null;
    return kind && n ? [{ kind, n }] : [];
  });
  const projects = list(made.projects).flatMap((p) => {
    const id = isObj(p) ? text(p.id) : null;
    const name = isObj(p) ? text(p.name) : null;
    return id && name
      ? [{ id, name, reused: isObj(p) && p.reused === true }]
      : [];
  });
  const views = list(made.views).flatMap((v) => {
    const id = isObj(v) ? text(v.id) : null;
    const name = isObj(v) ? text(v.name) : null;
    return id && name
      ? [{ id, name, viewType: (isObj(v) && text(v.viewType)) || "" }]
      : [];
  });
  const invite = isObj(made.homeInvite) ? made.homeInvite : null;
  const playbookId = invite ? text(invite.playbookId) : null;
  const what = invite && isObj(invite.params) ? text(invite.params.what) : null;
  return {
    total,
    byKind,
    projects,
    views,
    workspaceId: text(made.workspaceId),
    homeInvite: playbookId && what ? { playbookId, params: { what } } : null,
  };
}

/** True when the run made something the section can show. */
export function runMadeShown(made: RunMade | null): made is RunMade {
  return (
    !!made &&
    (made.total > 0 || made.projects.length > 0 || made.views.length > 0)
  );
}

/** Rows of a "What it made" list drawn before "Show all N". */
export const MADE_ROWS_SHOWN = 5;

/** The words of what the home's run answered (keys of `copy.ts`). */
export type HomeNoticeKey =
  | "made.home.opened"
  | "made.home.proposed"
  | "made.home.draft"
  | "made.home.blocked"
  | "made.home.notStarted"
  | "made.home.failed";

export interface HomeNotice {
  key: HomeNoticeKey;
  color: "default" | "success" | "warning" | "danger";
  /** Its door: the run, the request, or the draft. */
  href: string | null;
  /** The pod's own reason, or the skills to enable, as a detail. */
  detail: string | null;
  skills: string[];
  /** A run (or the request for one) exists: the button steps back. */
  started: boolean;
}

/**
 * What the page tells the person once the run door answered "Create this
 * vault's home" (the run outcome is the health page's one reading,
 * `runOutcome` / `runFailure`): running → its run; proposed → the request;
 * draft → the draft; anything else says it did not start, and why.
 */
export function homeRunNotice(outcome: RunOutcome): HomeNotice {
  const base = { href: null, detail: null, skills: [], started: false };
  switch (outcome.kind) {
    case "opened":
      return {
        ...base,
        key: "made.home.opened",
        color: "success",
        href: outcome.href,
        started: true,
      };
    case "proposed":
      return {
        ...base,
        key: "made.home.proposed",
        color: "default",
        href: outcome.href,
        started: true,
      };
    case "draft":
      return {
        ...base,
        key: "made.home.draft",
        color: "default",
        href: outcome.href,
        started: true,
      };
    case "blocked":
      return {
        ...base,
        key: "made.home.blocked",
        color: "warning",
        skills: outcome.skills,
        detail: outcome.skills.length > 0 ? null : outcome.detail,
      };
    case "notStarted":
      return {
        ...base,
        key: "made.home.notStarted",
        color: "warning",
        detail: outcome.detail,
      };
    case "failed":
      return {
        ...base,
        key: "made.home.failed",
        color: "danger",
        detail: outcome.detail,
      };
  }
}
