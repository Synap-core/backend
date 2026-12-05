/**
 * THE SPACE CONTRACT — `readSpaceContract(workspaceId)`: what a space IS,
 * read the same way by every AI and person (space contract lot L1, plan
 * 97135f3c §2 and §5; founder spec 3c7c61cf).
 *
 * DERIVED, NEVER STORED. It follows the `process-read.ts` pattern: every field
 * is assembled from a read that already exists, the reads start together
 * (`Promise.all`; the flows of the main and helper kinds also run together),
 * and every field says where it stands:
 *
 *   derived      read, `from` names the existing reads it rests on;
 *   missing      the space does not declare it (no lifecycle on the main kind,
 *                no purpose, no side space): a fact about the space, never an
 *                error and never a silent empty list;
 *   unavailable  the read FAILED: `error` says so. One failing source never
 *                takes the others down, and never reads as "missing".
 *
 * The contract is stamped (`derivedAt`, `versions`) so a reader knows how old
 * the picture is and which definitions it rests on.
 *
 * Sources (all existing, injected so the assembly is testable on its own):
 *   space      the workspace row: stored brief (`readSpaceBrief`), the purpose
 *              ladder, the declared outputs (`readStoredIntent`), the edges
 *              (`sourceRoles` / `defaultSources`);
 *   flow       `readFlowOf` per kind: states, who owns each, human-only,
 *              gates, workers (a kind with no declared lifecycle is `null`);
 *   playbooks  the space's active playbooks (name, version, kind, `guidance`);
 *   uses       the projects that `uses` this space, with each one's purpose;
 *   surfaces   `surfacesForObject` on the space.
 *
 * Entry criteria per status are SHOW-ONLY in this lot: nothing here adds a
 * check at the transition door.
 */

import { TRPCError } from "@trpc/server";
import type { SpaceBriefIntent } from "@synap-core/types/space-brief";
import type { FlowOf } from "../lifecycle/flow-schema.js";

/** The three things a field can be. Never fold `unavailable` into `missing`. */
export type ContractField<T> =
  | { status: "derived"; from: string[]; value: T }
  | { status: "missing"; reason: string }
  | { status: "unavailable"; from: string[]; error: string };

type FlowStateOf = FlowOf["states"][number];
type FlowOfFlowT = FlowOf["flows"][number];

/**
 * The slice of `FlowOf` the contract reads: a `Pick` of the real type, so a
 * change to `FlowOf` fails the typecheck here instead of drifting.
 */
export type ContractFlow = Pick<FlowOf, "profileSlug" | "withheld"> & {
  states: Array<
    Pick<FlowStateOf, "key" | "label" | "category" | "humanOnly" | "count"> & {
      /** The watcher's count of things past this status's stuck rule (`flow.of`). */
      stuck?: FlowStateOf["stuck"];
      owners: Array<
        Pick<
          FlowStateOf["owners"][number],
          "playbookName" | "stageKey" | "gate" | "executor"
        >
      >;
    }
  >;
  flows: Array<
    Pick<
      FlowOfFlowT,
      "id" | "name" | "version" | "executor" | "startsAfter"
    > & {
      /** Stage statuses the lifecycle does not declare (`flow.of`'s own derivation). */
      undeclaredStatuses?: FlowOfFlowT["undeclaredStatuses"];
      stages: Array<
        Pick<
          FlowOfFlowT["stages"][number],
          "key" | "name" | "subjectStatus" | "gate"
        >
      >;
      workers: Array<
        Pick<FlowOfFlowT["workers"][number], "activatorKey" | "mode" | "state">
      >;
    }
  >;
};

export interface ContractSpaceRow {
  id: string;
  name: string;
  updatedAt: string | null;
  purpose: string | null;
  persona: string | null;
  rules: string[];
  skills: Array<{ slug: string; mode: string; when?: string }>;
  /** The requests the space declares it takes (`brief.intents`, capped by THE reader). */
  intents: SpaceBriefIntent[];
  primaryOutput: string | null;
  produces: string[];
  helpers: string[];
  sourceRoles: Record<string, string>;
  /** Declared source spaces the reader can see. */
  defaultSources: Array<{
    domain: string;
    workspaceId: string;
    label: string | null;
  }>;
  /** Declared source spaces the reader cannot see: counted, never named. */
  hiddenSources: number;
}

