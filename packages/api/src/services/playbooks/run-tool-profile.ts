/**
 * THE TOOLS A PLAYBOOK RUN MAY CARRY — resolved here, sent to the IS as the
 * turn's FINAL list (plan 08e4fba7, founder decisions 3 and 4, 9 Nov 2026).
 *
 * A run gets the FLOOR of its class plus its playbook's ONE `tools` list,
 * "only these" (`@synap/playbooks` `run-tools.ts`: `runClassOf`, the floors,
 * the run-tool vocabulary). While a stage that declares its own `tools` is
 * active, that list (a subset of the playbook's) replaces the playbook's.
 *
 * Each declared entry is, in this order: a run tool (an IS tool name, sent
 * as is in `tools`); a NEED ref (`need:<need>[/<intent>]`, 0426: the verbs of
 * the provider the run's space bound to it, `resolveNeedRefVerbs`); an intent
 * slug (the verbs serving it on this pod); else a capability by name or id,
 * or a verb id (its verbs). Verbs reach the run through `run_capability`,
 * narrowed to them by the IS. A need the space has not filled offers nothing
 * and is said in `missing`, never dropped silently.
 *
 * Founder rule (2026-11-05, pod finding 3fb5dae8): "We never send all the
 * tools. That's the goal of the playbooks itself."
 *
 * NOTHING ELSE DECLARES A RUN'S TOOLS: not the `grants` links (they stay as
 * governance edges, e.g. a follow's grant widening), not the space's
 * `taskIntents`, not `required_intents` (all folded into `tools`, 0419).
 *
 * ONE RESOLVER for every run turn: the kickoff (`is-agent-executor`), the
 * automatic continuation (`run-turn-end`) and the person's answer that wakes a
 * live run (`session-answer`) all read the same declaration here.
 *
 * ROUTING, NEVER AUTHORIZATION: a tool listed here is only OFFERED. Every run
 * of it still meets the grant gate and `decideAgentPolicy` at the pod.
 *
 * A FAILED READ IS NOT "DECLARES NOTHING": it comes back `capabilitiesRead:
 * "failed"` with the class floor only (the SHORT floor when even the playbook
 * could not be read), so the IS says so to the agent instead of a calm list.
 *
 * NO BOUNDS ARE MIRRORED HERE: the IS cuts an over-long list instead of
 * refusing the turn (IS `run-profile.ts`), so the pod keeps no hand copy of
 * its limits.
 */
import { createLogger } from "@synap-core/core";
import { isKnownIntent } from "@synap-core/types/capability-intents";
import type { RunToolProfile } from "@synap/intelligence-client";
import {
  activeToolsList,
  isNeedToolEntry,
  isRunToolName,
  readToolsList,
  runClassOf,
  runTurnToolNames,
  RUN_TOOL_FLOORS,
  stageToolsOutsidePlaybook,
  type RunClass,
} from "@synap/playbooks";
import type { IntentVerbMatch } from "../capabilities/capability-intent-index.js";
import { activeStageTier } from "./run-stage-tier.js";
import {
  needResolutionReason,
  resolveNeedRefVerbs,
  type SpaceNeedBindings,
} from "../needs/space-needs.js";

const logger = createLogger({ module: "run-tool-profile" });

/** What the registry says about one capability: its kind, id, name, verbs. */
export interface GrantableCapability {
  kind?: string;
  id: string;
  name: string;
  /** The container (`capabilities.id`) this brick belongs to: a need's provider. */
  containerId?: string | null;
  /** `kind` = the registry's read / write / action axis (a trial keeps reads). */
  verbs?: ReadonlyArray<{ id: string; kind?: string; intent?: string | null }>;
}

export interface RunToolProfileDeps {
  /** The playbook's name, `tools`, executor, stages and own space; null = no such row. */
  readPlaybook(playbookId: string): Promise<{
    name: string;
    tools: unknown;
    executor: string | null;
    stages: unknown;
    workspaceId: string | null;
  } | null>;
  /** The session's active stage key (null = stageless). */
  readCurrentStage(sessionId: string): Promise<string | null>;
  /**
   * The session is a TRIAL run (`metadata.trial`, the rule lab): it is
   * offered read verbs only (throws when it cannot be read).
   */
  readTrial(sessionId: string): Promise<boolean>;
  /** ONE registry read under the run's lens: intent → verbs, and every capability. */
  readRegistry(lens: { workspaceId: string | null; userId: string }): Promise<{
    index: ReadonlyMap<string, readonly IntentVerbMatch[]>;
    capabilities: readonly GrantableCapability[];
  }>;
  /**
   * The space's need bindings (`space-needs.ts`); throws when unread. Absent:
   * the real read (`defaultDeps`).
   */
  readSpaceNeeds?(workspaceId: string): Promise<SpaceNeedBindings>;
}

