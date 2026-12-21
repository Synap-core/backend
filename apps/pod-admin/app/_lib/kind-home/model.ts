/**
 * A kind's Home (founder, 21 Dec 2026, "One subject per page", lane Kind
 * Home): `/kinds/[slug]` becomes where that kind of work lives, in four tabs:
 * Home (the default dashboard), Records, Work and Settings. PURE: the reads
 * in, what each tab draws out, tested at the seam.
 *
 * Nothing is hard-coded from a kind's slug. The stages are the kind's
 * DECLARED lifecycle (`lifecycle.get`), their counts the board's
 * (`lifecycle.board`), the processes the playbooks whose subject is the kind
 * (`profiles.adminKindsOverview`), the starts the activators each playbook
 * declares (`playbooks.get` `subjectProfile.activators`). A read that failed
 * is never folded into "none": callers pass the read state through
 * `sectionRead`-style flags and draw a failure, not an empty list.
 */

export const KIND_TABS = ["home", "records", "work", "settings"] as const;
export type KindTab = (typeof KIND_TABS)[number];

/** The tab a `?tab=` value names; anything else is the default, Home. */
export function kindTabFromParam(raw: string | null | undefined): KindTab {
  return (KIND_TABS as readonly string[]).includes(raw ?? "")
    ? (raw as KindTab)
    : "home";
}

// ─── Stages and their counts ────────────────────────────────────────────────

/** A lifecycle option, as `lifecycle.get` returns it. */
export interface StageOptionLike {
  key: string;
  label: string;
  category: string;
  tone: string;
}

/** One column of `lifecycle.board`. */
export interface BoardColumnLike {
  key: string;
  count: number;
  items: ReadonlyArray<{
    id: string;
    name: string | null;
    status: string | null;
    since: string;
  }>;
}

export const UNCLASSIFIED_KEY = "__unclassified";

export interface StageRow {
  key: string;
  label: string;
  tone: string;
  category: string | null;
  /** null = the board did not answer for this stage (unmeasured, not 0). */
  count: number | null;
}

/**
 * The declared stages in order, each with its count; a column no option
 * declares (`__unclassified`) follows when it holds anything, so no record
 * is dropped from the total.
 */
export function stageRows(
  options: readonly StageOptionLike[],
  columns: readonly BoardColumnLike[] | null
): StageRow[] {
  const byKey = new Map((columns ?? []).map((c) => [c.key, c] as const));
  const rows: StageRow[] = options.map((o) => ({
    key: o.key,
    label: o.label,
    tone: o.tone,
    category: o.category,
    count: columns === null ? null : (byKey.get(o.key)?.count ?? 0),
  }));
  const stray = byKey.get(UNCLASSIFIED_KEY);
  if (stray && stray.count > 0) {
    rows.push({
      key: UNCLASSIFIED_KEY,
      label: "",
      tone: "neutral",
      category: null,
      count: stray.count,
    });
  }
  return rows;
}

/** A record that changed stage lately. */
export interface MovedRecord {
  id: string;
  name: string | null;
  status: string | null;
  since: string;
}

/**
 * The records that entered their stage most recently, newest first, capped:
 * "what changed lately", from the board's own `since` (the last transition,
 * else when it was created).
 */
export function recentlyMoved(
  columns: readonly BoardColumnLike[] | null,
  cap: number
): MovedRecord[] {
  if (!columns) return [];
  return columns
    .flatMap((c) => c.items)
    .map((i) => ({ id: i.id, name: i.name, status: i.status, since: i.since }))
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since))
    .slice(0, cap);
}

// ─── What is running on its records ─────────────────────────────────────────

export interface MovingItemLike {
  entityId: string;
  title: string | null;
  profileSlug: string | null;
  work: ReadonlyArray<{ sessionId: string; live: boolean; asksYou: boolean }>;
}

export interface RunningOn {
  /** Records of this kind with open work on them. */
  records: MovingItemLike[];
  sessions: number;
  live: number;
  asksYou: number;
}