export interface ContractPlaybookRow {
  id: string;
  name: string;
  version: number;
  /** The kind the playbook works; null = it names none. */
  subjectProfile: string | null;
  /** Declared `guidance` refs (`skill:…`, `kind:…`), as stored. */
  guidanceRefs: string[];
}

export interface ContractUse {
  projectId: string;
  projectName: string;
  purpose: string | null;
}

export interface ContractSurfaceRow {
  id: string;
  body: string;
  relation: string;
  title: string;
  viewType?: string;
  openUrl: string;
}

export interface ContractSources {
  now: () => Date;
  space: () => Promise<ContractSpaceRow | null>;
  /** `null` = the kind declares no lifecycle (a fact); a throw = a failed read. */
  flow: (profileSlug: string) => Promise<ContractFlow | null>;
  /** `truncated`: the store had more rows than it answered. */
  playbooks: () => Promise<{ rows: ContractPlaybookRow[]; truncated: boolean }>;
  uses: () => Promise<{ rows: ContractUse[]; truncated: boolean }>;
  surfaces: () => Promise<{
    rows: ContractSurfaceRow[];
    unavailable: Array<{ source: string; error: string }>;
  }>;
}

export const CONTRACT_LIST_CAP = 20;
/** Kinds whose flow is read: the main one, its helpers, then the other outputs. */
export const CONTRACT_KIND_CAP = 8;

/**
 * What a read of the contract derives. `full` = everything (a full orient, the
 * health checks). `start` = only what the start block and the generated skill
 * render: the MAIN kind's flow (not every output kind's), and no surfaces and
 * no automations. ONE derivation: the same sources and rules, fewer reads.
 * A `start` contract answers the fields it does not read as `unavailable`
 * ("not read in this scope"), never as a fact, and is never served to a caller
 * that asked for `full` (`space-start-read.ts` keys its cache by scope).
 */
export type ContractScope = "full" | "start";

/** How many of a list the contract carries, and how many exist. */
export interface ContractTotal {
  total: number;
  shown: number;
  /** The source stopped reading: `total` is a floor. */
  atLeast?: true;
}

export interface ContractKindPath {
  profileSlug: string;
  role: "main" | "helper" | "output";
  lifecycle: ContractField<{
    states: Array<{
      key: string;
      label: string;
      category: string;
      /** Only a person moves a thing into this status. */
      humanOnly: boolean;
      count: number;
      /** Things past the status's stuck rule (the watcher's own fact); null = no rule. */
      stuck: number | null;
      /** Who owns the status: the stages that enter or reach it. */
      owners: Array<{
        playbook: string;
        stage: string;
        gate: string | null;
        executor: string;
      }>;
    }>;
    flows: Array<{
      id: string;
      name: string;
      version: number;
      executor: string;
      stages: Array<{
        key: string;
        name: string;
        status: string | null;
        gate: string | null;
      }>;
      startsAfter: number;
      /** Stage statuses the kind's lifecycle does not declare (`flow.of`). */
      undeclaredStatuses: string[];
    }>;
    /** What a reader must not take as the whole picture. */
    withheld: string[];
  }>;
}

