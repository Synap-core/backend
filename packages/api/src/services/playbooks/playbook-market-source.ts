/**
 * playbook-market-source — the source-link + managed-field contract for a
 * playbook INSTALLED FROM A PACKAGE (workspace template, pack, capability).
 *
 * WHY. A package re-install / template update never reached an installed
 * playbook: the applier REUSES a playbook by (workspace, lower(name)) and never
 * updated it, and the boot reconcile explicitly did not handle playbooks. So
 * grants.yaml's 6-step "Grant Process", stripped to a stageless session by the
 * old door schemas, could never be repaired by shipping the fix.
 *
 * This reuses the SAME mechanism views/skills/automations use
 * (`capabilities/market-source.ts`): a `metadata.marketSource` stamp
 * `{packageSlug, packageVersion, installedAt, baseline}` and the field-level
 * 3-way merge `threeWayMergeFields` — a field advances to the template only
 * while the row still holds the value we last wrote; a field the owner edited
 * is OWNER-OWNED, left alone and reported, never forced.
 *
 * INVARIANT 2 (backend-rules): the managed field set is DERIVED from the
 * applier's projection, never hand-maintained apart from it. The applier writes
 * a package playbook as `caller.create({ ...projectPlaybookDefinition(def),
 * <UNMANAGED keys> })` — so `PLAYBOOK_MANAGED_FIELDS` IS the projection, the
 * baseline is recorded from exactly that projection, and the reconcile's
 * `desired` is built by the same function. Two guards keep it that way:
 *  - the compile-time floor below: every key of the package playbook schema is
 *    classified MANAGED or UNMANAGED, so a new schema field stops the build
 *    until someone decides;
 *  - `playbook-market-source.projection-parity.tripwire.test.ts` parses the
 *    applier's own `caller.create({...})` and refuses any key written outside
 *    the projection that is not declared UNMANAGED.
 *
 * INVARIANT 1: the per-row baseline asserts only the fields the applier wrote
 * and the comparator reads (the SAME list) — a narrowed marker.
 *
 * Running tracks are never touched: a track runs off its own
 * `definition_snapshot` (types/units/track.ts), and this module only ever
 * writes the `playbooks` row through the governed `playbooks.update` door. A
 * template update therefore reaches the NEXT track started from the playbook,
 * never a live one.
 *
 * Pure: no clock, no database. The effectful half is
 * `reconcile-installed-playbooks.ts`.
 */

import {
  buildMarketSource,
  deepEqual,
  readMarketSource,
  stampMarketSource,
  threeWayMergeFields,
} from "../capabilities/market-source.js";
import {
  foldPlaybookTools,
  packagePlaybookDefinitionSchema,
  type PackagePlaybookDefinition,
} from "../../schemas/playbook-definition.js";
import {
  activatorKey,
  carryProcessOver,
  foldProcessIntoSubjectProfile,
  readPlaybookProcess,
} from "../../schemas/playbook-process.js";
import { foldScheduleInput } from "../../schemas/playbook-schedule.js";
import { DEFAULT_PLAYBOOK_WORK } from "@synap-core/types/agents";
import { readToolsList } from "@synap/playbooks";

/**
 * `metadata.goal` (what a goal template says about its goal,
 * `schemas/goal-template.ts`) is the template's, inside a bag that is the
 * owner's: this ONE key of it merges like a managed field, so a template that
 * adds or changes it reaches installed pods and an owner's edit is kept. It
 * is written through the metadata bag, never as a row field.
 */
export const GOAL_TEMPLATE_KEY = "metadata.goal";

