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

/** The three things a field can be. Never fold `unavailable` into `missing`. */
export type ContractField<T> =
  | { status: "derived"; from: string[]; value: T }
  | { status: "missing"; reason: string }
  | { status: "unavailable"; from: string[]; error: string };

/** The slice of `FlowOf` the contract reads (a structural subset). */
export interface ContractFlow {
  profileSlug: string;
  states: Array<{
    key: string;
    label: string;
    category: string;
    humanOnly: boolean;
    count: number;
    owners: Array<{
      playbookName: string;
      stageKey: string;
      gate: string | null;
      executor: string;
    }>;
  }>;
  flows: Array<{
    id: string;
    name: string;
    version: number | string | null;
    executor: string;
    stages: Array<{
      key: string;
      name: string;
      subjectStatus: string | null;
      gate: string | null;
    }>;
    startsAfter: unknown[];
    workers: Array<{ activatorKey: string; mode: string; state: string }>;
  }>;
  withheld: string[];
}

export interface ContractSpaceRow {
  id: string;
  name: string;
  updatedAt: string | null;
  purpose: string | null;
  persona: string | null;
  rules: string[];
  skills: Array<{ slug: string; mode: string; when?: string }>;
  primaryOutput: string | null;
  produces: string[];
  helpers: string[];
  sourceRoles: Record<string, string>;
  defaultSources: Array<{
    domain: string;
    workspaceId: string;
    label: string | null;
  }>;
}

export interface ContractPlaybookRow {
  id: string;
  name: string;
  version: number | string | null;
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
  playbooks: () => Promise<ContractPlaybookRow[]>;
  uses: () => Promise<ContractUse[]>;
  surfaces: () => Promise<{
    rows: ContractSurfaceRow[];
    unavailable: Array<{ source: string; error: string }>;
  }>;
}

