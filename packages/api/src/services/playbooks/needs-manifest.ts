/**
 * WHAT A PLAYBOOK NEEDS — the one derivation (plan D "approval rights", pod
 * document 7684aee5 section D, architecture step 1; founder answers D-Q1..D-Q4
 * of 17 Dec 2026, decisions 08bb5d34, fd497239, f3d2b4ff, 8a4b41a8).
 *
 * `needsOf` is what the runs of a playbook at one version need to do their
 * work; `diffNeeds` is what an edit adds and removes. Both are PURE: every
 * read (the registry under the approver's lens, the space's need bindings,
 * the playbook's `grants` links) is the caller's, passed in.
 *
 * DERIVED, NEVER HAND-MAINTAINED, from three declarations:
 *  - the playbook's `tools` and each stage's `tools` (a stage narrows its
 *    playbook, never widens it: an entry outside the playbook's list is never
 *    offered, so it is never a need), read in the run's own order through the
 *    ONE classifier and verb resolver of `run-tool-profile.ts`
 *    (`splitDeclaredTools`, `resolveDeclaredVerbs`);
 *  - the run class floor (`runClassOf`, `runTurnToolNames`): the IS tools
 *    every run of that class is given, plus the declared run tools;
 *  - the playbook's `grants` links (a capability container, or one part of
 *    it: a tool, a skill, a command), resolved to their verbs.
 *
 * VERB IDS, NEVER CAPABILITY NAMES: an intent, a need ref or a capability
 * name is resolved to the concrete verb ids that serve it NOW, so a later
 * install that serves the same intent with another verb is a NEW need (a
 * wider edit), never a silent widening of an approval.
 *
 * Nothing reads this yet (PR1 of plan D). PR2 writes version-pinned
 * `governance_rules` rows from it on approval, below every floor; PR3 makes
 * the checks admit them inside runs of that playbook version only.
 */
import {
  activeToolsList,
  readToolsList,
  runClassOf,
  runTurnToolNames,
} from "@synap/playbooks";
import type { IntentVerbMatch } from "../capabilities/capability-intent-index.js";
import type { SpaceNeedBindings } from "../needs/space-needs.js";
import {
  namedVerbs,
  resolveDeclaredVerbs,
  splitDeclaredTools,
  type GrantableCapability,
} from "./run-tool-profile.js";

/** The fields of a playbook its needs are derived from. */
export interface NeedsPlaybook {
  executor?: string | null;
  tools: unknown;
  stages: unknown;
}

/** One `grants` link of the playbook: what it points at. */
export interface NeedsGrantLink {
  /** `capability` (a container), `tool`, `skill` or `command`. */
  toType: string;
  toId: string;
}

/** The reads `needsOf` works from, all the caller's. */
export interface NeedsContext {
  /** ONE registry read under the approver's lens: intent → verbs, and every capability. */
  registry: {
    index: ReadonlyMap<string, readonly IntentVerbMatch[]>;
    capabilities: readonly GrantableCapability[];
  };
  /** The playbook's space need bindings (empty when it has no space). */
  needBindings: SpaceNeedBindings;
  /** The playbook's `grants` links. */
  grants: readonly NeedsGrantLink[];
}

/** A declared entry that resolves to nothing, and why: never granted. */
export interface UnresolvedNeed {
  entry: string;
  source: "tools" | "grants";
  reason: string;
}

/** What the runs of a playbook need. Every list sorted, each entry once. */
export interface NeedsManifest {
  /** The IS tool names its runs are given (the class floor plus the declared run tools). */
  permissions: string[];
  /** The verb ids its declared needs, intents, capabilities and grants resolve to. */
  verbIds: string[];
  /** What it declares that nothing on this pod serves (offered nothing, so needs nothing). */
  unresolved: UnresolvedNeed[];
}

/** The part of a manifest that grants something. */
export type NeedsGrant = Pick<NeedsManifest, "permissions" | "verbIds">;

const UNSERVED = "Nothing on this pod serves it.";