/** The real reads (exported so a test can swap ONE of them). */
export const defaultDeps: RunToolProfileDeps = {
  async readPlaybook(playbookId) {
    const { db, eq, playbooks } = await import("@synap/database");
    const row = await db.query.playbooks.findFirst({
      where: eq(playbooks.id, playbookId),
      columns: {
        name: true,
        tools: true,
        executor: true,
        stages: true,
        workspaceId: true,
      },
    });
    return row ?? null;
  },
  async readCurrentStage(sessionId) {
    const { db, eq, focusSessions } = await import("@synap/database");
    const row = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, sessionId),
      columns: { currentStage: true },
    });
    return row?.currentStage ?? null;
  },
  async readTrial(sessionId) {
    const { db, eq, focusSessions } = await import("@synap/database");
    const { trialStampOf } = await import("@synap/capability-gate");
    const row = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, sessionId),
      columns: { metadata: true },
    });
    return trialStampOf(row?.metadata) !== null;
  },
  async readRegistry(lens) {
    const { listCapabilities } =
      await import("../capabilities/capability-registry.js");
    const { foldVerbsByIntent } =
      await import("../capabilities/capability-intent-index.js");
    const capabilities = await listCapabilities(lens, { limit: null });
    return { index: foldVerbsByIntent(capabilities), capabilities };
  },
  async readSpaceNeeds(workspaceId) {
    const { readSpaceNeedBindings } = await import("../needs/space-needs.js");
    return readSpaceNeedBindings(workspaceId);
  },
};

/**
 * The verbs each declared need ref resolves to in the run's space, and the
 * reason for each that resolves to nothing. PURE. A run with no space has
 * no binding: every need is unfilled.
 */
export function foldNeedVerbs(
  needs: readonly string[],
  bindings: SpaceNeedBindings,
  capabilities: readonly GrantableCapability[],
  readsOnly = false
): { verbs: string[]; missing: Array<{ entry: string; reason: string }> } {
  const verbs: string[] = [];
  const missing: Array<{ entry: string; reason: string }> = [];
  for (const entry of needs) {
    const r = resolveNeedRefVerbs(entry, bindings, capabilities, readsOnly);
    if (r.status === "ok") {
      for (const v of r.verbs) if (!verbs.includes(v)) verbs.push(v);
    } else {
      missing.push({ entry, reason: needResolutionReason(r) });
    }
  }
  return { verbs, missing };
}

/**
 * The verbs of the capabilities a list names. PURE. An entry names a
 * capability by id or by name (every verb of it is offered), or one verb by
 * its id. An entry the run's lens cannot see offers nothing.
 */
export function namedVerbs(
  entries: readonly string[],
  capabilities: readonly GrantableCapability[],
  readsOnly = false
): string[] {
  const verbs: string[] = [];
  const keep = (v: { kind?: string }) => !readsOnly || v.kind === "read";
  for (const entry of entries) {
    for (const cap of capabilities) {
      if (cap.id === entry || cap.name === entry) {
        for (const v of cap.verbs ?? []) if (keep(v)) verbs.push(v.id);
        continue;
      }
      for (const v of cap.verbs ?? []) {
        if (v.id === entry && keep(v)) verbs.push(v.id);
      }
    }
  }
  return verbs;
}

/** The named entries no capability (by id or name) and no verb (by id) matches. PURE. */
function unresolvedNames(
  entries: readonly string[],
  capabilities: readonly GrantableCapability[]
): string[] {
  return entries.filter(
    (entry) =>
      !capabilities.some(
        (cap) =>
          cap.id === entry ||
          cap.name === entry ||
          (cap.verbs ?? []).some((v) => v.id === entry)
      )
  );
}