/** Definition fields the applier writes from the template — reconciled. */
export const PLAYBOOK_MANAGED_FIELDS = [
  "description",
  "goalTemplate",
  "params",
  "inputStrategy",
  "channelSpec",
  "expectedOutputs",
  "stages",
  "criteria",
  // MANAGED, deliberately. What a run of a template's playbook may use
  // ("only these", 0419) must REACH an installed pod when the template
  // changes it — the same reason `stages`/`criteria` are managed. Leaving it
  // out is precisely the defect backend-rules.md records: a field the applier
  // writes but the reconcile never compares reaches ZERO pods, silently and
  // forever, because the baseline is stamped from the same projection that
  // skipped it. The deprecated `requiredIntents` / `grants` a package may
  // still send are folded into it first (`projectPlaybookDefinition`).
  "tools",
  // MANAGED for the same reason: a template that changes the rules its
  // playbook follows (a ref added, a filter narrowed) must reach installed
  // pods. Refs, never ids, so the declaration is the same on every pod.
  "guidance",
  "subjectProfile",
  "executor",
  "scope",
  // The tools it needs (0416) are part of what the step IS: a template
  // change must reach installed pods like `stages` does.
  "requires",
  // Who runs it (0416) is projected (an install carries the template's
  // runner) but POD-OWNED on every later pass: see `POD_OWNED_RUNNER` below.
  "runner",
  // Its declared work type (0501): a template that declares or changes it
  // must reach installed pods, or a code playbook stays a folder run there.
  "work",
] as const satisfies ReadonlyArray<keyof PackagePlaybookDefinition>;

/**
 * Definition fields deliberately NOT reconciled, each with its reason:
 *  - `name`     — the MATCH key. A rename the template declares
 *                 (`formerNames`) is the person's to take: `template-names.ts`
 *                 (@synap/database) writes it, and keeps the name in the
 *                 baseline.
 *  - `key`      — what the item is known by whatever its name: kept in the
 *                 source link (`marketSource.key`), never a row field.
 *  - `formerNames` — what that rename is matched by; never a row field.
 *  - `movedFrom` — the template it came from: the installed one is taken over
 *                 (`template-apply/template-items.ts`); never a row field.
 *  - `page`     — an attached cell, never a row field: set after the cells are
 *                 in, by the rule a space's Home follows (`playbook-page.ts`).
 *  - `status`   — owner lifecycle (activate / pause / archive); a template
 *                 default must never re-activate a playbook the owner paused.
 *  - `metadata` — the owner's bag, and it CARRIES `marketSource` itself. Its
 *                 one template-owned key is {@link GOAL_TEMPLATE_KEY}.
 *  - `grants`   — link edges, not row fields; re-ensured idempotently on every
 *                 apply by `grantPlaybookLinks`. As run tools they are
 *                 folded into `tools` (managed).
 *  - `requiredIntents` — deprecated input with no column since 0419: folded
 *                 into `tools` (managed) by {@link projectPlaybookDefinition}.
 *  - `activators` / `humanOnlyStatuses` — NOT unreconciled: they have no
 *                 column and are FOLDED into `subjectProfile` (managed) by
 *                 {@link projectPlaybookDefinition} through the one fold
 *                 (`foldProcessIntoSubjectProfile`), so a template change to
 *                 them reaches pods as a `subjectProfile` change. Listed here
 *                 only because they are not row fields of their own.
 *  - `schedule` — RETIRED input: folded into a `schedule` activator inside
 *                 `subjectProfile` (managed) by {@link projectPlaybookDefinition}
 *                 through the write door's fold (`foldScheduleInput`).
 */
export const PLAYBOOK_UNMANAGED_FIELDS = [
  "name",
  "key",
  "formerNames",
  "movedFrom",
  "page",
  "status",
  "metadata",
  "grants",
  "requiredIntents",
  "activators",
  "humanOnlyStatuses",
  "schedule",
] as const satisfies ReadonlyArray<keyof PackagePlaybookDefinition>;

export type PlaybookManagedField = (typeof PLAYBOOK_MANAGED_FIELDS)[number];

// Compile-time coverage floor: a field added to the package playbook schema
// that is in neither list makes `_Classified` `never` ⇒ the build stops.
type _Classified =
  Exclude<
    keyof PackagePlaybookDefinition,
    PlaybookManagedField | (typeof PLAYBOOK_UNMANAGED_FIELDS)[number]
  > extends never
    ? true
    : never;