/** Each value once, in code-unit order (never locale order: the same everywhere). */
const sorted = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort();

/**
 * Every list a run of this playbook can work from: the playbook's own (a run
 * with no stage) and each stage's (a subset of the playbook's), each entry
 * once in first-seen order.
 */
function everyDeclaredEntry(playbook: NeedsPlaybook): string[] {
  const playbookTools = readToolsList(playbook.tools);
  const stageKeys = (Array.isArray(playbook.stages) ? playbook.stages : [])
    .map((s) =>
      s && typeof s === "object" ? (s as { key?: unknown }).key : undefined
    )
    .filter((k): k is string => typeof k === "string");
  const out: string[] = [];
  for (const key of [null, ...stageKeys]) {
    for (const t of activeToolsList(playbookTools, playbook.stages, key)) {
      if (!out.includes(t)) out.push(t);
    }
  }
  return out;
}

/** The verbs one `grants` link names, or null when nothing on this pod serves it. */
function grantVerbs(
  link: NeedsGrantLink,
  capabilities: readonly GrantableCapability[]
): string[] | null {
  // A container grants every part of it (its own row and each member row).
  const entries =
    link.toType === "capability"
      ? [
          link.toId,
          ...capabilities
            .filter((c) => c.containerId === link.toId)
            .map((c) => c.id),
        ]
      : [link.toId];
  const verbs = namedVerbs(entries, capabilities);
  return verbs.length > 0 ? verbs : null;
}

/**
 * What the runs of this playbook need. PURE and deterministic: the same
 * declaration and reads give the same manifest whatever order the registry
 * lists capabilities, links or verbs in. A one-shot playbook (`executor:
 * generate`) is one model call with no tools: it needs nothing.
 */
export function needsOf(
  playbook: NeedsPlaybook,
  ctx: NeedsContext
): NeedsManifest {
  const runClass = runClassOf(playbook);
  if (runClass === "one-shot") {
    return { permissions: [], verbIds: [], unresolved: [] };
  }
  const declared = everyDeclaredEntry(playbook);
  const resolved = resolveDeclaredVerbs(
    splitDeclaredTools(declared),
    ctx.registry,
    ctx.needBindings
  );
  const verbIds = [...resolved.verbs];
  const unresolved: UnresolvedNeed[] = [
    ...resolved.missing.map((m) => ({
      entry: m.entry,
      source: "tools" as const,
      reason: m.reason,
    })),
    ...resolved.unresolved.map((entry) => ({
      entry,
      source: "tools" as const,
      reason: UNSERVED,
    })),
  ];
  for (const link of ctx.grants) {
    const verbs = grantVerbs(link, ctx.registry.capabilities);
    if (verbs) verbIds.push(...verbs);
    else
      unresolved.push({
        entry: `${link.toType}:${link.toId}`,
        source: "grants",
        reason: UNSERVED,
      });
  }
  const byKey = new Map(unresolved.map((u) => [`${u.source}:${u.entry}`, u]));
  return {
    permissions: sorted(runTurnToolNames(runClass, declared)),
    verbIds: sorted(verbIds),
    unresolved: [...byKey]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, u]) => u),
  };
}

/**
 * What an edit adds and removes, from the manifest of the approved version to
 * the manifest of the new one. PURE. Nothing added = equal or narrower: the
 * approval carries over (founder answer D-Q3); anything added waits for the
 * person while the old rights keep working.
 */
export function diffNeeds(
  previous: NeedsGrant,
  next: NeedsGrant
): { added: NeedsGrant; removed: NeedsGrant } {
  const minus = (a: readonly string[], b: readonly string[]): string[] => {
    const drop = new Set(b);
    return sorted(a.filter((x) => !drop.has(x)));
  };
  return {
    added: {
      permissions: minus(next.permissions, previous.permissions),
      verbIds: minus(next.verbIds, previous.verbIds),
    },
    removed: {
      permissions: minus(previous.permissions, next.permissions),
      verbIds: minus(previous.verbIds, next.verbIds),
    },
  };
}
