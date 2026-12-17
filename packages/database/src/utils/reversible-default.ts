/**
 * The POD DEFAULT "agents act directly on easily-reversible writes" —
 * founder decision 2026-09-28.
 *
 * NOT a second store and NOT a second engine: the setting IS one row in
 * `governance_rules` — principal `any`, scope `pod`, target `action`, pattern
 * `@reversible` (`REVERSIBLE_CLASS_PATTERN`), verdict `auto`. Rung 2.8 of
 * `decideAgentPolicy` consumes it like any rule, so:
 *   - every floor (admin, human gate, schema, structure, forcePropose,
 *     destructive, untrusted origin, daily ceiling) still returns first;
 *   - any MORE specific rule (an agent's own, a workspace's, an exact action)
 *     outranks it — the class ranks like a glob;
 *   - an anonymous write never matches it (`resolveGovernanceRule`).
 *
 * ON  = an active row exists. OFF = every such row revoked. Migration 0282
 * seeds it once per pod; switching it off leaves a revoked row, which is what
 * stops the seed from ever switching it back on.
 */

import { and, desc, eq, isNull } from "drizzle-orm";
import {
  AGENT_BUILDS_STRUCTURE_CLASS_PATTERN,
  AGENT_DEFINES_KINDS_CLASS_PATTERN,
  INTERNAL_CLASS_PATTERN,
  OWN_ORGANISE_CLASS_PATTERN,
  REVERSIBLE_CLASS_PATTERN,
  floorClassOf,
  internalYieldsFloorOf,
  nonWidenableFloorFor,
  type AgentPolicyInput,
  type FloorClassPattern,
} from "@synap/governance-policy";
import { governanceRules } from "../schema/governance-rules.js";
import {
  MACHINE_CREATED_BY_PREFIX,
  authoredCreatedBy,
} from "./governance-rule-provenance.js";

type DbHandle = typeof import("../client-pg.js").db;

/** `created_by` of the seeded row (machine namespace — see governance-rule-provenance). */
export const REVERSIBLE_DEFAULT_CREATED_BY = "system:reversible-default";

/**
 * The pod-wide CLASS defaults — each ONE `governance_rules` row of this shape,
 * switched from Settings › Approvals. `@reversible` (2026-09-28) and
 * `@own-organise` (FB1020 B3, 2026-10-21: an agent's organisational moves on
 * its own fresh work act directly). Same store, same rung, same switch logic.
 * The two floor families (`FloorClassPattern`, seeded `propose` by 0451) use
 * the same row and switch; on, their floor yields (`readFloorsYield`).
 */
export type PodClassPattern =
  | typeof REVERSIBLE_CLASS_PATTERN
  | typeof OWN_ORGANISE_CLASS_PATTERN
  | typeof INTERNAL_CLASS_PATTERN
  | FloorClassPattern;

const podClassRow = (pattern: PodClassPattern) =>
  and(
    eq(governanceRules.principalKind, "any"),
    eq(governanceRules.scopeKind, "pod"),
    eq(governanceRules.targetKind, "action"),
    eq(governanceRules.targetPattern, pattern),
    isNull(governanceRules.revokedAt)
  );

export interface ReversibleDefaultState {
  enabled: boolean;
  /** The active row, so a surface can open it; null when off. */
  ruleId: string | null;
}

export async function readPodClassDefault(
  db: DbHandle,
  pattern: PodClassPattern
): Promise<ReversibleDefaultState> {
  const [row] = await db
    .select({ id: governanceRules.id, verdict: governanceRules.verdict })
    .from(governanceRules)
    .where(podClassRow(pattern))
    .orderBy(desc(governanceRules.createdAt))
    .limit(1);
  // A `propose` row on the class is not "on" — it would only tighten.
  const on = row !== undefined && row.verdict === "auto";
  return { enabled: on, ruleId: on ? row.id : null };
}

export function readReversibleDefault(
  db: DbHandle
): Promise<ReversibleDefaultState> {
  return readPodClassDefault(db, REVERSIBLE_CLASS_PATTERN);
}