const _classified: _Classified = true;
void _classified;

/**
 * THE projection: the managed fields of a (loose) definition, keys whose value
 * is `undefined` omitted. The applier spreads this into `playbooks.create`, the
 * baseline is stamped from it, and the reconcile builds `desired` with it.
 */
export function projectPlaybookDefinition<
  T extends Partial<Record<PlaybookManagedField, unknown>>,
>(def: T): Pick<T, PlaybookManagedField & keyof T> {
  const out: Record<string, unknown> = {};
  for (const k of PLAYBOOK_MANAGED_FIELDS) {
    const v = (def as Record<string, unknown>)[k];
    if (v !== undefined) out[k] = v;
  }
  // The process declarations ride INSIDE `subjectProfile` (no column of their
  // own) — folded here so the applier's create, the stamped baseline and the
  // reconcile's `desired` all carry them, through the ONE fold.
  const folded = foldProcessIntoSubjectProfile(
    def as Parameters<typeof foldProcessIntoSubjectProfile>[0]
  );
  if (folded !== undefined) out.subjectProfile = folded;
  // A RETIRED `schedule` rides there too, as the activator it says. One that
  // cannot become one is passed on, so the create door refuses it out loud; a
  // reconcile does not compare it (unmanaged). Only an old package version
  // carries one: the catalog validator refuses `schedule`.
  const schedule = (def as { schedule?: unknown }).schedule;
  if (schedule) {
    const sched = foldScheduleInput(
      schedule,
      out.subjectProfile ?? (def as { subjectProfile?: unknown }).subjectProfile
    );
    if ("error" in sched) out.schedule = schedule;
    else out.subjectProfile = sched.subjectProfile;
  }
  // The ONE tools list: a package's deprecated `requiredIntents`, its
  // `grants` names and its stages' `grants` fold into `tools`, so the create,
  // the stamped baseline and the reconcile's `desired` carry one field.
  const d = def as {
    tools?: string[];
    requiredIntents?: string[];
    grants?: string[];
    stages?: Array<Record<string, unknown>>;
  };
  const tools = foldPlaybookTools(d);
  // ALWAYS projected, `[]` when the template declares none: a baseline
  // stamped from this projection then always has `tools`, so a baseline
  // WITHOUT it is one stamped before 0419 (see planPlaybookReconcile).
  out.tools = tools.tools ?? [];
  if (tools.stages !== undefined) out.stages = tools.stages;
  return out as Pick<T, PlaybookManagedField & keyof T>;
}

/** Stamp the source-link on a freshly-created package playbook's metadata. */
export function stampPlaybookMarketSource(
  metadata: Record<string, unknown> | undefined,
  projected: Record<string, unknown>,
  opts: {
    packageSlug: string;
    packageVersion?: string | null;
    installedAt: string;
    /** The name the template gives it, kept to recognise it once renamed. */
    name?: string;
    /** Its key in the template (`packagePlaybookDefinitionSchema.key`). */
    key?: string;
    grantsOwed?: true;
  }
): Record<string, unknown> {
  const baseline = {
    ...projected,
    ...(metadata?.goal === undefined
      ? {}
      : { [GOAL_TEMPLATE_KEY]: metadata.goal }),
    ...(opts.name ? { name: opts.name } : {}),
  };
  return stampMarketSource(
    metadata,
    buildMarketSource(withWork(baseline), {
      ...opts,
      created: true,
    })
  );
}

/**
 * A baseline always records `work` (0501): the template's declaration, else
 * the column default the created row holds. A later declaration then merges
 * like any managed field, and an owner's edit of it is kept.
 */
function withWork(baseline: Record<string, unknown>): Record<string, unknown> {
  return "work" in baseline
    ? baseline
    : { ...baseline, work: DEFAULT_PLAYBOOK_WORK };
}

/**
 * The DB column defaults a row carries for a field the create never set. A
 * live value equal to one of these is "never authored": the template's may fill it.
 */