export interface SpaceContract {
  workspaceId: string;
  name: string;
  /** Freshness: when this was derived and which definitions it rests on. */
  derivedAt: string;
  versions: {
    spaceUpdatedAt: string | null;
    /** Capped at `CONTRACT_LIST_CAP` (see `totals.playbookVersions`). */
    playbooks: Record<string, number>;
  };
  /**
   * Every list below is capped; this says how many exist. A list that is not
   * here is not capped. `atLeast` = the source itself stopped reading.
   */
  totals: {
    kinds: ContractTotal;
    otherPlaybooks: ContractTotal;
    readers: ContractTotal;
    usedBy: ContractTotal;
    automations: ContractTotal;
    governance: ContractTotal;
    playbookVersions: ContractTotal;
  };
  purpose: ContractField<{ purpose: string | null; persona: string | null }>;
  /** The kinds the space makes, each with its lifecycle (main first). */
  objects: ContractField<ContractKindPath[]>;
  /** Playbooks that work no declared kind, or a kind the space does not make. */
  otherPlaybooks: ContractField<
    Array<{ id: string; name: string; subjectProfile: string | null }>
  >;
  /** Rules the space declares, and the playbooks that read each (`guidance`). */
  rules: ContractField<{
    declared: string[];
    readers: Array<{ ref: string; playbooks: string[] }>;
  }>;
  skills: ContractField<Array<{ slug: string; mode: string; when?: string }>>;
  /**
   * The requests the space declares it takes, in its owner's words: the ONE
   * stored part of the contract (`brief.intents`). `missing` = the space
   * declares none, so `find` can route to it only on its name, kinds and
   * purpose. At most `SPACE_INTENT_COUNT_CAP` rows: the brief's own cap.
   */
  intents: ContractField<SpaceBriefIntent[]>;
  sideSpaces: ContractField<{
    sources: Array<{
      domain: string;
      role: string | null;
      workspaceId: string;
      why: string | null;
    }>;
    /** Declared source spaces the reader cannot see (not named). */
    hiddenSources: number;
    usedBy: Array<{
      projectId: string;
      projectName: string;
      why: string | null;
    }>;
  }>;
  surfaces: ContractField<{
    total: number;
    rows: ContractSurfaceRow[];
    /** Stores that could not be read: the rows are then not all of them. */
    unavailable: Array<{ source: string; error: string }>;
  }>;
  /**
   * Show-only: the statuses of the main kind that something governs (a
   * person alone moves into it, or a gate stands on it). A status of
   * `objects` that is not listed here has neither. The states and owners
   * themselves are in `objects`, not repeated.
   */
  governance: ContractField<
    Array<{
      /**
       * The kind the status belongs to: ONLY when the space declares no
       * `primary` and several kinds, whose statuses are then read per kind
       * (`produces` order, helpers excluded). Absent with a `primary`: the
       * primary's statuses, as ever.
       */
      kind?: string;
      status: string;
      humanOnly: boolean;
      gates: string[];
      executors: string[];
    }>
  >;
  automations: ContractField<
    Array<{ playbook: string; activator: string; mode: string; state: string }>
  >;
}

const errorText = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

type Settled<T> = { ok: true; value: T } | { ok: false; error: string };

function settle<T>(read: () => Promise<T>): Promise<Settled<T>> {
  // A synchronous throw is a failed read too.
  return Promise.resolve()
    .then(read)
    .then(
      (value) => ({ ok: true as const, value }),
      (e: unknown) => ({ ok: false as const, error: errorText(e) })
    );
}

const unavailable = (from: string[], error: string): ContractField<never> => ({
  status: "unavailable",
  from,
  error,
});
const derived = <T>(from: string[], value: T): ContractField<T> => ({
  status: "derived",
  from,
  value,
});
const missing = (reason: string): ContractField<never> => ({
  status: "missing",
  reason,
});

/** The first `CONTRACT_LIST_CAP` of a list, and how many there are. */
function capped<T>(
  items: T[],
  atLeast = false,
  cap = CONTRACT_LIST_CAP
): { items: T[]; total: ContractTotal } {
  const shown = items.slice(0, cap);
  return {
    items: shown,
    total: {
      total: items.length,
      shown: shown.length,
      ...(atLeast ? { atLeast: true as const } : {}),
    },
  };
}

/**
 * What a key's grant keeps out of a flow read, as one sentence, or null.
 * `readFlowOf` answers a withheld source as an EMPTY list plus a name in
 * `withheld`: empty here is "not shown to you", never "none".
 */
function withheldReason(
  flow: Pick<ContractFlow, "withheld">,
  needs: ReadonlyArray<"flows" | "workers">
): string | null {
  const hit = needs.filter((n) => flow.withheld.includes(n));
  return hit.length > 0
    ? `${hit.join(" and ")} withheld by this key's grant: not read, not "none"`
    : null;
}

