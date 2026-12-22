/**
 * A kind's Home (founder, 21-22 Dec 2026, "Kind Home: the concept"):
 * `/kinds/[slug]` is where that kind of work lives, in three tabs: Home (the
 * default design, or the Home someone chose), Records and Work; a brand-new
 * empty kind has none. There is no Settings tab: what it held is a line of
 * the side panel or an item of the ⋯ menu. PURE: the reads in, what each tab
 * draws out, tested at the seam.
 *
 * Nothing is hard-coded from a kind's slug. The stages are the kind's
 * DECLARED lifecycle (`lifecycle.get`), their counts the board's
 * (`lifecycle.board`), the processes the playbooks whose subject is the kind
 * (`profiles.adminKindsOverview`), the starts the activators each playbook
 * declares (`playbooks.get` `subjectProfile.activators`). A read that failed
 * is never folded into "none": callers pass the read state through
 * `sectionRead`-style flags and draw a failure, not an empty list.
 */

export const KIND_TABS = ["home", "records", "work"] as const;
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

// ─── The shape of the page: which state it is in ────────────────────────────

/**
 * The page's state, from facts only: a role is worn, an empty kind has no
 * records yet, anything else is a kind at work. `total` null = not read.
 */
export type KindShape = "role" | "empty" | "busy";

export function kindShape(role: boolean, total: number | null): KindShape {
  if (role) return "role";
  return total === 0 ? "empty" : "busy";
}

/**
 * The tabs a state shows: a brand-new empty kind has NONE (a step not
 * reached is not drawn: nothing to find or shape yet).
 */
export function tabsFor(shape: KindShape): readonly KindTab[] {
  return shape === "empty" ? [] : KIND_TABS;
}

// ─── Where they stand ───────────────────────────────────────────────────────

/** `lost` ends a record's life without finishing it; `done` finishes it. */
const ENDED_CATEGORY = "lost";
const FINISH_CATEGORY = "done";

export interface StageGroups {
  /** Stages with records that are not ended, in lifecycle order. */
  live: StageRow[];
  /** Ended stages (`lost`) holding records: under "Ended". */
  ended: StageRow[];
  /** Declared stages holding none: named in one line, never drawn as rows. */
  none: StageRow[];
  /** The stage whose end finishes the work (the LAST `done` one), or null. */
  finish: StageRow | null;
  /** Records counted across the groups (null counts are unmeasured, not 0). */
  total: number;
  /** A stage the board did not answer for: said, never folded into "none". */
  unmeasured: number;
}

/** The declared stages grouped for the "Where they stand" card. */
export function stageGroups(rows: readonly StageRow[]): StageGroups {
  const live: StageRow[] = [];
  const ended: StageRow[] = [];
  const none: StageRow[] = [];
  let total = 0;
  let unmeasured = 0;
  for (const r of rows) {
    if (r.count === null) {
      unmeasured += 1;
      continue;
    }
    total += r.count;
    if (r.count === 0) none.push(r);
    else if (r.category === ENDED_CATEGORY) ended.push(r);
    else live.push(r);
  }
  const finish =
    [...rows].reverse().find((r) => r.category === FINISH_CATEGORY) ?? null;
  return { live, ended, none, finish, total, unmeasured };
}

/** One segment of the stage bar: its share, never a hard-coded status. */
export interface BarSegment {
  key: string;
  tone: string;
  count: number;
  /** Percent of the measured records, at most 100. */
  share: number;
}

export function stageBar(groups: StageGroups): BarSegment[] {
  const all = [...groups.live, ...groups.ended];
  if (groups.total === 0) return [];
  return all.map((r) => ({
    key: r.key,
    tone: r.tone,
    count: r.count ?? 0,
    share: ((r.count ?? 0) / groups.total) * 100,
  }));
}

/**
 * The card "being worked now": the first `active` stage that holds records
 * (its label names the card), else null (OMIT). The records come from
 * `runningOnKind`.
 */
export function workingStage(rows: readonly StageRow[]): StageRow | null {
  return (
    rows.find((r) => r.category === "active" && (r.count ?? 0) > 0) ?? null
  );
}

// ─── The next move: the ONE filled button ───────────────────────────────────

export type NextMove =
  | { kind: "waiting"; n: number }
  | { kind: "new" }
  | { kind: "mark" }
  | { kind: "none" };

/**
 * The header's one filled button, per state (concept §5). Something of the
 * kind waits on you: that move leads. A role is worn, never made. A kind is
 * made (the first record is the first value). Loading or failed: none (Try
 * again lives inside the card).
 */
export function nextMove(input: {
  read: "loading" | "failed" | "ready";
  shape: KindShape;
  asksYou: number;
  /** While a start is being added, the header's button turns quiet. */
  editing?: boolean;
}): NextMove {
  if (input.read !== "ready" || input.editing) return { kind: "none" };
  if (input.shape === "role") return { kind: "mark" };
  if (input.asksYou > 0) return { kind: "waiting", n: input.asksYou };
  return { kind: "new" };
}

// ─── What a record holds ────────────────────────────────────────────────────

export interface HeldField {
  slug: string;
  label: string;
  type: string;
  required: boolean;
}

export interface FieldsHeld {
  shown: HeldField[];
  /** Fields behind the disclosure. */
  more: HeldField[];
}

/**
 * The first fields a record holds: the needed ones first (then the declared
 * order), `cap` shown, the rest behind "N more". Pure over `kindFields`.
 */
export function fieldsHeld(
  fields: readonly HeldField[],
  cap: number
): FieldsHeld {
  const needed = fields.filter((f) => f.required);
  const rest = fields.filter((f) => !f.required);
  const ordered = [...needed, ...rest];
  return { shown: ordered.slice(0, cap), more: ordered.slice(cap) };
}

// ─── The empty kind's invitation ────────────────────────────────────────────

/**
 * The process the empty kind's card names ("The nearest one: ‹process›"): the
 * first ACTIVE process that works the kind, else the first, else none.
 */
export function nearestProcess<T extends ProcessRefLike>(
  processes: readonly T[]
): T | null {
  return processes.find((p) => p.status === "active") ?? processes[0] ?? null;
}

// ─── The Records tab as a board ─────────────────────────────────────────────

export interface BoardRecord {
  id: string;
  status: string | null;
}

export interface RecordsColumn<T extends BoardRecord> {
  stage: StageRow;
  items: T[];
}

/**
 * The loaded records grouped under the declared stages, in lifecycle order.
 * A record on no declared stage keeps a column of its own at the end (never
 * dropped); empty declared stages are kept so a board shows every stage.
 */
export function recordsBoard<T extends BoardRecord>(
  stages: readonly StageRow[],
  items: readonly T[]
): RecordsColumn<T>[] {
  const declared = new Set(stages.map((s) => s.key));
  const cols: RecordsColumn<T>[] = stages
    .filter((s) => s.key !== UNCLASSIFIED_KEY)
    .map((stage) => ({
      stage,
      items: items.filter((i) => i.status === stage.key),
    }));
  const stray = items.filter((i) => !i.status || !declared.has(i.status));
  if (stray.length > 0) {
    cols.push({
      stage: {
        key: UNCLASSIFIED_KEY,
        label: "",
        tone: "neutral",
        category: null,
        count: stray.length,
      },
      items: stray,
    });
  }
  return cols;
}