function isEmptyDefault(
  k: PlaybookManagedField | typeof GOAL_TEMPLATE_KEY,
  v: unknown
): boolean {
  if (v === undefined || v === null) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") {
    const keys = Object.keys(v as object);
    if (keys.length === 0) return true;
    // inputStrategy's column default is `{ kind: "none" }`.
    return k === "inputStrategy" && deepEqual(v, { kind: "none" });
  }
  // `work`'s column default (0501): a row that never declared one holds it.
  if (k === "work") return v === DEFAULT_PLAYBOOK_WORK;
  return typeof v === "string" && v.length === 0;
}

export type PlaybookReconcileKind =
  "up-to-date" | "updated" | "yours" | "foreign";

export interface PlaybookReconcilePlan {
  kind: PlaybookReconcileKind;
  /** Managed fields to WRITE (only fields that change). Empty = no row write. */
  patch: Record<string, unknown>;
  /** The full metadata bag to persist (with the advanced `marketSource`), or
   *  null when metadata need not change. */
  metadata: Record<string, unknown> | null;
  applied: string[];
  /** Fields the owner edited — left alone, reported. */
  ownerOwned: string[];
  /**
   * POD-OWNED changes the template made that this pass did NOT apply: the
   * playbook's `runner` (`"runner"`) or a step's (`"stages.<key>.runner"`).
   * Each is a keep-or-drop line for a person (apply it with
   * `playbooks.update`); it stays listed until they do or the template
   * reverts it.
   */
  held: string[];
  /** Entries this plan adds to its list of what it may use. */
  toolsAdded: string[];
}

/**
 * WHO RUNS IT is the pod's (founder via the lead, 9 Nov 2026: a template says
 * what to do; which person, agent or computer does it on this pod is the pod's
 * choice — "Claude Code on my Mac" for a step must survive a catalog update).
 * So a playbook's `runner` and every stage's `runner` are installed from the
 * template once, then never written by a reconcile: a template that changes
 * one is reported `held` (a keep-or-drop line), the row keeps its value and
 * the baseline keeps the template's old value, so the line stays offered. A
 * stage the template adds takes the template's runner (there is nothing of
 * the pod's to keep). The merge reads `stages` WITHOUT runners, like lessons,
 * so a pod's runner never freezes the template's other stage changes.
 */
const POD_OWNED_RUNNER = "runner";

function stagesWithoutRunners(stages: unknown): unknown {
  if (!Array.isArray(stages)) return stages;
  return stages.map((stage) => {
    if (!stage || typeof stage !== "object" || !("runner" in stage)) {
      return stage;
    }
    const { runner: _runner, ...rest } = stage as Record<string, unknown>;
    return rest;
  });
}

/** key → the stage's runner (absent key = the stage names none). */
function stageRunners(stages: unknown): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (!Array.isArray(stages)) return out;
  for (const stage of stages) {
    if (!stage || typeof stage !== "object") continue;
    const { key, runner } = stage as { key?: unknown; runner?: unknown };
    if (typeof key === "string" && runner !== undefined) out.set(key, runner);
  }
  return out;
}

function stageKeys(stages: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(stages)) return out;
  for (const stage of stages) {
    const key = (stage as { key?: unknown } | null)?.key;
    if (typeof key === "string") out.add(key);
  }
  return out;
}

/** `stages` with each stage's runner set from `runners` (absent = none). */
function withStageRunners(
  stages: unknown,
  runnerOf: (key: string, stage: Record<string, unknown>) => unknown
): unknown {
  if (!Array.isArray(stages)) return stages;
  return stages.map((stage) => {
    if (!stage || typeof stage !== "object") return stage;
    const s = stage as Record<string, unknown>;
    if (typeof s.key !== "string") return stage;
    const { runner: _drop, ...rest } = s;
    const runner = runnerOf(s.key, s);
    return runner === undefined ? rest : { ...rest, runner };
  });
}