/** FB1020 B3 — is "organising its own fresh work acts directly" on? */
export function readOwnOrganiseDefault(
  db: DbHandle
): Promise<ReversibleDefaultState> {
  return readPodClassDefault(db, OWN_ORGANISE_CLASS_PATTERN);
}

/**
 * Switch the pod default. Idempotent. The caller authorizes (pod admin —
 * a pod-scope rule, same gate as `governanceRules.create`).
 */
export async function setPodClassDefault(
  db: DbHandle,
  input: { pattern: PodClassPattern; enabled: boolean; userId: string }
): Promise<ReversibleDefaultState> {
  await db.transaction(async (tx) => {
    await tx
      .update(governanceRules)
      .set({ revokedAt: new Date() })
      .where(podClassRow(input.pattern));
    if (input.enabled) {
      await tx.insert(governanceRules).values({
        principalKind: "any",
        scopeKind: "pod",
        targetKind: "action",
        targetPattern: input.pattern,
        verdict: "auto",
        // A person's id is namespaced `user:`; a machine seeder
        // (`ensurePodGovernanceDefault`) passes its own `system:` author.
        createdBy: input.userId.startsWith(MACHINE_CREATED_BY_PREFIX)
          ? input.userId
          : authoredCreatedBy(input.userId),
      });
    }
  });
  return readPodClassDefault(db, input.pattern);
}

export function setReversibleDefault(
  db: DbHandle,
  input: { enabled: boolean; userId: string }
): Promise<ReversibleDefaultState> {
  return setPodClassDefault(db, {
    ...input,
    pattern: REVERSIBLE_CLASS_PATTERN,
  });
}

/** FB1020 B3 — switch "organising its own fresh work acts directly". */
export function setOwnOrganiseDefault(
  db: DbHandle,
  input: { enabled: boolean; userId: string }
): Promise<ReversibleDefaultState> {
  return setPodClassDefault(db, {
    ...input,
    pattern: OWN_ORGANISE_CLASS_PATTERN,
  });
}

/**
 * Every floor switch's state, for a door that judges many keys at once
 * (`nonWidenableFloorFor`, the effective view): the engine's `floorsYield`,
 * the optimistic pod's `@internal` row included.
 */
export async function readPodFloorsYield(
  db: DbHandle
): Promise<NonNullable<AgentPolicyInput["floorsYield"]>> {
  const [kinds, structure, internal] = await Promise.all([
    readPodClassDefault(db, AGENT_DEFINES_KINDS_CLASS_PATTERN),
    readPodClassDefault(db, AGENT_BUILDS_STRUCTURE_CLASS_PATTERN),
    readPodClassDefault(db, INTERNAL_CLASS_PATTERN),
  ]);
  return {
    agentDefinesKinds: kinds.enabled,
    agentBuildsStructure: structure.enabled,
    internal: internal.enabled,
  };
}

/**
 * The switches that decide a floor of THIS write (its class row active and
 * `auto`): the engine's `floorsYield`. Reads nothing for a write no switch
 * yields. A revoked, missing or `propose` row keeps the floor. Two switches
 * can decide one write: a family's (`@agent-builds-structure` for an
 * automation create) and `@internal` (an html `document.create`, an archive,
 * an automation edit).
 */