export const CONTRACT_LIST_CAP = 20;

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
      version: number | string | null;
      executor: string;
      stages: Array<{
        key: string;
        name: string;
        status: string | null;
        gate: string | null;
      }>;
      startsAfter: number;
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
    playbooks: Record<string, string | number | null>;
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
  sideSpaces: ContractField<{
    sources: Array<{
      domain: string;
      role: string | null;
      workspaceId: string;
      why: string | null;
    }>;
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
  /** Show-only: who moves the main kind, per status, and behind which gate. */
  governance: ContractField<
    Array<{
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

/**
 * Assemble the contract. Throws only when the space itself is not there for
 * the reader; every other failure is a named `unavailable` field.
 */
export async function assembleSpaceContract(
  workspaceId: string,
  src: ContractSources
): Promise<SpaceContract> {
  // Everything that needs nothing from the others starts NOW, together.
  const spaceRead = settle(src.space);
  const playbooksRead = settle(src.playbooks);
  const usesRead = settle(src.uses);
  const surfacesRead = settle(src.surfaces);

  // The kinds' flows wait only on the space's declared outputs, then run
  // together (one read per kind, never one after another).
  const flowsRead = spaceRead.then(async (space) => {
    if (!space.ok || !space.value) return null;
    const { primaryOutput, produces, helpers } = space.value;
    const kinds: Array<[string, ContractKindPath["role"]]> = [];
    if (primaryOutput) kinds.push([primaryOutput, "main"]);
    for (const k of produces) {
      if (k === primaryOutput) continue;
      kinds.push([k, helpers.includes(k) ? "helper" : "output"]);
    }
    const reads = await Promise.all(
      kinds.map(([slug]) => settle(() => src.flow(slug)))
    );
    return kinds.map(([slug, role], i) => [slug, role, reads[i]!] as const);
  });

  const [space, playbooks, uses, surfaces, flows] = await Promise.all([
    spaceRead,
    playbooksRead,
    usesRead,
    surfacesRead,
    flowsRead,
  ]);

  if (space.ok && !space.value) throw new SpaceContractNotFound(workspaceId);
  const row = space.ok ? space.value! : null;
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
  else if (!flows || flows.length === 0)
    objects = missing(
      "The space declares no output kind (no main object, no supporting object)."
    );
  else
    objects = derived(
      ["space intent", "flow.of"],
      flows.map(([slug, role, read]) => pathOf(slug, role, read))
    );

  // ── the main kind's flow, for governance and automations ──
  const main = flows?.find(([, role]) => role === "main") ?? null;

  const governance: SpaceContract["governance"] = !row
    ? spaceFail(["flow.of"])
    : !main
      ? missing("The space declares no main object.")
      : !main[2].ok
        ? unavailable(["flow.of"], main[2].error)
        : !main[2].value
          ? missing(`"${main[0]}" declares no lifecycle: no status to govern.`)
          : derived(
              ["flow.of"],
              main[2].value.states.map((s) => ({
                status: s.key,
                humanOnly: s.humanOnly,
                gates: [
                  ...new Set(
                    s.owners
                      .map((o) => o.gate)
                      .filter((g): g is string => g !== null)
                  ),
                ],
                executors: [...new Set(s.owners.map((o) => o.executor))],
              }))
            );

  // Workers of every kind's flows: one list, each row named by its playbook.
  let automations: SpaceContract["automations"];
  if (!row) automations = spaceFail(["flow.of"]);
  else if (!flows) automations = missing("The space declares no output kind.");
  else {
    const failed = flows.find(([, , r]) => !r.ok);
    if (failed && !failed[2].ok) {
      automations = unavailable(["flow.of"], failed[2].error);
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
      automations =
        rows.length > 0
          ? derived(["flow.of"], rows)
          : missing("No enabled worker on any flow of this space.");
    }
  }

  // ── playbooks outside any kind's flow ──
  const outputKinds = new Set(row ? [...row.produces] : []);
  const otherPlaybooks: SpaceContract["otherPlaybooks"] = !playbooks.ok
    ? unavailable(["playbooks"], playbooks.error)
    : (() => {
        const rows = playbooks.value
          .filter(
            (p) => !p.subjectProfile || !outputKinds.has(p.subjectProfile)
          )
          .map((p) => ({
            id: p.id,
            name: p.name,
            subjectProfile: p.subjectProfile,
          }));
        return rows.length > 0
          ? derived(["playbooks"], rows)
          : missing("Every active playbook works a kind the space makes.");
      })();

  // ── rules and their readers ──
  const rules: SpaceContract["rules"] =
    !row || !playbooks.ok
      ? !row
        ? spaceFail(["space brief"])
        : unavailable(["space brief", "playbooks"], playbooks.error)
      : (() => {
          const byRef = new Map<string, string[]>();
          for (const p of playbooks.value)
            for (const ref of p.guidanceRefs)
              byRef.set(ref, [...(byRef.get(ref) ?? []), p.name]);
          const readers = [...byRef.entries()]
            .map(([ref, names]) => ({ ref, playbooks: names.sort() }))
            .sort((a, b) => a.ref.localeCompare(b.ref));
          return row.rules.length === 0 && readers.length === 0
            ? missing("No rule declared and no playbook reads one.")
            : derived(["space brief", "playbook guidance"], {
                declared: row.rules,
                readers,
              });
        })();

  const skills: SpaceContract["skills"] = !row
    ? spaceFail(["space brief"])
    : row.skills.length > 0
      ? derived(["space brief"], row.skills)
      : missing("The space declares no skill.");

  // ── side spaces: declared edges + the projects that use this space ──
  const sideSpaces: SpaceContract["sideSpaces"] =
    !row || !uses.ok
      ? !row
        ? spaceFail(["space edges"])
        : unavailable(["project uses"], uses.error)
      : (() => {
          const sources = row.defaultSources.map((s) => ({
            domain: s.domain,
            role: row.sourceRoles[s.domain] ?? null,
            workspaceId: s.workspaceId,
            why: s.label,
          }));
          const usedBy = uses.value.map((u) => ({
            projectId: u.projectId,
            projectName: u.projectName,
            why: u.purpose,
          }));
          return sources.length === 0 && usedBy.length === 0
            ? missing("No side space declared and no project uses this space.")
            : derived(["space edges", "project uses"], { sources, usedBy });
        })();

  const surfacesField: SpaceContract["surfaces"] = !surfaces.ok
    ? unavailable(["surfacesForObject"], surfaces.error)
    : surfaces.value.rows.length === 0 &&
        surfaces.value.unavailable.length === 0
      ? missing("The space carries no surface.")
      : derived(["surfacesForObject"], {
          total: surfaces.value.rows.length,
          rows: surfaces.value.rows.slice(0, CONTRACT_LIST_CAP),
          unavailable: surfaces.value.unavailable,
        });

  return {
    workspaceId,
    name: row?.name ?? "",
    derivedAt: src.now().toISOString(),
    versions: {
      spaceUpdatedAt: row?.updatedAt ?? null,
      playbooks: playbooks.ok
        ? Object.fromEntries(playbooks.value.map((p) => [p.id, p.version]))
        : {},
    },
    purpose,
    objects,
    otherPlaybooks,
    rules,
    skills,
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