/**
 * The pod-owned runners of one pass: which template runner changes are held,
 * the runners the row keeps, and the baseline's runners afterwards (the old
 * template value where held, so the line stays offered).
 */
function planPodOwnedRunners(p: {
  live: Record<string, unknown>;
  /** The template's previous values. */
  baseline: Record<string, unknown>;
  desired: Record<string, unknown>;
}): {
  held: string[];
  baselineRunner: unknown;
  liveStageRunner: (key: string) => unknown;
  baselineStageRunner: (key: string, desiredRunner: unknown) => unknown;
} {
  const held: string[] = [];
  const changed = (d: unknown, b: unknown, l: unknown) =>
    !deepEqual(d, b) && !deepEqual(d, l);
  // The playbook's runner.
  const dTop = p.desired[POD_OWNED_RUNNER];
  const bTop = p.baseline[POD_OWNED_RUNNER];
  const lTop = p.live[POD_OWNED_RUNNER];
  let baselineRunner: unknown = dTop;
  if (dTop !== undefined && changed(dTop, bTop, lTop)) {
    held.push(POD_OWNED_RUNNER);
    baselineRunner = bTop;
  }
  // Each stage's runner.
  const dStages = stageRunners(p.desired.stages);
  const bStages = stageRunners(p.baseline.stages);
  const lStages = stageRunners(p.live.stages);
  const liveKeys = stageKeys(p.live.stages);
  const heldStages = new Set<string>();
  for (const key of stageKeys(p.desired.stages)) {
    if (!liveKeys.has(key)) continue; // a new step: the template's runner
    const d = dStages.get(key);
    const l = lStages.get(key);
    const b = bStages.get(key);
    if (changed(d, b, l)) {
      heldStages.add(key);
      held.push(`stages.${key}.${POD_OWNED_RUNNER}`);
    }
  }
  return {
    held,
    baselineRunner,
    liveStageRunner: (key) =>
      liveKeys.has(key) ? lStages.get(key) : dStages.get(key),
    baselineStageRunner: (key, desiredRunner) =>
      heldStages.has(key) ? bStages.get(key) : desiredRunner,
  };
}

/**
 * A stage's `lessons` belong to the POD, not to the template or the owner: the
 * lessons scanner revises them on the live row (`playbook-lessons-scanner.ts`,
 * an approved `playbook/update`), and no template writes them. Compared as part
 * of `stages`, one learned lesson made the live stages differ from the baseline,
 * so the 3-way merge called the whole field OWNER-OWNED and no template change
 * to any stage reached that pod again, silently ("Draft a first message",
 * 6 Nov 2026: its goal followed the catalog, its stages kept text the catalog
 * had dropped 3 days earlier). So the merge reads the live stages WITHOUT their
 * lessons, and a stage the template advances keeps the lessons its live twin
 * (same `key`) had learned, unless the template declares its own.
 */
function stagesWithoutLessons(stages: unknown): unknown {
  if (!Array.isArray(stages)) return stages;
  return stages.map((stage) => {
    if (!stage || typeof stage !== "object" || !("lessons" in stage)) {
      return stage;
    }
    const { lessons: _lessons, ...rest } = stage as Record<string, unknown>;
    return rest;
  });
}

function graftStageLessons(next: unknown, liveStages: unknown): unknown {
  if (!Array.isArray(next) || !Array.isArray(liveStages)) return next;
  const learned = new Map<string, unknown>();
  for (const stage of liveStages) {
    if (!stage || typeof stage !== "object") continue;
    const { key, lessons } = stage as { key?: unknown; lessons?: unknown };
    if (typeof key === "string" && Array.isArray(lessons) && lessons.length) {
      learned.set(key, lessons);
    }
  }
  if (learned.size === 0) return next;
  return next.map((stage) => {
    if (!stage || typeof stage !== "object") return stage;
    const s = stage as Record<string, unknown>;
    if (s.lessons !== undefined || typeof s.key !== "string") return stage;
    const lessons = learned.get(s.key);
    return lessons ? { ...s, lessons } : stage;
  });
}