/** The active stage's entries its playbook's list does not hold. PURE. */
function stageToolsOutside(
  playbookTools: readonly string[],
  stages: unknown,
  currentStage: string | null
): string[] {
  if (!currentStage || !Array.isArray(stages)) return [];
  const stage = stages.find(
    (s) =>
      !!s &&
      typeof s === "object" &&
      (s as { key?: unknown }).key === currentStage
  ) as { tools?: unknown } | undefined;
  return stageToolsOutsidePlaybook(playbookTools, readToolsList(stage?.tools));
}

/**
 * The run's verbs: named verbs first (what the playbook named outright), then
 * the verbs serving each intent in the intents' order; each verb once. PURE.
 */
export function foldRunVerbs(
  named: readonly string[],
  intents: readonly string[],
  index: ReadonlyMap<string, readonly IntentVerbMatch[]>
): string[] {
  const out: string[] = [];
  for (const verbId of [
    ...named,
    ...intents.flatMap((intent) =>
      (index.get(intent) ?? []).map((m) => m.verbId)
    ),
  ]) {
    if (!out.includes(verbId)) out.push(verbId);
  }
  return out;
}

/** The intent index keeping only read verbs (a trial run). PURE. */
function readVerbsOnly(
  index: ReadonlyMap<string, readonly IntentVerbMatch[]>
): ReadonlyMap<string, readonly IntentVerbMatch[]> {
  return new Map(
    [...index].map(([intent, matches]) => [
      intent,
      matches.filter((m) => m.verbKind === "read"),
    ])
  );
}

/** The entries of a declared list that are not run tools, by what each names. */
export interface DeclaredToolSplit {
  /** `need:<need>[/<intent>]` refs, resolved through the space's bindings. */
  needs: string[];
  /** Intent slugs of the `capability_intents` vocabulary. */
  intents: string[];
  /** Anything else: a capability (by name or id) or a verb id. */
  named: string[];
}

/**
 * The entries of a declared list that are not run tools (those are sent as
 * is, `runTurnToolNames`), split by WHAT EACH NAMES, in the header's order
 * (the first that matches wins): a need ref, an intent slug, else a
 * capability by name or id or a verb id. PURE. The ONE classifier both the
 * run's offer ({@link resolveRunToolProfile}) and the needs manifest
 * (`needs-manifest.ts`) read, so the two can never order it differently.
 */
export function splitDeclaredTools(
  declared: readonly string[]
): DeclaredToolSplit {
  const rest = declared.filter((t) => !isRunToolName(t));
  return {
    needs: rest.filter((t) => isNeedToolEntry(t)),
    intents: rest.filter((t) => !isNeedToolEntry(t) && isKnownIntent(t)),
    named: rest.filter((t) => !isNeedToolEntry(t) && !isKnownIntent(t)),
  };
}

/** What the declared needs, intents and named entries resolve to. */
export interface DeclaredVerbs {
  /** Verb ids: need verbs, then named verbs, then intent verbs; each once. */
  verbs: string[];
  /** Each need ref that resolves to nothing in the space, with its reason. */
  missing: Array<{ entry: string; reason: string }>;
  /** Named entries and intents nothing on this pod serves. */
  unresolved: string[];
}

/**
 * The verbs a split list resolves to under one registry read and the space's
 * need bindings. PURE. `readsOnly` keeps read verbs only (a trial run).
 */
export function resolveDeclaredVerbs(
  split: Pick<DeclaredToolSplit, "needs" | "intents" | "named">,
  registry: {
    index: ReadonlyMap<string, readonly IntentVerbMatch[]>;
    capabilities: readonly GrantableCapability[];
  },
  bindings: SpaceNeedBindings,
  readsOnly = false
): DeclaredVerbs {
  const index = readsOnly ? readVerbsOnly(registry.index) : registry.index;
  const needVerbs = foldNeedVerbs(
    split.needs,
    bindings,
    registry.capabilities,
    readsOnly
  );
  const verbs = foldRunVerbs(
    [
      ...needVerbs.verbs,
      ...namedVerbs(split.named, registry.capabilities, readsOnly),
    ],
    split.intents,
    index
  );
  return {
    verbs,
    missing: needVerbs.missing,
    unresolved: [
      ...unresolvedNames(split.named, registry.capabilities),
      ...split.intents.filter((i) => (index.get(i) ?? []).length === 0),
    ],
  };
}