function pathOf(
  profileSlug: string,
  role: ContractKindPath["role"],
  read: Settled<ContractFlow | null>
): ContractKindPath {
  const from = ["flow.of"];
  if (!read.ok) {
    return { profileSlug, role, lifecycle: unavailable(from, read.error) };
  }
  const flow = read.value;
  if (!flow) {
    return {
      profileSlug,
      role,
      lifecycle: missing(
        `"${profileSlug}" declares no lifecycle, so it has no path.`
      ),
    };
  }
  // Without `flows` the owners of every status are unknown, not absent.
  const withheld = withheldReason(flow, ["flows"]);
  if (withheld) {
    return { profileSlug, role, lifecycle: unavailable(from, withheld) };
  }
  return {
    profileSlug,
    role,
    lifecycle: derived(from, {
      states: flow.states.map((s) => ({
        key: s.key,
        label: s.label,
        category: s.category,
        humanOnly: s.humanOnly,
        count: s.count,
        stuck: s.stuck ?? null,
        owners: s.owners.map((o) => ({
          playbook: o.playbookName,
          stage: o.stageKey,
          gate: o.gate,
          executor: o.executor,
        })),
      })),
      flows: flow.flows.map((f) => ({
        id: f.id,
        name: f.name,
        version: f.version,
        executor: f.executor,
        stages: f.stages.map((s) => ({
          key: s.key,
          name: s.name,
          status: s.subjectStatus,
          gate: s.gate,
        })),
        startsAfter: f.startsAfter.length,
        undeclaredStatuses: f.undeclaredStatuses ?? [],
      })),
      withheld: flow.withheld,
    }),
  };
}

export class SpaceContractNotFound extends Error {
  constructor(workspaceId: string) {
    super(`No space ${workspaceId} that you can see.`);
    this.name = "SpaceContractNotFound";
  }
}

const NONE: ContractTotal = { total: 0, shown: 0 };

/**
 * Assemble the contract. Throws only when the space itself is not there for
 * the reader; every other failure is a named `unavailable` field.
 */