/** From `lifecycle.moving`: only the records of THIS kind. */
export function runningOnKind(
  items: readonly MovingItemLike[],
  slug: string
): RunningOn {
  const records = items.filter(
    (i) => i.profileSlug === slug && i.work.length > 0
  );
  const work = records.flatMap((r) => r.work);
  return {
    records,
    sessions: work.length,
    live: work.filter((w) => w.live).length,
    asksYou: work.filter((w) => w.asksYou).length,
  };
}

// ─── Starts, by stage ───────────────────────────────────────────────────────

/** A declared start, as read off a playbook's `subjectProfile.activators`. */
export type StartOn =
  { on: "created" } | { on: "enters_status"; status: string };

/**
 * The starts a playbook declares that this page can place on a stage:
 * `created` and `enters_status`. Other activators (a schedule, a link) are
 * not tied to a stage and are left out here, on purpose.
 */
export function startsOf(subjectProfile: unknown): StartOn[] {
  const raw = (subjectProfile as { activators?: unknown } | null)?.activators;
  if (!Array.isArray(raw)) return [];
  const out: StartOn[] = [];
  for (const a of raw) {
    if (!a || typeof a !== "object") continue;
    const on = (a as { on?: unknown }).on;
    if (on === "created") out.push({ on: "created" });
    else if (
      on === "enters_status" &&
      typeof (a as { status?: unknown }).status === "string"
    ) {
      out.push({
        on: "enters_status",
        status: (a as { status: string }).status,
      });
    }
  }
  return out;
}

export interface ProcessRefLike {
  id: string;
  name: string;
  status: string;
}

/** A process with its starts; `starts` is null while/if they were not read. */
export interface ProcessWithStarts extends ProcessRefLike {
  starts: StartOn[] | null;
}

export interface StageStarts {
  stage: StageRow;
  /** Processes that start when a record ENTERS this stage. */
  starting: ProcessRefLike[];
}

export interface WorkMap {
  /** Processes that start when a record of the kind is created. */
  onCreate: ProcessRefLike[];
  stages: StageStarts[];
  /** Start on a stage the lifecycle no longer declares. */
  orphaned: ProcessRefLike[];
  /** Work on this kind that no start places: started by hand or by other means. */
  others: ProcessRefLike[];
  /** Processes whose starts could not be read: never drawn as "no start". */
  unread: ProcessRefLike[];
}

const refOf = (p: ProcessRefLike): ProcessRefLike => ({
  id: p.id,
  name: p.name,
  status: p.status,
});

/**
 * The Work tab: the lifecycle as a row of stages, each with the processes
 * that start there, then what is left (created, orphaned, unplaced, unread).
 * A process can appear on several stages.
 */
export function workMap(
  stages: readonly StageRow[],
  processes: readonly ProcessWithStarts[]
): WorkMap {
  const declared = new Set(stages.map((s) => s.key));
  const onCreate: ProcessRefLike[] = [];
  const orphaned: ProcessRefLike[] = [];
  const others: ProcessRefLike[] = [];
  const unread: ProcessRefLike[] = [];
  const byStage = new Map<string, ProcessRefLike[]>();
  for (const p of processes) {
    if (p.starts === null) {
      unread.push(refOf(p));
      continue;
    }
    if (p.starts.length === 0) {
      others.push(refOf(p));
      continue;
    }
    let orphan = false;
    for (const s of p.starts) {
      if (s.on === "created") onCreate.push(refOf(p));
      else if (declared.has(s.status)) {
        byStage.set(s.status, [...(byStage.get(s.status) ?? []), refOf(p)]);
      } else orphan = true;
    }
    if (orphan) orphaned.push(refOf(p));
  }
  return {
    onCreate,
    stages: stages.map((stage) => ({
      stage,
      starting: byStage.get(stage.key) ?? [],
    })),
    orphaned,
    others,
    unread,
  };
}

// ─── Home's invitations ─────────────────────────────────────────────────────

export type HomeEmpty = "role" | "no-records" | null;

/** Why the Home has nothing to count: a role has no records of its own. */
export function homeEmptyState(role: boolean, total: number | null): HomeEmpty {
  if (role) return "role";
  return total === 0 ? "no-records" : null;
}