/**
 * What the pod's own save keeps on a playbook that a declaration does not say:
 * a schedule's zone (`keepDeclaredZones`) and the process keys
 * (`carryProcessOver`). The baseline never had them, so they would read as a
 * person's edit and hold every later change of the schedule in silence. Said
 * on both sides instead: nothing was edited, and the update keeps them (a
 * schedule at a new hour keeps the zone it ran in). One the template now says
 * itself is left to the merge. PURE.
 */
function sayWhatTheSaveKept(
  base: unknown,
  desired: unknown,
  live: unknown
): { base: unknown; desired: unknown } {
  type Bag = Record<string, unknown>;
  const isBag = (v: unknown): v is Bag =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (!isBag(base) || !isBag(desired) || !isBag(live)) return { base, desired };
  // What starts it is never "kept by the save": activators the template does
  // not have are a person's.
  const { activators: _a, ...kept } = live;
  const zones = new Map(
    readPlaybookProcess(live)
      .activators.filter((a) => a.on === "schedule" && a.timezone)
      .map((a) => [activatorKey(a), a.timezone!])
  );
  const only = new Set(zones.values()).size === 1 ? [...zones.values()][0] : "";
  const withZones = (bag: Bag, anyHour: boolean): Bag =>
    Array.isArray(bag.activators)
      ? {
          ...bag,
          activators: bag.activators.map((a: Bag) => {
            if (a?.on !== "schedule" || a.timezone !== undefined) return a;
            const zone =
              zones.get(activatorKey(a as never)) || (anyHour ? only : "");
            return zone ? { ...a, timezone: zone } : a;
          }),
        }
      : bag;
  const said = {
    base: withZones(carryProcessOver(base, kept)!, false),
    desired: withZones(carryProcessOver(desired, kept)!, true),
  };
  const namesItself = (key: "statusProperty" | "humanOnlyStatuses") =>
    !(key in base) && key in desired;
  const namesZone = (desired.activators as Bag[] | undefined)?.some?.(
    (a) => a?.on === "schedule" && a.timezone !== undefined
  );
  const baseNamesZone = (base.activators as Bag[] | undefined)?.some?.(
    (a) => a?.on === "schedule" && a.timezone !== undefined
  );
  return namesItself("statusProperty") ||
    namesItself("humanOnlyStatuses") ||
    (namesZone && !baseNamesZone)
    ? { base, desired }
    : said;
}

/**
 * Plan how an installed playbook row converges to its template element.
 *
 *  - Row carries a `marketSource` for ANOTHER package → `foreign`, untouched.
 *  - Row carries this package's `marketSource` → 3-way merge against its
 *    baseline (the ONE merge in market-source.ts).
 *  - Row has NO `marketSource` → `yours`, untouched: a person's own playbook
 *    that has the template's name. (One a template installed before the link
 *    existed looks the same: it is left as it is too.)
 *
 * `templateElement` is parsed through the package playbook schema so `desired`
 * is normalized exactly as the install's baseline was.
 */