export async function assembleSpaceContract(
  workspaceId: string,
  src: ContractSources,
  opts: { scope?: ContractScope } = {}
): Promise<SpaceContract> {
  const light = opts.scope === "start";
  const NOT_READ = "not read in the start scope: read the full contract";
  // Everything that needs nothing from the others starts NOW, together.
  const spaceRead = settle(src.space);
  const playbooksRead = settle(src.playbooks);
  const usesRead = settle(src.uses);
  const surfacesRead = light ? Promise.resolve(null) : settle(src.surfaces);

  // The kinds' flows wait only on the space's declared outputs, then run
  // together (one read per kind, never one after another). The main kind,
  // then its helpers, then the other outputs, up to `CONTRACT_KIND_CAP`.
  const flowsRead = spaceRead.then(async (space) => {
    if (!space.ok || !space.value) return null;
    const { primaryOutput, helpers } = space.value;
    // `intent.produces` is stored as written: a kind listed twice is ONE kind.
    const produces = [...new Set(space.value.produces)];
    const all: Array<[string, ContractKindPath["role"]]> = [];
    const outputs = produces.filter(
      (k) => k !== primaryOutput && !helpers.includes(k)
    );
    const helperKinds = produces.filter(
      (k) => k !== primaryOutput && helpers.includes(k)
    );
    if (primaryOutput) {
      all.push([primaryOutput, "main"]);
      for (const k of helperKinds) all.push([k, "helper"]);
      for (const k of outputs) all.push([k, "output"]);
    } else {
      // No primary: the kinds the space handles come first, in `produces`
      // order (they carry the path and the governance), the helpers after.
      for (const k of outputs) all.push([k, "output"]);
      for (const k of helperKinds) all.push([k, "helper"]);
    }
    // The start scope reads the main kind's flow only (the block renders no
    // other); with no primary it reads the kinds the space handles (helpers
    // excluded), to find the first that carries a lifecycle.
    const kinds = primaryOutput
      ? all.slice(0, light ? 1 : CONTRACT_KIND_CAP)
      : all
          .filter(([, role]) => !light || role !== "helper")
          .slice(0, CONTRACT_KIND_CAP);
    if (light && primaryOutput && kinds[0]?.[1] !== "main")
      return { totalKinds: all.length, kinds: [] };
    const reads = await Promise.all(
      kinds.map(([slug]) => settle(() => src.flow(slug)))
    );
    return {
      totalKinds: all.length,
      kinds: kinds.map(([slug, role], i) => [slug, role, reads[i]!] as const),
    };
  });

  const [space, playbooks, uses, surfaces, flowsAll] = await Promise.all([
    spaceRead,
    playbooksRead,
    usesRead,
    surfacesRead,
    flowsRead,
  ]);

  if (space.ok && !space.value) throw new SpaceContractNotFound(workspaceId);
  const row = space.ok ? space.value! : null;
  const flows = flowsAll?.kinds ?? null;
  const spaceFail = (from: string[]): ContractField<never> =>
    unavailable(from, space.ok ? "" : space.error);

  // ── purpose ──
  const purpose: SpaceContract["purpose"] = !row
    ? spaceFail(["space brief"])
    : row.purpose || row.persona
      ? derived(["space brief", "purpose ladder"], {
          purpose: row.purpose,
          persona: row.persona,
        })
      : missing("The space declares no purpose and no persona.");

  // ── objects (main, helpers, outputs) ──
  let objects: SpaceContract["objects"];
  if (!row) objects = spaceFail(["space intent", "flow.of"]);
  else if (light && flowsAll && flowsAll.totalKinds > 0 && !flows?.length)
    // The start scope read no flow because the space has no MAIN kind: the
    // kinds exist, so this is "no main", never "declares no output kind".
    objects = derived(["space intent", "flow.of"], []);
  else if (!flows || flows.length === 0)
    objects = missing(
      "The space declares no output kind. A space that moves work lists the kinds it handles in `intent.produces` (a list; `intent.primary` is optional); a library declares none on purpose."
    );
  else
    objects = derived(
      ["space intent", "flow.of"],
      flows.map(([slug, role, read]) => pathOf(slug, role, read))
    );

  // ── governance: the main kind's statuses that something governs ──
  const main = flows?.find(([, role]) => role === "main") ?? null;
  let governanceTotal = NONE;
  let governance: SpaceContract["governance"];
  if (!row) governance = spaceFail(["flow.of"]);
  else if (!main) {
    // No primary: the statuses are read PER KIND, for every kind the space
    // handles (`produces` order, helpers excluded).
    const handled = (flows ?? []).filter(([, role]) => role !== "helper");
    if (handled.length === 0)
      governance = missing(
        "No primary kind is declared (`intent.primary`): statuses are read per kind, not as one governed path."
      );
    else {
      const failed = handled.find(([, , r]) => !r.ok);
      const withheld = handled
        .map(([, , r]) =>
          r.ok && r.value ? withheldReason(r.value, ["flows"]) : null
        )
        .find((w): w is string => w !== null);
      if (failed && !failed[2].ok)
        governance = unavailable(["flow.of"], failed[2].error);
      else if (withheld) governance = unavailable(["flow.of"], withheld);
      else {
        const governed: Array<{
          kind: string;
          status: string;
          humanOnly: boolean;
          gates: string[];
          executors: string[];
        }> = [];
        const noLifecycle: string[] = [];
        for (const [kind, , read] of handled) {
          if (!read.ok || !read.value) {
            noLifecycle.push(kind);
            continue;
          }
          for (const s of read.value.states) {
            const gates: string[] = [];
            const executors: string[] = [];
            for (const o of s.owners) {
              if (o.gate !== null && !gates.includes(o.gate))
                gates.push(o.gate);
              if (!executors.includes(o.executor)) executors.push(o.executor);
            }
            if (s.humanOnly || gates.length > 0)
              governed.push({
                kind,
                status: s.key,
                humanOnly: s.humanOnly,
                gates,
                executors,
              });
          }
        }
        const c = capped(governed);
        governanceTotal = c.total;
        const none =
          noLifecycle.length > 0
            ? ` (no lifecycle: ${noLifecycle.join(", ")})`
            : "";
        governance =
          governed.length > 0
            ? derived(["flow.of"], c.items)
            : missing(
                `No status of the kinds this space handles (${handled.map(([k]) => k).join(", ")}) is human-only or behind a gate${none}.`
              );
      }
    }
  } else if (!main[2].ok) governance = unavailable(["flow.of"], main[2].error);
  else if (!main[2].value)
    governance = missing(
      `"${main[0]}" declares no lifecycle: no status to govern.`
    );
  else {
    const why = withheldReason(main[2].value, ["flows"]);
    if (why) governance = unavailable(["flow.of"], why);
    else {
      // A typed loop: `gate` is a narrow union, the contract's rows say string.
      const governed: Array<{
        status: string;
        humanOnly: boolean;
        gates: string[];
        executors: string[];
      }> = [];
      for (const s of main[2].value.states) {
        const gates: string[] = [];
        const executors: string[] = [];
        for (const o of s.owners) {
          if (o.gate !== null && !gates.includes(o.gate)) gates.push(o.gate);
          if (!executors.includes(o.executor)) executors.push(o.executor);
        }
        if (s.humanOnly || gates.length > 0)
          governed.push({
            status: s.key,
            humanOnly: s.humanOnly,
            gates,
            executors,
          });
      }
      const c = capped(governed);
      governanceTotal = c.total;
      governance =
        governed.length > 0
          ? derived(["flow.of"], c.items)
          : missing(
              `No status of "${main[0]}" is human-only or behind a gate.`
            );
    }
  }

  // ── automations: the workers of every read kind's flows ──
  let automationsTotal = NONE;
  let automations: SpaceContract["automations"];
  if (!row) automations = spaceFail(["flow.of"]);
  else if (light) automations = unavailable(["flow.of"], NOT_READ);
  else if (!flows || flows.length === 0)
    automations = missing(
      "The space declares no output kind (a space that moves work lists them in `intent.produces`; a library declares none)."
    );
  else {
    const failed = flows.find(([, , r]) => !r.ok);
    const withheld = flows
      .map(([, , r]) =>
        r.ok && r.value ? withheldReason(r.value, ["flows", "workers"]) : null
      )
      .find((w): w is string => w !== null);
    if (failed && !failed[2].ok) {
      automations = unavailable(["flow.of"], failed[2].error);
    } else if (withheld) {
      automations = unavailable(["flow.of"], withheld);
    } else {
      const rows = flows.flatMap(([, , r]) =>
        r.ok && r.value
          ? r.value.flows.flatMap((f) =>
              f.workers.map((w) => ({
                playbook: f.name,
                activator: w.activatorKey,
                mode: w.mode,
                state: w.state,
              }))
            )
          : []
      );
      const c = capped(rows);
      automationsTotal = c.total;
      automations =
        rows.length > 0
          ? derived(["flow.of"], c.items)
          : missing("No enabled worker on any flow of this space.");
    }
  }

  // ── playbooks outside any kind's flow ──
  const outputKinds = new Set(row ? [...row.produces] : []);
  let otherTotal = NONE;
  const otherPlaybooks: SpaceContract["otherPlaybooks"] = !playbooks.ok
    ? unavailable(["playbooks"], playbooks.error)
    : (() => {
        const all = playbooks.value.rows
          .filter(
            (p) => !p.subjectProfile || !outputKinds.has(p.subjectProfile)
          )
          .map((p) => ({
            id: p.id,
            name: p.name,
            subjectProfile: p.subjectProfile,
          }));
        const c = capped(all, playbooks.value.truncated);
        otherTotal = c.total;
        return all.length > 0
          ? derived(["playbooks"], c.items)
          : missing("Every active playbook works a kind the space makes.");
      })();

  // ── rules and their readers ──
  let readersTotal = NONE;
  const rules: SpaceContract["rules"] = !row
    ? spaceFail(["space brief"])
    : !playbooks.ok
      ? unavailable(["space brief", "playbooks"], playbooks.error)
      : (() => {
          const byRef = new Map<string, string[]>();
          for (const p of playbooks.value.rows)
            for (const ref of p.guidanceRefs)
              byRef.set(ref, [...(byRef.get(ref) ?? []), p.name]);
          const all = [...byRef.entries()]
            .map(([ref, names]) => ({ ref, playbooks: names.sort() }))
            .sort((a, b) => a.ref.localeCompare(b.ref));
          const c = capped(all, playbooks.value.truncated);
          readersTotal = c.total;
          return row.rules.length === 0 && all.length === 0
            ? missing("No rule declared and no playbook reads one.")
            : derived(["space brief", "playbook guidance"], {
                declared: row.rules,
                readers: c.items,
              });
        })();

  const skills: SpaceContract["skills"] = !row
    ? spaceFail(["space brief"])
    : row.skills.length > 0
      ? derived(["space brief"], row.skills)
      : missing("The space declares no skill.");

  const intents: SpaceContract["intents"] = !row
    ? spaceFail(["space brief"])
    : row.intents.length > 0
      ? derived(["space brief"], row.intents)
      : missing(
          "The space declares no request it takes: a request reaches it only through its name, kinds and purpose."
        );

  // ── side spaces: declared edges + the projects that use this space ──
  let usedByTotal = NONE;
  const sideSpaces: SpaceContract["sideSpaces"] = !row
    ? spaceFail(["space edges"])
    : !uses.ok
      ? unavailable(["project uses"], uses.error)
      : (() => {
          const sources = row.defaultSources.map((s) => ({
            domain: s.domain,
            role: row.sourceRoles[s.domain] ?? null,
            workspaceId: s.workspaceId,
            why: s.label,
          }));
          const c = capped(
            uses.value.rows.map((u) => ({
              projectId: u.projectId,
              projectName: u.projectName,
              why: u.purpose,
            })),
            uses.value.truncated
          );
          usedByTotal = c.total;
          return sources.length === 0 &&
            c.items.length === 0 &&
            row.hiddenSources === 0
            ? missing("No side space declared and no project uses this space.")
            : derived(["space edges", "project uses"], {
                sources,
                hiddenSources: row.hiddenSources,
                usedBy: c.items,
              });
        })();

  const surfacesField: SpaceContract["surfaces"] = !surfaces
    ? unavailable(["surfacesForObject"], NOT_READ)
    : !surfaces.ok
      ? unavailable(["surfacesForObject"], surfaces.error)
      : surfaces.value.rows.length === 0 &&
          surfaces.value.unavailable.length === 0
        ? missing("The space carries no surface.")
        : derived(["surfacesForObject"], {
            total: surfaces.value.rows.length,
            rows: surfaces.value.rows.slice(0, CONTRACT_LIST_CAP),
            unavailable: surfaces.value.unavailable,
          });

  const versions = playbooks.ok
    ? capped(playbooks.value.rows.map((p) => [p.id, p.version] as const))
    : null;

  return {
    workspaceId,
    name: row?.name ?? "",
    derivedAt: src.now().toISOString(),
    versions: {
      spaceUpdatedAt: row?.updatedAt ?? null,
      playbooks: versions ? Object.fromEntries(versions.items) : {},
    },
    totals: {
      kinds: {
        total: flowsAll?.totalKinds ?? 0,
        shown: flows?.length ?? 0,
      },
      otherPlaybooks: otherTotal,
      readers: readersTotal,
      usedBy: usedByTotal,
      automations: automationsTotal,
      governance: governanceTotal,
      playbookVersions: versions?.total ?? NONE,
    },
    purpose,
    objects,
    otherPlaybooks,
    rules,
    skills,
    intents,
    sideSpaces,
    surfaces: surfacesField,
    governance,
    automations,
  };
}

/** The board lens answers a kind with no lifecycle with this precondition. */
export function isNoLifecycleError(e: unknown): boolean {
  return (
    e instanceof TRPCError &&
    e.code === "PRECONDITION_FAILED" &&
    e.message.includes("has no declared lifecycle")
  );
}