export async function readFloorsYield(
  db: DbHandle,
  eventKey: string
): Promise<AgentPolicyInput["floorsYield"]> {
  const family = floorClassOf(eventKey);
  const [familyOn, internalOn] = await Promise.all([
    family
      ? readPodClassDefault(db, family).then((s) => s.enabled)
      : Promise.resolve(false),
    internalYieldsFloorOf(eventKey)
      ? readPodClassDefault(db, INTERNAL_CLASS_PATTERN).then((s) => s.enabled)
      : Promise.resolve(false),
  ]);
  const out: NonNullable<AgentPolicyInput["floorsYield"]> = {};
  if (familyOn && family === AGENT_DEFINES_KINDS_CLASS_PATTERN)
    out.agentDefinesKinds = true;
  if (familyOn && family === AGENT_BUILDS_STRUCTURE_CLASS_PATTERN)
    out.agentBuildsStructure = true;
  if (internalOn) out.internal = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * The non-widenable floor of one event key at this pod
 * (`nonWidenableFloorFor` with the pod's switches): the switches are read
 * only when a floor some switch yields is what stands.
 */
export async function nonWidenableFloorAtPod(
  db: DbHandle,
  eventKey: string
): Promise<string | null> {
  const floor = nonWidenableFloorFor(eventKey);
  if (!floor || (!floorClassOf(eventKey) && !internalYieldsFloorOf(eventKey)))
    return floor;
  return nonWidenableFloorFor(eventKey, await readPodFloorsYield(db));
}

// ═══════════════════════════════════════════════════════════════════════════
// THE POD'S MODE — Optimistic / Careful, derived from the class rows
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The class rows the optimistic mode is made of (founder, 17 Dec 2026; the
 * accepted Simple/Careful design: one `@internal` row, the mode derived from
 * the rows, no `*` rule). All on = optimistic.
 */
export const OPTIMISTIC_MODE_PATTERNS = [
  REVERSIBLE_CLASS_PATTERN,
  OWN_ORGANISE_CLASS_PATTERN,
  INTERNAL_CLASS_PATTERN,
  AGENT_DEFINES_KINDS_CLASS_PATTERN,
  AGENT_BUILDS_STRUCTURE_CLASS_PATTERN,
] as const satisfies readonly PodClassPattern[];

/**
 * Careful: the pod as every pod was before 17 Dec 2026 — reversible writes
 * and tidying an agent's own work act; kinds, structure, archive and the rest
 * ask.
 */
const CAREFUL_MODE_SWITCHES: Readonly<
  Record<(typeof OPTIMISTIC_MODE_PATTERNS)[number], boolean>
> = {
  [REVERSIBLE_CLASS_PATTERN]: true,
  [OWN_ORGANISE_CLASS_PATTERN]: true,
  [INTERNAL_CLASS_PATTERN]: false,
  [AGENT_DEFINES_KINDS_CLASS_PATTERN]: false,
  [AGENT_BUILDS_STRUCTURE_CLASS_PATTERN]: false,
};

/**
 * THE ONE DEFAULT (founder, 17 Dec 2026): the mode a pod starts in. Read in
 * exactly two places, both through {@link setPodGovernanceMode}: a new pod's
 * first boot (`ensurePodGovernanceDefault`) and a managed pod's hand-over
 * (`acceptOwnershipInvite`). Every decision after that reads the pod's own
 * rows, which a person edits at onboarding and in Settings › Approvals.
 */
export const DEFAULT_POD_GOVERNANCE_MODE: "optimistic" | "careful" =
  "optimistic";

/** `created_by` of the rows the boot seeds from the default (machine namespace). */
export const POD_GOVERNANCE_DEFAULT_CREATED_BY =
  "system:pod-governance-default";

/** The two modes a person picks; `custom` = the switches under Advanced say otherwise. */
export type PodGovernanceMode = "optimistic" | "careful" | "custom";

export interface PodGovernanceModeState {
  mode: PodGovernanceMode;
  /** Each switch the mode is made of: on or off. */
  switches: Record<(typeof OPTIMISTIC_MODE_PATTERNS)[number], boolean>;
}

/**
 * THE mode derivation, pure: the pod's mode from the state of each switch it
 * is made of. `isOn(pattern)` answers "is this class row active and auto".
 * Read by {@link readPodGovernanceMode} (one query per switch) and by the
 * effective view (`getEffectiveGovernance`, over the rule rows it already
 * read), so the two can never name a pod's mode differently.
 */
export function podGovernanceModeOf(
  isOn: (pattern: (typeof OPTIMISTIC_MODE_PATTERNS)[number]) => boolean
): PodGovernanceModeState {
  const switches = Object.fromEntries(
    OPTIMISTIC_MODE_PATTERNS.map((p) => [p, isOn(p)])
  ) as PodGovernanceModeState["switches"];
  const mode: PodGovernanceMode = OPTIMISTIC_MODE_PATTERNS.every(
    (p) => switches[p]
  )
    ? "optimistic"
    : OPTIMISTIC_MODE_PATTERNS.every(
          (p) => switches[p] === CAREFUL_MODE_SWITCHES[p]
        )
      ? "careful"
      : "custom";
  return { mode, switches };
}

/** The pod's mode, read from its class rows (never stored on its own). */
export async function readPodGovernanceMode(
  db: DbHandle
): Promise<PodGovernanceModeState> {
  const states = await Promise.all(
    OPTIMISTIC_MODE_PATTERNS.map((p) => readPodClassDefault(db, p))
  );
  return podGovernanceModeOf(
    (p) => states[OPTIMISTIC_MODE_PATTERNS.indexOf(p)]!.enabled
  );
}

/**
 * Put the pod in a mode: each switch that differs goes through the one
 * class-row writer (`setPodClassDefault`); a switch already right is left
 * as it is (its row and its author kept). The caller authorizes (a pod
 * admin's door, or the managed hand-over).
 */
export async function setPodGovernanceMode(
  db: DbHandle,
  input: { mode: "optimistic" | "careful"; userId: string }
): Promise<PodGovernanceModeState> {
  const before = await readPodGovernanceMode(db);
  for (const pattern of OPTIMISTIC_MODE_PATTERNS) {
    const wanted =
      input.mode === "optimistic" ? true : CAREFUL_MODE_SWITCHES[pattern];
    if (before.switches[pattern] !== wanted) {
      await setPodClassDefault(db, {
        pattern,
        enabled: wanted,
        userId: input.userId,
      });
    }
  }
  return readPodGovernanceMode(db);
}

/**
 * Is the pod optimistic for what `@internal` decides beyond the gate (a new
 * agent's write mode, an agent's prose skill turning on, an AI's internal
 * reactions)? Read from the ONE row the mode turns on, so switching
 * "Build inside the pod" off under Advanced takes these back with it.
 */
export async function readPodInternalDefault(
  db: DbHandle
): Promise<ReversibleDefaultState> {
  return readPodClassDefault(db, INTERNAL_CLASS_PATTERN);
}

/**
 * The write mode a NEWLY connected agent or app starts with, when the person
 * chose none: on an optimistic pod it follows the pod (no posture), else it
 * asks first, as every new agent did before. A person's own choice is never
 * replaced by this (each door applies it only when nothing was chosen).
 */
export async function newAgentPostureForPod(
  db: DbHandle
): Promise<"ask-first" | null> {
  return (await readPodInternalDefault(db)).enabled ? null : "ask-first";
}

/**
 * A NEW pod's first boot: seed its mode ONCE from {@link
 * DEFAULT_POD_GOVERNANCE_MODE}. "New" = no `@internal` row has ever existed
 * (active or revoked): migration 0540 gave every pod that already had a
 * person one (written revoked: off), and this writes one the first time it
 * runs, so it seeds
 * each pod at most once and never moves a pod a person has set. Idempotent.
 */
export async function ensurePodGovernanceDefault(
  db: DbHandle
): Promise<{ seeded: boolean; mode: PodGovernanceMode }> {
  const [ever] = await db
    .select({ id: governanceRules.id })
    .from(governanceRules)
    .where(
      and(
        eq(governanceRules.principalKind, "any"),
        eq(governanceRules.scopeKind, "pod"),
        eq(governanceRules.targetKind, "action"),
        eq(governanceRules.targetPattern, INTERNAL_CLASS_PATTERN)
      )
    )
    .limit(1);
  if (ever) {
    return { seeded: false, mode: (await readPodGovernanceMode(db)).mode };
  }
  const state = await setPodGovernanceMode(db, {
    mode: DEFAULT_POD_GOVERNANCE_MODE,
    userId: POD_GOVERNANCE_DEFAULT_CREATED_BY,
  });
  // A careful default writes no `@internal` row (it is already off): leave
  // one written already revoked (off, as a switched-off class), so the next
  // boot sees the pod as seeded and no decision reads it.
  if (!state.switches[INTERNAL_CLASS_PATTERN]) {
    await db.insert(governanceRules).values({
      principalKind: "any",
      scopeKind: "pod",
      targetKind: "action",
      targetPattern: INTERNAL_CLASS_PATTERN,
      verdict: "auto",
      createdBy: POD_GOVERNANCE_DEFAULT_CREATED_BY,
      revokedAt: new Date(),
      revokedReason: "off: the pod's default mode is careful",
    });
  }
  return { seeded: true, mode: state.mode };
}