/**
 * The run profile of one turn of a playbook run: the class floor plus the
 * declared run tools (`tools`), and the verbs the declared intents and
 * capabilities resolve to under the run's lens (`verbs`).
 */
export async function resolveRunToolProfile(
  input: {
    playbookId: string;
    /** The run's workspace (its lens for the registry read). */
    workspaceId: string | null;
    userId: string;
    /** The run's session: its active stage's `tools` narrow the playbook's. */
    sessionId?: string | null;
  },
  deps: RunToolProfileDeps = defaultDeps
): Promise<RunToolProfile> {
  let playbookName: string | undefined;
  let runClass: RunClass | undefined;
  let intents: string[] = [];
  try {
    const playbook = await deps.readPlaybook(input.playbookId);
    if (!playbook) {
      throw new Error(`no playbook ${input.playbookId}`);
    }
    playbookName = playbook.name;
    runClass = runClassOf(playbook);
    const [currentStage, trial] = await Promise.all([
      input.sessionId ? deps.readCurrentStage(input.sessionId) : null,
      // A TRIAL (the rule lab) is offered read verbs only: its writes are
      // refused at the gate anyway, so offering them would only spend turns.
      input.sessionId ? deps.readTrial(input.sessionId) : false,
    ]);
    const playbookTools = readToolsList(playbook.tools);
    const declared = activeToolsList(
      playbookTools,
      playbook.stages,
      currentStage
    );
    // A stored stage entry outside the playbook's list is never offered (a
    // row written before the door checked it): say so, once per entry.
    for (const entry of stageToolsOutside(
      playbookTools,
      playbook.stages,
      currentStage
    )) {
      logger.warn(
        { playbookId: input.playbookId, stage: currentStage, entry },
        "run-tool-profile: a stage lists a tool its playbook does not — not offered"
      );
    }
    // A one-shot run has no tools at all: nothing it declares is offered.
    const tools =
      runClass === "one-shot" ? [] : runTurnToolNames(runClass, declared);
    const split = splitDeclaredTools(declared);
    intents = split.intents;
    let verbs: string[] = [];
    let missing: Array<{ entry: string; reason: string }> = [];
    if (
      runClass !== "one-shot" &&
      split.needs.length + split.intents.length + split.named.length > 0
    ) {
      const [registry, bindings] = await Promise.all([
        deps.readRegistry({
          workspaceId: input.workspaceId,
          userId: input.userId,
        }),
        split.needs.length > 0 && input.workspaceId
          ? (deps.readSpaceNeeds ?? defaultDeps.readSpaceNeeds!)(
              input.workspaceId
            )
          : (new Map() as SpaceNeedBindings),
      ]);
      const resolved = resolveDeclaredVerbs(split, registry, bindings, trial);
      missing = resolved.missing;
      for (const m of missing) {
        logger.warn(
          { playbookId: input.playbookId, entry: m.entry, reason: m.reason },
          "run-tool-profile: a declared need resolves to nothing in this space — not offered"
        );
      }
      verbs = resolved.verbs;
      // An entry nothing on this pod serves offers nothing: a fact (a later
      // install may serve it), never a refusal; said once per entry.
      for (const entry of resolved.unresolved) {
        logger.warn(
          { playbookId: input.playbookId, entry },
          "run-tool-profile: a declared tool resolves to nothing on this pod — not offered"
        );
      }
    }
    const tier = activeStageTier(playbook.stages, currentStage);
    return {
      playbookId: input.playbookId,
      ...(playbookName ? { playbookName } : {}),
      runClass,
      tools,
      intents,
      verbs,
      capabilitiesRead: "ok",
      ...(tier ? { tier } : {}),
      ...(missing.length > 0 ? { missing } : {}),
    };
  } catch (err) {
    logger.error(
      { err, playbookId: input.playbookId, workspaceId: input.workspaceId },
      "run-tool-profile: the run's declared tools could not be read — the run gets its class floor only and is told so"
    );
    return {
      playbookId: input.playbookId,
      ...(playbookName ? { playbookName } : {}),
      ...(runClass ? { runClass } : {}),
      tools: [...RUN_TOOL_FLOORS[runClass ?? "short"]],
      intents,
      verbs: [],
      capabilitiesRead: "failed",
    };
  }
}