export function planPlaybookReconcile(args: {
  row: Record<string, unknown>;
  templateElement: unknown;
  packageSlug: string;
  packageVersion: string | null;
  /**
   * What starts it is the person's: they changed, paused or deleted the
   * automation behind it (`template-triggers.ts`). Reported as their edit.
   */
  keepTriggers?: boolean;
  /** They said yes to the template's: their edit of it is replaced. */
  takeTriggers?: boolean;
}): PlaybookReconcilePlan {
  const { row, packageSlug, packageVersion } = args;
  const metadata = (row.metadata as Record<string, unknown> | null) ?? {};
  const source = readMarketSource(metadata);
  const none: PlaybookReconcilePlan = {
    kind: "up-to-date",
    patch: {},
    metadata: null,
    applied: [],
    ownerOwned: [],
    held: [],
    toolsAdded: [],
  };
  if (!source) return { ...none, kind: "yours" };
  if (source.packageSlug !== packageSlug) return { ...none, kind: "foreign" };

  const parsed = packagePlaybookDefinitionSchema.parse(args.templateElement);
  const desiredFull = projectPlaybookDefinition(parsed) as Record<
    string,
    unknown
  >;
  const goalOf = (bag: unknown) =>
    (bag as { goal?: unknown } | null | undefined)?.goal;
  if (goalOf(parsed.metadata) !== undefined) {
    desiredFull[GOAL_TEMPLATE_KEY] = goalOf(parsed.metadata);
  }
  const liveFull: Record<string, unknown> = {
    [GOAL_TEMPLATE_KEY]: goalOf(metadata),
  };
  /** Take the goal key out of the row patch and into the metadata bag. */
  const metadataWith = (patch: Record<string, unknown>) => {
    if (!(GOAL_TEMPLATE_KEY in patch)) return metadata;
    const goal = patch[GOAL_TEMPLATE_KEY];
    delete patch[GOAL_TEMPLATE_KEY];
    return { ...metadata, goal };
  };
  for (const k of PLAYBOOK_MANAGED_FIELDS) liveFull[k] = row[k];
  // Learned lessons are the pod's, never an owner edit (see stagesWithoutLessons).
  liveFull.stages = stagesWithoutLessons(row.stages);
  // Who runs it is the pod's (see POD_OWNED_RUNNER): the merge never sees it.
  const withoutRunners = (v: Record<string, unknown>) => {
    const { [POD_OWNED_RUNNER]: _r, ...rest } = v;
    return "stages" in rest
      ? { ...rest, stages: stagesWithoutRunners(rest.stages) }
      : rest;
  };
  const desired = withoutRunners(desiredFull);
  const live = withoutRunners(liveFull);
  const managedForMerge: Array<
    PlaybookManagedField | typeof GOAL_TEMPLATE_KEY
  > = [
    ...PLAYBOOK_MANAGED_FIELDS.filter((k) => k !== POD_OWNED_RUNNER),
    GOAL_TEMPLATE_KEY,
  ];
  /** The written stages keep the pod's runners (a new step takes the template's). */
  const runnersOnto = (
    stages: unknown,
    runners: ReturnType<typeof planPodOwnedRunners>
  ) => withStageRunners(stages, (key) => runners.liveStageRunner(key));
  /** The baseline keeps the template's runners, the old value where held. */
  const baselineWithRunners = (
    next: Record<string, unknown>,
    runners: ReturnType<typeof planPodOwnedRunners>
  ): Record<string, unknown> => {
    const dStages = stageRunners(desiredFull.stages);
    const out: Record<string, unknown> = { ...next };
    if (POD_OWNED_RUNNER in desiredFull) {
      out[POD_OWNED_RUNNER] = runners.baselineRunner;
    }
    if (out.stages !== undefined) {
      out.stages = withStageRunners(out.stages, (key) =>
        runners.baselineStageRunner(key, dStages.get(key))
      );
    }
    return out;
  };

  // Managed set for an existing link = the baseline's keys ∪ the template's
  // current managed keys: a field the CURRENT projection manages but an older
  // baseline predates (e.g. `scope`/`stages` on a row the stripping doors
  // installed) enters through `threeWayMergeFields`' newly-managed branch,
  // which never stomps a diverging owner value.
  // A field the baseline never recorded that still holds its COLUMN DEFAULT
  // (`scope` null, `stages` []) was never authored: present it to the merge as
  // absent so the newly-managed branch adopts the template value instead of
  // mistaking the default for an owner edit.
  const mergeLive: Record<string, unknown> = { ...live };
  for (const k of managedForMerge) {
    if (!(k in source.baseline) && isEmptyDefault(k, live[k])) {
      mergeLive[k] = undefined;
    }
  }
  const baseline = source.baseline as Record<string, unknown>;
  const runners = planPodOwnedRunners({
    live: liveFull,
    baseline,
    desired: desiredFull,
  });
  const mergeBase = withoutRunners(baseline);
  // A BASELINE STAMPED BEFORE 0419 has no `tools`: on that row `tools` was
  // written by migration 0419 (from the old declarations, plus a short run's
  // writes), never by its owner, since the field did not exist. So it is not
  // an owner edit: present it as absent and the template's own list is
  // adopted. Same for each stage 0419 rewrote (its `grants` became `tools`):
  // the baseline's stage is read the way 0419 rewrote the live one, so the
  // stage is not mistaken for an owner edit either. Every other field merges
  // as before, so a real owner edit is kept.
  if (!("tools" in baseline)) {
    if ("tools" in desired) mergeLive.tools = undefined;
    if (Array.isArray(mergeBase.stages) && Array.isArray(mergeLive.stages)) {
      mergeBase.stages = readPre0419Stages(mergeBase.stages, mergeLive.stages);
    }
  }
  const kept = sayWhatTheSaveKept(
    mergeBase.subjectProfile,
    desired.subjectProfile,
    mergeLive.subjectProfile
  );
  if (kept.base !== undefined) mergeBase.subjectProfile = kept.base;
  if (kept.desired !== undefined) desired.subjectProfile = kept.desired;
  if (args.takeTriggers) mergeLive.subjectProfile = mergeBase.subjectProfile;
  // Read as edited, it is kept, and so is the baseline's old value.
  if (args.keepTriggers)
    mergeLive.subjectProfile = { theirs: mergeLive.subjectProfile ?? null };
  const r = threeWayMergeFields(mergeLive, mergeBase, desired);
  const patch: Record<string, unknown> = {};
  for (const k of r.applied) patch[k] = r.merged[k];
  if (patch.stages !== undefined) {
    patch.stages = graftStageLessons(
      runnersOnto(patch.stages, runners),
      row.stages
    );
  }
  const nextBaseline = baselineWithRunners(r.nextBaseline, runners);
  const baselineMoved = !deepEqual(nextBaseline, source.baseline);
  if (!r.changed && !baselineMoved) {
    return { ...none, ownerOwned: r.ownerOwned, held: runners.held };
  }
  return {
    kind: r.changed ? "updated" : "up-to-date",
    metadata: {
      ...metadataWith(patch),
      marketSource: {
        ...source,
        packageVersion: packageVersion ?? source.packageVersion,
        baseline: nextBaseline,
      },
    },
    patch,
    applied: r.applied,
    ownerOwned: r.ownerOwned,
    held: runners.held,
    toolsAdded: readToolsList(patch.tools).filter(
      (t) => !readToolsList(row.tools).includes(t)
    ),
  };
}

/**
 * A pre-0419 baseline's stages, read the way migration 0419 rewrote the live
 * ones: a baseline stage whose only difference from the live stage of the
 * same key is 0419's rewrite (its `grants` gone, a `tools` list added) reads
 * as that live stage. Any other difference stays, so a real owner edit of a
 * stage is still seen. PURE.
 */
function readPre0419Stages(
  baseline: readonly unknown[],
  live: readonly unknown[]
): unknown[] {
  const without = (s: unknown, ...keys: string[]) => {
    if (!s || typeof s !== "object") return s;
    const out: Record<string, unknown> = { ...(s as Record<string, unknown>) };
    for (const k of keys) delete out[k];
    return out;
  };
  const liveByKey = new Map<unknown, unknown>(
    live.map((s) => [
      s && typeof s === "object" ? (s as { key?: unknown }).key : undefined,
      s,
    ])
  );
  return baseline.map((b) => {
    if (!b || typeof b !== "object") return b;
    const l = liveByKey.get((b as { key?: unknown }).key);
    if (
      l !== undefined &&
      "grants" in (b as Record<string, unknown>) &&
      deepEqual(without(b, "grants", "tools"), without(l, "grants", "tools"))
    ) {
      return l;
    }
    return b;
  });
}
