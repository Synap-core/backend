/**
 * PLAYBOOK ACTIVATORS → governed rules.
 *
 * A playbook DECLARES when it starts (`activators[]`, stored inside
 * `subject_profile` — schemas/playbook-process.ts). A declaration runs nothing:
 * this module compiles each one into a RULE through the ONE rule door
 * (`createRuleGoverned` / `updateRuleGoverned` — the door `skills.createRule`,
 * the template-rule applier and the capture "Always propose this" chip use), so
 * an activator is governed exactly like every other installed rule: an agent
 * caller files a proposal, a human/installer caller creates directly, and an
 * agent-authored rule's automation no person approved is born `draft`
 * (`automationStatusAtCreate`).
 * No new runtime engine: the compiled automation is an ordinary
 * `entity.create|update` → `playbook_run` rule the matcher already fires.
 *
 * Each compiled rule's automation is linked in `playbook_automations` with
 * role `"activator"`, so "what starts this process" is one join away. A LINK
 * (`run_ended`: "when a run of X ends", `playbook-links.ts`) is an activator
 * like the others, compiled onto the session close event; its automation
 * carries role `"link"` so the chain reads apart from the subject's triggers.
 *
 * ── IDEMPOTENCE (re-install, reconcile, every boot) ─────────────────────────
 * Every rule carries the template-rule stamp `metadata.rule.seed =
 * {template: "playbook-activator:<playbookId>", key, hash}` — the SAME three-way
 * marker `template-rules.ts` converges with, decided by the SAME pure
 * `decideTemplateRule`:
 *   found, untouched, unchanged    → nothing
 *   found, untouched, decl moved   → update (restamped)
 *   found, owner-edited            → kept (the owner wins), reported
 *   not found, an earlier offer    → not re-offered (a pending OR declined
 *     (pending/rejected proposal     `rule/create` proposal carrying this seed —
 *     with this seed)                kept on the proposal itself)
 *   not found                      → create
 * A rule whose key is no longer declared is RETIRED through the same door
 * (`updateRuleGoverned({ draft: true })` — its automation is archived, the rule
 * stays visible and cannot fire) and its activator link is removed. A STORED
 * activator list that fails to parse retires nothing: corrupt is not empty.
 *
 * ── ONLY A LIVE PLAYBOOK DECLARES ───────────────────────────────────────────
 * A playbook that is not `active` (draft, paused, archived) declares no live
 * activator: its rules are retired by this same pass. So a draft copy (browser
 * Duplicate, an agent's draft) starts nothing, and archiving retires what the
 * playbook started — the router re-runs this pass on archive and on every
 * status change, as it already does for the cron schedule.
 *
 * ── THE OWNER WINS (memory) ─────────────────────────────────────────────────
 * Per playbook, `playbooks.metadata.activatorRules = { template, rules: { key →
 * { ruleId, retired? } } }` remembers which rule each declared key produced and
 * whether THIS module retired it. That is what tells the owner's choice apart
 * from ours on every later pass (boot included):
 *   found, draft, retired by us    → re-activated when declared again
 *   found, draft, NOT retired by us→ kept: the owner paused it
 *   not found, had a ruleId        → kept: the owner deleted it, never recreated
 * The memory is ignored when its `template` is another playbook's (a copied
 * metadata bag), so a duplicate never inherits its source's choices. A row with
 * no memory (written before it existed) is judged conservatively: a draft is
 * the owner's pause.
 *
 * ── CONCURRENCY ─────────────────────────────────────────────────────────────
 * Passes over ONE playbook are serialized in-process (boot reconcile racing a
 * playbooks.update, two re-installs). Across processes nothing locks, so a race
 * can still create a key twice: every pass therefore RETIRES duplicate rows of
 * one key, keeping one — the extra rule cannot keep firing.
 *
 * Non-fatal per activator: each outcome is returned. The top-level reads and
 * the link sync CAN throw; callers go through `convergePlaybookActivatorsSafely`.
 */

import { createLogger } from "@synap-core/core";
import { nextCronRunAtFor } from "@synap/shared-utils";
import { resolveRecordKind } from "@synap-core/types/vocabulary";
import {
  effectiveWorkerSize,
  isScheduleActivatorKey,
  workerStatuses,
} from "@synap-core/types/workers";
import {
  PLAYBOOK_RUN_MODE_KEY,
  isSentenceCron,
  playbookActivatorSentence,
} from "@synap-core/types/automations";
import {
  db,
  skills,
  automations,
  playbooks,
  PAUSED_WITH_PLAYBOOK,
  personTimeZone,
  workspaces,
  playbookAutomations,
  setAutomationStatus,
  proposals,
  and,
  or,
  eq,
  isNotNull,
  inArray,
  notInArray,
  drizzleSql,
} from "@synap/database";
import {
  checkActivatorParams,
  readPlaybookParams,
  type PlaybookActivator,
  type PlaybookParam,
} from "@synap/playbooks";
import {
  readSubjectProfile,
  type SubjectLifecycle,
} from "@synap/jobs/utils/subject-profile.js";
import {
  activatorKey,
  readPlaybookProcess,
  type PlaybookProcess,
} from "../../schemas/playbook-process.js";
import { scheduleActivatorOf } from "../../schemas/playbook-schedule.js";
import {
  RULE_CATEGORY,
  readRuleMetadata,
  type RuleMetadata,
  type RuleSeed,
} from "../rules/index.js";
import { createRuleGoverned } from "../rules/create.js";
import { LINK_ROLE } from "./playbook-automation-links.js";
import {
  readScheduleDriver,
  retireScheduleDriver,
  type ScheduleDriver,
} from "./retired-schedule.js";
import { linkRefsOf, resolveLinkedPlaybooks } from "./playbook-links.js";
import { updateRuleGoverned } from "../rules/update.js";
import { readRuleAutomationIds } from "../rules/lineage.js";
import {
  decideTemplateRule,
  ruleIsOff,
  ruleRunsAsCompiled,
  templateRuleHash,
  type TemplateRuleDecl,
} from "../rules/template-rules.js";

const logger = createLogger({ module: "playbook-activators" });

/** The `playbook_automations.role` an activator's automation is linked with. */
export const ACTIVATOR_ROLE = "activator" as const;

/** The seed namespace of one playbook's activator rules. */
export function activatorSeedTemplate(playbookId: string): string {
  return `playbook-activator:${playbookId}`;
}

/**
 * The seed namespace of one playbook's PROJECT and SESSION enablements
 * (`workers.enable`). A namespace of its own, so the space pass's
 * retire-what-is-undeclared sweep of `playbook-activator:<id>` can never
 * touch them.
 */
export function workerSeedTemplate(playbookId: string): string {
  return `playbook-worker:${playbookId}`;
}

/**
 * Would anything still START this playbook: does a rule of either of its seed
 * namespaces have an automation that is ACTIVE? (A switched-off extension
 * pauses those itself, so there is nothing for the reaction to do.)
 */
export async function hasActiveStart(playbookId: string): Promise<boolean> {
  const byTemplate = await rulesOfSeedTemplates([
    activatorSeedTemplate(playbookId),
    workerSeedTemplate(playbookId),
  ]);
  for (const rules of byTemplate.values()) {
    for (const rule of rules) {
      const ids = await readRuleAutomationIds(rule.id);
      if (ids.length === 0) continue;
      const [live] = await db
        .select({ id: automations.id })
        .from(automations)
        .where(
          and(inArray(automations.id, ids), eq(automations.status, "active"))
        )
        .limit(1);
      if (live) return true;
    }
  }
  return false;
}

/**
 * An enablement's seed key:
 *   project — `<activatorKey>@project:<id>[@track:<id>]`
 *   session — `<activatorKey>[@project:<id>[@track:<id>]]@session:<id>`: the
 *             session's filing at enable time (where its runs land and whose
 *             things it works over; none = the space), then the session.
 * The key is the whole record the activator pass recompiles from, so the
 * session's filing rides in it rather than being re-read on every pass.
 */
export function workerEnablementKey(input: {
  activatorKey: string;
  projectId?: string | null;
  trackId?: string | null;
  sessionId?: string | null;
}): string {
  if (!input.projectId && !input.sessionId) {
    throw new Error(
      "workerEnablementKey: an enablement is for a project or a session"
    );
  }
  const filing = input.projectId
    ? `@project:${input.projectId}${input.trackId ? `@track:${input.trackId}` : ""}`
    : "";
  return `${input.activatorKey}${filing}${
    input.sessionId ? `@session:${input.sessionId}` : ""
  }`;
}

/**
 * The inverse of {@link workerEnablementKey}. `projectId` is null only for a
 * session enablement whose session was unfiled (it works over the space);
 * `sessionId` is null for a project enablement. null for any other key.
 */
export function parseWorkerEnablementKey(key: string): {
  activatorKey: string;
  projectId: string | null;
  trackId: string | null;
  sessionId: string | null;
} | null {
  const s = /^(.*)@session:([^@]+)$/.exec(key);
  const head = s ? s[1]! : key;
  const sessionId = s ? s[2]! : null;
  const m = /^(.*)@project:([^@]+)(?:@track:([^@]+))?$/.exec(head);
  if (!m) {
    return sessionId && head
      ? { activatorKey: head, projectId: null, trackId: null, sessionId }
      : null;
  }
  return {
    activatorKey: m[1]!,
    projectId: m[2]!,
    trackId: m[3] ?? null,
    sessionId,
  };
}

/** The crons "How often?" builds: every day, or every week on one day. */
const CHOSEN_CLOCK_CRON = /^\d{1,2} \d{1,2} \* \* (\*|[0-6])$/;

/**
 * A clock a PERSON chose when enabling a playbook that works on no subject
 * (goals that run: "every Monday at 09:00", `howOftenEnable` with
 * `chosen: true`). Such a playbook declares no activators (they fire on a
 * subject kind's events), so its project enablement is the whole record: the
 * clock is its key (`schedule:<cron>`), the mode its compiled rule's
 * (`modeOfCompiledRule`). null for a playbook with a subject (only its
 * declared workers run), any other key, or a cron the rule grammar cannot
 * spell, or one that is not daily or weekly.
 */
export function chosenClockActivator(input: {
  profileSlug: string | null;
  activatorKey: string;
  mode: "run" | "propose";
}): PlaybookActivator | null {
  if (input.profileSlug) return null;
  if (!isScheduleActivatorKey(input.activatorKey)) return null;
  const cron = input.activatorKey.slice("schedule:".length);
  // Only what "How often?" offers: every day, or every week on one day.
  if (!CHOSEN_CLOCK_CRON.test(cron) || !isSentenceCron(cron)) return null;
  return { on: "schedule", cron, mode: input.mode };
}

/**
 * The mode a compiled worker rule runs in, read off its stored sentence: its
 * `playbook_run` node says `propose`, else it runs. A sentence that cannot be
 * read reads as `propose` (asking is the safe side).
 */
export function modeOfCompiledRule(meta: RuleMetadata): "run" | "propose" {
  const actions = (meta.sentence as { actions?: unknown } | undefined)?.actions;
  const config = Array.isArray(actions)
    ? (actions[0] as { config?: Record<string, unknown> } | undefined)?.config
    : undefined;
  if (!config) return "propose";
  return config[PLAYBOOK_RUN_MODE_KEY] === "propose" ? "propose" : "run";
}

/** Every rule of one seed namespace, with its parsed metadata. */
export async function rulesOfSeedTemplate(
  template: string
): Promise<Array<{ id: string; meta: RuleMetadata; userId?: string }>> {
  return (await rulesOfSeedTemplates([template])).get(template) ?? [];
}

/**
 * {@link rulesOfSeedTemplate} for MANY namespaces in one read (the worker
 * list reads two per playbook — backend F13). Every asked template is in the
 * result, `[]` when it has no rule.
 */
export async function rulesOfSeedTemplates(
  templates: readonly string[]
): Promise<
  Map<string, Array<{ id: string; meta: RuleMetadata; userId?: string }>>
> {
  const out = new Map<
    string,
    Array<{ id: string; meta: RuleMetadata; userId?: string }>
  >(templates.map((t) => [t, []]));
  if (templates.length === 0) return out;
  const rows = await db
    .select({
      id: skills.id,
      metadata: skills.metadata,
      userId: skills.userId,
    })
    .from(skills)
    .where(
      and(
        eq(skills.category, RULE_CATEGORY),
        inArray(
          drizzleSql<string>`${skills.metadata}->'rule'->'seed'->>'template'`,
          [...out.keys()]
        )
      )
    );
  for (const row of rows) {
    const meta = readRuleMetadata(row.metadata as Record<string, unknown>);
    // Re-checked on the parsed stamp: a row whose JSON matched but whose
    // stamp does not parse to an asked namespace is not ours to converge.
    const template = meta?.seed?.template;
    if (meta && template && out.has(template)) {
      out.get(template)!.push({ id: row.id, meta, userId: row.userId });
    }
  }
  return out;
}

export type ActivatorOutcomeStatus =
  | "created"
  | "updated"
  | "unchanged"
  | "kept"
  | "conflict"
  | "reactivated"
  | "offered"
  | "retired"
  /** The owner paused or deleted this rule; it is left as they left it. */
  | "owner_choice"
  /** A pod start would have created it or switched it on: it waits for a person. */
  | "held"
  | "denied"
  | "failed";

export interface ActivatorOutcome {
  key: string;
  status: ActivatorOutcomeStatus;
  ruleId?: string;
  proposalId?: string;
  reason?: string;
}

export interface ApplyPlaybookActivatorsResult {
  playbookId: string;
  /** `invalid` = the stored list did not parse; nothing was retired. */
  status: "applied" | "invalid" | "no_playbook" | "no_status_property";
  outcomes: ActivatorOutcome[];
}

/**
 * The rule declaration an activator compiles to. PURE — the intent prose and
 * the sentence are a function of the activator and the playbook, so the hash
 * (and therefore idempotence) is stable across passes.
 *
 * STAGE WORKERS (work model L4). EVERY compiled node carries a worker spec
 * (`PlaybookRunWorkerSpec`: size, status, threshold, backlog limit), so every
 * enablement — the space-wide one each install keeps included — runs behind
 * the worker floors: the approvals backlog, the stale-transition check and the
 * irreversible-send ceiling (D4). Until compile version 2
 * (`ACTIVATOR_COMPILE_VERSION`) a plain space-wide `created` /
 * `enters_status` activator compiled with NO spec; the version bump makes
 * each such untouched rule re-converge once. A per_moment worker's node runs
 * (`mode` omitted) and carries the declared mode as `writes`: "propose"
 * makes every agent write inside the batch a proposal. `manual` compiles NO
 * rule (it is a button over the enablement's filter).
 */
export function activatorRuleDecl(input: {
  activator: PlaybookActivator;
  playbookId: string;
  playbookName: string;
  /** null: the playbook works on no subject — only a chosen clock compiles. */
  profileSlug: string | null;
  statusProperty: string | null;
  /**
   * The subject profile as the pod knows it: a kind or a role, and the
   * property its declared lifecycle lives on (null = none declared). Decides
   * which event an `enters_status` follows — see `playbookActivatorSentence`.
   */
  subject: SubjectLifecycle;
  /**
   * A PROJECT or SESSION enablement (`workers.enable`): filing + the
   * project's set; a session's (`parentSessionId`) runs are its children. A
   * session enablement of an unfiled session has no project (the space's set).
   */
  scope?: {
    projectId: string | null;
    trackId?: string | null;
    parentSessionId?: string | null;
  };
  /**
   * A `run_ended` link's playbook, by the ref it was declared with
   * (`resolveLinkedPlaybooks`), and the rule's owner, whose own runs alone
   * fire it. A ref absent here names no playbook in the space yet: the link
   * does not compile.
   */
  linked?: ReadonlyMap<string, { id: string; name: string }>;
  ownerUserId?: string;
  /** The zone a `schedule` that names none is read in: its owner's. */
  defaultTimezone?: string;
  /**
   * The playbook's declared params: what an activator's `params` is checked
   * against. Left out = not checked (a pure caller with no playbook row).
   */
  declaredParams?: readonly PlaybookParam[];
}):
  | TemplateRuleDecl
  | { key: string; error: string }
  | { key: string; manual: true } {
  const { activator: a, playbookId, profileSlug, subject } = input;
  const key = activatorKey(a);
  if (a.on === "manual") return { key, manual: true };
  if (a.params && input.declaredParams) {
    const bad = checkActivatorParams(input.declaredParams, a.params);
    if (bad) return { key, error: `params: ${bad}` };
  }
  const params = a.params && Object.keys(a.params).length ? a.params : null;
  const clock =
    a.on === "schedule"
      ? {
          on: "schedule" as const,
          cron: a.cron ?? "",
          timezone: a.timezone ?? input.defaultTimezone ?? "UTC",
          ...(a.handToAgentId ? { handToAgentId: a.handToAgentId } : {}),
        }
      : null;
  if (!profileSlug) {
    // No subject: one run per tick over nothing — no worker spec (it names
    // the kind a set is read from). `propose` asks a person before each run;
    // an appointment opens a session that waits for them.
    if (!clock) {
      return {
        key,
        error:
          'a playbook with no subject runs only on a schedule: declare on: "schedule"',
      };
    }
    if (a.size === "per_thing") {
      return {
        key,
        error:
          "per_thing runs once per thing of the subject kind: set subjectProfile.profileSlug, or drop size",
      };
    }
    return {
      key,
      intent: `On schedule (${a.cron} ${clock.timezone}), ${modeVerb(a.mode)} "${input.playbookName}"${scopeWords(input.scope)}.`,
      sentence: playbookActivatorSentence({
        playbookId,
        profileSlug: "",
        mode: a.mode,
        ...scopeNode(input.scope),
        ...clock,
        ...(params ? { params } : {}),
      }),
    };
  }
  if (a.mode === "appointment") {
    return {
      key,
      error:
        "an appointment opens one session with no subject for a person: declare it on a playbook with no subject kind",
    };
  }
  const kind = resolveRecordKind(profileSlug).toLowerCase();
  const size = effectiveWorkerSize(a);
  const perMoment = size === "per_moment";
  const verb = a.mode === "propose" && !perMoment ? "propose running" : "run";
  const statuses = workerStatuses(a.status);
  const worker = {
    key,
    size,
    profileSlug,
    ...(a.status ? { status: a.status } : {}),
    ...(a.on === "count" && a.min !== undefined ? { minCount: a.min } : {}),
    ...(a.maxPendingApprovals !== undefined
      ? { maxPendingApprovals: a.maxPendingApprovals }
      : {}),
    ...(perMoment ? { writes: a.mode } : {}),
    // Omitted when undeclared, so every rule compiled before it is unchanged.
    ...(a.unless ? { unless: a.unless } : {}),
    ...(a.only ? { only: a.only } : {}),
    ...(a.record ? { record: a.record } : {}),
  };
  const common = {
    playbookId,
    profileSlug,
    // A batch RUNS; whether its writes propose rides on `worker.writes`.
    mode: perMoment ? ("run" as const) : (a.mode as "run" | "propose"),
    worker,
    ...scopeNode(input.scope),
    ...(params ? { params } : {}),
  };
  const where = scopeWords(input.scope);
  const batch = perMoment ? "on them" : "on it";
  const tail =
    perMoment && a.mode === "propose" ? ", proposing every change" : "";

  if (a.on === "run_ended") {
    if (input.scope) {
      return {
        key,
        error:
          "a link between playbooks runs space-wide: it is never enabled for a project, goal or session",
      };
    }
    const ref = a.playbook?.trim() ?? "";
    const after = input.linked?.get(ref);
    if (!input.ownerUserId) {
      return { key, error: "a link needs the owner whose runs it follows" };
    }
    if (!after) {
      return {
        key,
        error: `no playbook "${ref}" in this space for this link to follow: install or name it, and the link compiles on the next pass`,
      };
    }
    if (after.id === playbookId) {
      return { key, error: "a playbook cannot start when its own run ends" };
    }
    const end =
      a.outcome === "done"
        ? "is done"
        : a.outcome === "not_done"
          ? "ends not done"
          : "ends";
    return {
      key,
      intent: `When a run of "${after.name}" ${end}, ${verb} "${input.playbookName}" on its ${kind}.`,
      sentence: playbookActivatorSentence({
        ...common,
        on: "run_ended",
        afterPlaybookId: after.id,
        ownerUserId: input.ownerUserId,
        ...(a.outcome ? { outcome: a.outcome } : {}),
      }),
    };
  }

  if (clock) {
    const inStatus = statuses.length
      ? ` in ${statuses.map((st) => `"${st}"`).join(" or ")}`
      : "";
    const over = perMoment ? `${batch}: every ${kind}` : `on each ${kind}`;
    return {
      key,
      intent: `On schedule (${a.cron} ${clock.timezone}), ${verb} "${input.playbookName}" ${over}${inStatus}${where}${tail}.`,
      sentence: playbookActivatorSentence({ ...common, ...clock }),
    };
  }
  if (a.on === "enters_status" || a.on === "count") {
    // The declared lifecycle IS the status a process follows (work model L1):
    // a playbook that names none follows it.
    const statusProperty = input.statusProperty ?? subject.lifecycleProperty;
    if (!statusProperty || typeof a.status !== "string") {
      return {
        key,
        error: `an ${a.on} activator needs subjectProfile.statusProperty — the property whose value the subject enters`,
      };
    }
    const declared = subject.lifecycleProperty === statusProperty;
    if (!declared && subject.lifecycleProperty) {
      // arch F2: the profile DECLARES a lifecycle on another field. Following
      // this one would run a second status ladder beside the declared one —
      // the stage write refuses it the same way (NOT_THE_LIFECYCLE,
      // stage-subject-status.ts). A profile with no declared lifecycle keeps
      // the legacy property path below.
      return {
        key,
        error: `"${statusProperty}" is not the lifecycle of ${profileSlug} ("${subject.lifecycleProperty}" is) — point the playbook's statusProperty at "${subject.lifecycleProperty}" instead of running a second status ladder`,
      };
    }
    if (!declared && subject.profileKind === "role") {
      // A role's status lives on its facet; only the moveStatus door's
      // transition event reports it, and only for a DECLARED lifecycle. No
      // other event fires, so any compile would be a rule that never fires.
      return {
        key,
        error: `the role "${profileSlug}" has no declared lifecycle on "${statusProperty}" — declare it (lifecycle: { property: "${statusProperty}", options }) so its moves emit a transition this activator can follow`,
      };
    }
    return {
      key,
      intent:
        a.on === "count"
          ? `When ${a.min} or more ${kind}s are in "${a.status}"${where}, ${verb} "${input.playbookName}" ${batch}${tail}.`
          : `When a ${kind} enters "${a.status}"${where}, ${verb} "${input.playbookName}" ${batch}${tail}.`,
      sentence: playbookActivatorSentence({
        ...common,
        on: a.on,
        statusProperty,
        status: a.status,
        lifecycle: declared ? "declared" : "undeclared",
      }),
    };
  }
  // A ROLE is not created, it is ATTACHED (Kind + Facets): "a lead is
  // created" means a lead role landed on a person — the facet-attach event,
  // which fires whether the role came with a new entity or onto an existing
  // one. The entity-create event names the KIND and would never match.
  const role = subject.profileKind === "role";
  return {
    key,
    intent: role
      ? `When something becomes a ${kind}${where}, ${verb} "${input.playbookName}" ${batch}${tail}.`
      : `When a ${kind} is created${where}, ${verb} "${input.playbookName}" ${batch}${tail}.`,
    sentence: playbookActivatorSentence({
      ...common,
      on: "created",
      ...(role ? { profileKind: "role" as const } : {}),
    }),
  };
}

/** The verb of a run with no worker spec, in its mode. */
function modeVerb(mode: PlaybookActivator["mode"]): string {
  if (mode === "propose") return "propose running";
  if (mode === "appointment") return "open a session for";
  return "run";
}

/**
 * What an enablement's scope puts on the compiled node: its filing, and a
 * session's parent. Each key OMITTED when absent, so a project enablement
 * compiles byte-identical to before (its seed hash does not move).
 */
function scopeNode(scope?: {
  projectId: string | null;
  trackId?: string | null;
  parentSessionId?: string | null;
}): { projectId?: string; trackId?: string; parentSessionId?: string } {
  if (!scope) return {};
  return {
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.projectId && scope.trackId ? { trackId: scope.trackId } : {}),
    ...(scope.parentSessionId
      ? { parentSessionId: scope.parentSessionId }
      : {}),
  };
}

/** The scope in the rule's intent: "" for the space. */
function scopeWords(scope?: {
  projectId: string | null;
  parentSessionId?: string | null;
}): string {
  if (!scope) return "";
  return scope.parentSessionId ? " for this session" : " in this project";
}

// The ONE reader of a subject profile's kind/role and declared lifecycle
// lives in @synap/jobs (the process loader resolves a process's status
// property through it too: jobs cannot import api). Re-exported so the
// activators, the stage door and their mocks keep one name.
export { readSubjectProfile, type SubjectLifecycle };

/**
 * The activator COMPILER's version (backend-rules "version the coverage"). A
 * seed hash says "this rule is the compile of its declaration", but only as
 * the compiler of its day saw it: when the compiler starts writing something
 * new, an installed rule's stamp is still that older compile's. Each playbook
 * remembers the version its last converged pass compiled at
 * (`ActivatorMemory.compileVersion`); the boot pass converges every playbook
 * still behind, ONCE — through the same three-way as any pass, so an owner's
 * edit is kept, a pause left paused, a deletion not undone.
 *
 *   1 — before D4: a plain space-wide created / enters_status activator
 *       compiled with no worker spec (absent memory reads as 1);
 *   2 — every activator carries the worker spec (D4);
 *   3 — a schedule is read in its declared zone, else its owner's (was UTC).
 *
 * Bump it whenever `activatorRuleDecl` starts writing a different decl for an
 * unchanged declaration.
 */
export const ACTIVATOR_COMPILE_VERSION = 3;

/** One playbook's memory of the rules its activators produced (see header). */
interface ActivatorMemory {
  template: string;
  /**
   * `linkedPlaybookId`: the playbook a `run_ended` link resolved to when it
   * compiled, kept so a later playbook of the same name never retargets it.
   */
  rules: Record<
    string,
    { ruleId: string; retired?: true; linkedPlaybookId?: string }
  >;
  /** The compile version of the last pass that converged (absent = 1). */
  compileVersion?: number;
}

/** The `playbooks.metadata` key that holds {@link ActivatorMemory}. */
export const ACTIVATOR_MEMORY_KEY = "activatorRules" as const;

function readActivatorMemory(
  metadata: unknown,
  template: string
): ActivatorMemory {
  const raw = (metadata as Record<string, unknown> | null)?.[
    ACTIVATOR_MEMORY_KEY
  ] as
    | { template?: unknown; rules?: unknown; compileVersion?: unknown }
    | undefined;
  const rules: ActivatorMemory["rules"] = {};
  if (
    raw?.template === template &&
    raw.rules &&
    typeof raw.rules === "object"
  ) {
    for (const [k, v] of Object.entries(raw.rules as Record<string, unknown>)) {
      const r = v as {
        ruleId?: unknown;
        retired?: unknown;
        linkedPlaybookId?: unknown;
      } | null;
      if (typeof r?.ruleId === "string")
        rules[k] = {
          ruleId: r.ruleId,
          ...(r.retired === true ? { retired: true as const } : {}),
          ...(typeof r.linkedPlaybookId === "string"
            ? { linkedPlaybookId: r.linkedPlaybookId }
            : {}),
        };
    }
  }
  return {
    template,
    rules,
    ...(raw?.template === template &&
    typeof raw.compileVersion === "number" &&
    Number.isInteger(raw.compileVersion)
      ? { compileVersion: raw.compileVersion }
      : {}),
  };
}

/**
 * A template's update of the playbook, and an automation a person changed or
 * deleted: `keep` leaves it, `take` is their yes to the template's. One they
 * paused then moves to the template's and stays paused.
 */
export type TriggersOnUpdate = "keep" | "take";

/** Passes over one playbook, serialized in-process (see CONCURRENCY). */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Converge ONE playbook's activator rules to its declared `activators[]`.
 * Attribution: `userId` (+ `agentUserId` for an agent caller) — the caller of
 * the playbook write, exactly as the template-rule applier attributes.
 */
export async function applyPlaybookActivators(input: {
  playbookId: string;
  userId: string;
  agentUserId?: string | null;
  /** Whose the rules made here are, when not `userId`'s. */
  ownerUserId?: string;
  /**
   * A pod start, nobody accepting anything: a rule that is not there is not
   * created, one we retired is not switched back on, and one whose automation
   * a person changed or deleted is not recompiled ({@link ruleRunsAsCompiled}).
   */
  atStart?: boolean;
  /** Absent: a person's own save, or a pass with no template. */
  triggers?: TriggersOnUpdate;
  /**
   * ONLY retire the starts this playbook made, and only while its STORED
   * status is not `active` (read here, at run time: one re-activated since
   * does nothing). A non-active playbook declares no start, so the pass can
   * create, change or re-activate none. Used by
   * `builtin:left-playbook-retires-its-starts`, as the owner, no agent.
   */
  retireOnly?: boolean;
}): Promise<ApplyPlaybookActivatorsResult> {
  const prev = inFlight.get(input.playbookId) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(() => applyOnce(input));
  inFlight.set(input.playbookId, run);
  try {
    return await run;
  } finally {
    if (inFlight.get(input.playbookId) === run)
      inFlight.delete(input.playbookId);
  }
}

async function applyOnce(input: {
  playbookId: string;
  userId: string;
  agentUserId?: string | null;
  ownerUserId?: string;
  atStart?: boolean;
  triggers?: TriggersOnUpdate;
  retireOnly?: boolean;
}): Promise<ApplyPlaybookActivatorsResult> {
  const [pb] = await db
    .select({
      id: playbooks.id,
      name: playbooks.name,
      status: playbooks.status,
      workspaceId: playbooks.workspaceId,
      subjectProfile: playbooks.subjectProfile,
      metadata: playbooks.metadata,
      createdBy: playbooks.createdBy,
      schedule: playbooks.schedule,
      params: playbooks.params,
    })
    .from(playbooks)
    .where(eq(playbooks.id, input.playbookId))
    .limit(1);
  if (!pb) {
    return {
      playbookId: input.playbookId,
      status: "no_playbook",
      outcomes: [],
    };
  }
  // Retire only: a playbook live again before this ran keeps its starts.
  if (input.retireOnly && pb.status === "active") {
    return { playbookId: pb.id, status: "applied", outcomes: [] };
  }
  const stored = readPlaybookProcess(pb.subjectProfile);
  if (stored.activatorsInvalid) {
    logger.error(
      { playbookId: pb.id },
      "stored activators did not parse — no activator rule was created or retired"
    );
    return { playbookId: pb.id, status: "invalid", outcomes: [] };
  }
  const retired = await readRetiredSchedule(pb, stored, input.atStart);
  const process = retired?.process ?? stored;
  // ONLY A LIVE PLAYBOOK DECLARES (header).
  const declared = pb.status === "active" ? process.activators : [];

  const declaredParams = readPlaybookParams(pb.params);
  const template = activatorSeedTemplate(pb.id);
  const memory = readActivatorMemory(pb.metadata, template);
  const memoryBefore = JSON.stringify(memory);
  const agent = {
    ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
    ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
  };
  const scope = pb.workspaceId
    ? { kind: "workspace" as const, workspaceId: pb.workspaceId }
    : { kind: "pod" as const };

  // Every rule this playbook's activators ever produced (by seed namespace).
  const grouped = new Map<
    string,
    Array<{ id: string; meta: RuleMetadata; userId?: string }>
  >();
  for (const row of await rulesOfSeedTemplate(template)) {
    const list = grouped.get(row.meta.seed!.key) ?? [];
    list.push(row);
    grouped.set(row.meta.seed!.key, list);
  }
  // One row per key: the remembered one, else a live one, else the first.
  // Every OTHER live row of that key is a duplicate a race created — retired.
  const byKey = new Map<
    string,
    { id: string; meta: RuleMetadata; userId?: string }
  >();
  const duplicates: Array<{ key: string; id: string; meta: RuleMetadata }> = [];
  for (const [key, list] of grouped) {
    const primary =
      list.find((r) => r.id === memory.rules[key]?.ruleId) ??
      list.find((r) => !r.meta.draft) ??
      list[0]!;
    byKey.set(key, primary);
    for (const r of list) {
      if (r !== primary && !r.meta.draft) duplicates.push({ key, ...r });
    }
  }

  const outcomes: ActivatorOutcome[] = [];
  const declaredKeys = new Set<string>();
  /**
   * Rules that should be LIVE after this pass, each with the role its
   * automations are linked with (`link` for a `run_ended` link).
   */
  const liveRules = new Map<string, string>();
  // The playbooks this one's links follow: the one each link compiled to
  // before (pinned in the memory), else resolved in its space now.
  const pinOf = (a: PlaybookActivator) =>
    memory.rules[activatorKey(a)]?.linkedPlaybookId;
  const resolved = await resolveLinkedPlaybooks(
    [
      ...linkRefsOf(declared),
      ...declared.flatMap((a) =>
        a.on === "run_ended" && pinOf(a) ? [pinOf(a)!] : []
      ),
    ],
    pb.workspaceId
  );
  const linkedOf = (a: PlaybookActivator) => {
    const ref = a.playbook?.trim() ?? "";
    // A pin is kept even when its playbook is gone: the link then stops
    // (refused by name) rather than follow another playbook of that name.
    const pin = pinOf(a);
    const hit = pin ? resolved.get(pin) : resolved.get(ref);
    return new Map(hit ? [[ref, hit]] : []);
  };

  // Every activator needs it: `enters_status` for where the status lives,
  // `created` because a ROLE is never created — it is attached.
  const subject =
    process.profileSlug && declared.length > 0
      ? await readSubjectProfile(process.profileSlug, pb.workspaceId)
      : { profileKind: "kind" as const, lifecycleProperty: null };
  /**
   * On a template's update, the switched-off rule this activator replaces: it
   * moves to the new trigger, still off, so one paused schedule stays one.
   */
  const nextKeys = new Set(declared.map(activatorKey));
  const offRuleFor = async (activator: PlaybookActivator) => {
    if (
      input.atStart ||
      !(input.triggers === "take" || (input.triggers && activator.startsPaused))
    )
      return null;
    for (const [key, found] of byKey) {
      if (nextKeys.has(key) || key.split(":")[0] !== activator.on) continue;
      const known = memory.rules[key];
      if (known?.ruleId === found.id && known.retired) continue;
      if (!(await ruleIsOff(found.id, found.meta))) continue;
      byKey.delete(key);
      return found;
    }
    return null;
  };
  const defaultTimezone = declared.some((a) => a.on === "schedule")
    ? await personTimeZone(db, pb.createdBy)
    : undefined;
  for (const activator of declared) {
    const built = activatorRuleDecl({
      activator,
      playbookId: pb.id,
      playbookName: pb.name,
      profileSlug: process.profileSlug,
      statusProperty: process.statusProperty,
      subject,
      defaultTimezone,
      declaredParams,
      ...(activator.on === "run_ended"
        ? {
            linked: linkedOf(activator),
            ownerUserId:
              byKey.get(activatorKey(activator))?.userId ?? input.userId,
          }
        : {}),
    });
    const role = activator.on === "run_ended" ? LINK_ROLE : ACTIVATOR_ROLE;
    declaredKeys.add(built.key);
    if ("error" in built) {
      outcomes.push({ key: built.key, status: "denied", reason: built.error });
      continue;
    }
    if ("manual" in built) {
      // A button, not a trigger: nothing to compile (header).
      outcomes.push({
        key: built.key,
        status: "unchanged",
        reason: "manual — runs from its button, compiles no rule",
      });
      continue;
    }
    const decl = built;
    const seed: RuleSeed = {
      template,
      key: decl.key,
      hash: templateRuleHash(decl),
    };
    const remembered = memory.rules[decl.key];
    try {
      const found = byKey.get(decl.key) ?? null;
      if (found) {
        const toggled =
          retired?.toggle?.key === decl.key ? retired.toggle : null;
        if (found.meta.draft) {
          if (
            !(remembered?.ruleId === found.id && remembered.retired) &&
            !toggled?.live
          ) {
            // A draft this module did not retire: the owner paused it.
            memory.rules[decl.key] = { ruleId: found.id };
            outcomes.push({
              key: decl.key,
              status: "owner_choice",
              ruleId: found.id,
              reason: "paused by its owner — left paused",
            });
            continue;
          }
          if (input.atStart) {
            outcomes.push(heldAtStart(decl.key, found.id));
            continue;
          }
          // Retired by this module and declared again, or switched on by its
          // schedule (`enabled: true`) → re-activate (recompiles).
          const r = await updateRuleGoverned({
            userId: input.userId,
            ...agent,
            ruleId: found.id,
            workspaceId: pb.workspaceId,
            intent: decl.intent,
            scope: found.meta.scope,
            sentence: decl.sentence,
            draft: false,
            seed,
            auditSource: "playbook-activator",
          });
          outcomes.push(updateOutcome(decl.key, found.id, r, "reactivated"));
          if (r.status === "updated") {
            liveRules.set(found.id, role);
            memory.rules[decl.key] = { ruleId: found.id };
          }
          continue;
        }
        memory.rules[decl.key] = { ruleId: found.id };
        if (toggled && !toggled.live) {
          // Switched off by its schedule (`enabled: false`): the person's
          // pause, kept by every later pass.
          const r = await updateRuleGoverned({
            userId: input.userId,
            ...agent,
            ruleId: found.id,
            workspaceId: pb.workspaceId,
            intent: found.meta.intent,
            scope: found.meta.scope,
            draft: true,
            auditSource: "playbook-activator",
          });
          outcomes.push(updateOutcome(decl.key, found.id, r, "owner_choice"));
          continue;
        }
        const d = decideTemplateRule({
          decl,
          stored: found.meta,
          ref: null,
          refRowExists: false,
        });
        if (
          d.action === "update" &&
          (input.atStart || input.triggers === "keep") &&
          !(await ruleRunsAsCompiled(found.id, found.meta))
        ) {
          outcomes.push(
            input.atStart
              ? heldAtStart(decl.key, found.id)
              : theirsKept(decl.key, found.id)
          );
        } else if (d.action === "update") {
          const r = await updateRuleGoverned({
            userId: input.userId,
            ...agent,
            ruleId: found.id,
            workspaceId: pb.workspaceId,
            intent: decl.intent,
            scope: found.meta.scope,
            sentence: decl.sentence,
            // Their yes changes what it says, never whether it runs.
            ...(input.triggers === "take" &&
            (await ruleIsOff(found.id, found.meta))
              ? { draft: true }
              : {}),
            seed,
            auditSource: "playbook-activator",
          });
          outcomes.push(updateOutcome(decl.key, found.id, r, "updated"));
        } else {
          outcomes.push({
            key: decl.key,
            status:
              d.action === "none" ? toOutcomeStatus(d.status) : "unchanged",
            ruleId: found.id,
          });
        }
        liveRules.set(found.id, role);
        continue;
      }

      const off = await offRuleFor(activator);
      if (off) {
        const r = await updateRuleGoverned({
          userId: input.userId,
          ...agent,
          ruleId: off.id,
          workspaceId: pb.workspaceId,
          intent: decl.intent,
          scope: off.meta.scope,
          sentence: decl.sentence,
          draft: true,
          seed,
          auditSource: "playbook-activator",
        });
        outcomes.push(updateOutcome(decl.key, off.id, r, "owner_choice"));
        if (r.status === "updated") memory.rules[decl.key] = { ruleId: off.id };
        continue;
      }

      if (remembered && input.triggers !== "take") {
        // This key produced a rule that is gone: its owner deleted it.
        outcomes.push({
          key: decl.key,
          status: "owner_choice",
          ruleId: remembered.ruleId,
          reason: "deleted by its owner — not recreated",
        });
        continue;
      }

      if (input.atStart) {
        outcomes.push(heldAtStart(decl.key));
        continue;
      }

      const offer = await priorOffer(template, decl.key);
      if (offer) {
        outcomes.push({
          key: decl.key,
          status: "offered",
          proposalId: offer.id,
          reason:
            offer.status === "pending"
              ? "already waiting for review"
              : "declined earlier — not re-offered",
        });
        continue;
      }

      const r = await createRuleGoverned({
        userId: input.userId,
        ...agent,
        workspaceId: pb.workspaceId,
        intent: decl.intent,
        scope,
        sentence: decl.sentence,
        seed,
        auditSource: "playbook-activator",
        // Born paused: remembered as not retired by us, so every later pass
        // reads it as the owner's pause until the person turns it on.
        ...(activator.startsPaused ? { draft: true } : {}),
      });
      if (r.status === "created") {
        outcomes.push({ key: decl.key, status: "created", ruleId: r.ruleId });
        if (!activator.startsPaused) liveRules.set(r.ruleId, role);
        memory.rules[decl.key] = { ruleId: r.ruleId };
      } else if (r.status === "proposed") {
        outcomes.push({
          key: decl.key,
          status: "offered",
          proposalId: r.proposalId,
        });
      } else {
        outcomes.push({ key: decl.key, status: "denied", reason: r.reason });
      }
    } catch (err) {
      outcomes.push({
        key: decl.key,
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // A link that is live remembers the playbook it follows (see the memory).
  for (const a of declared) {
    if (a.on !== "run_ended") continue;
    const entry = memory.rules[activatorKey(a)];
    const hit = linkedOf(a).values().next().value;
    if (entry && !entry.retired && hit) entry.linkedPlaybookId = hit.id;
  }

  // A KEY acting for a person (a connected app with `playbook.update`, no
  // `rule.update`) is stopped only at rung 0 (the key's grant) when it archives
  // a playbook or removes one of its starts: the right to change the playbook
  // is enough there. Only ever with `draft: true`. It does not lift an AGENT's
  // own limits: an agent's archive is retired by the reaction
  // (`builtin:left-playbook-retires-its-starts`). A pod-wide playbook names no
  // space, so no named permission.
  const asPlaybookChange = pb.workspaceId
    ? {
        grantNamedPermission: {
          subject: "playbook",
          action: "update",
          workspaceId: pb.workspaceId,
        },
      }
    : {};

  // ── Retire what is no longer declared (and duplicate rows of one key) ─────
  const toRetire = [
    ...[...byKey]
      .filter(([key, found]) => !declaredKeys.has(key) && !found.meta.draft)
      .map(([key, found]) => ({ key, ...found, duplicate: false })),
    ...duplicates.map((d) => ({ ...d, duplicate: true })),
  ];
  for (const found of toRetire) {
    const key = found.key;
    try {
      const r = await updateRuleGoverned({
        userId: input.userId,
        ...agent,
        ruleId: found.id,
        workspaceId: pb.workspaceId,
        intent: found.meta.intent,
        scope: found.meta.scope,
        draft: true,
        auditSource: "playbook-activator",
        ...asPlaybookChange,
      });
      outcomes.push(updateOutcome(key, found.id, r, "retired"));
      if (r.status === "updated" && !found.duplicate) {
        memory.rules[key] = { ruleId: found.id, retired: true };
      }
    } catch (err) {
      outcomes.push({
        key,
        status: "failed",
        ruleId: found.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // ── PROJECT and SESSION enablements (`workers.enable`, own namespace) ────
  // Each follows its declared activator: recompiled when the declaration
  // moves, retired (by us, remembered) when it is no longer declared or the
  // playbook is not live, re-activated when declared again. One a PERSON
  // disabled (a draft we did not retire) stays off. Never created here —
  // enabling is the person's act, through `workers.enable`.
  const workerRows = await rulesOfSeedTemplate(workerSeedTemplate(pb.id));
  for (const row of workerRows) {
    const key = row.meta.seed!.key;
    try {
      const parsed = parseWorkerEnablementKey(key);
      // A declared worker, or (a live playbook with no subject) the clock a
      // person chose for it, kept in the mode it was enabled in.
      const activator = parsed
        ? (declared.find((a) => activatorKey(a) === parsed.activatorKey) ??
          (pb.status === "active"
            ? chosenClockActivator({
                profileSlug: process.profileSlug,
                activatorKey: parsed.activatorKey,
                mode: modeOfCompiledRule(row.meta),
              })
            : null))
        : undefined;
      const built =
        parsed && activator
          ? activatorRuleDecl({
              activator,
              playbookId: pb.id,
              playbookName: pb.name,
              profileSlug: process.profileSlug,
              statusProperty: process.statusProperty,
              subject,
              declaredParams,
              defaultTimezone: await personTimeZone(db, pb.createdBy),
              scope: {
                projectId: parsed.projectId,
                trackId: parsed.trackId,
                parentSessionId: parsed.sessionId,
              },
            })
          : null;
      const remembered = memory.rules[key];
      if (!built || "error" in built || "manual" in built) {
        if (!row.meta.draft) {
          const r = await updateRuleGoverned({
            userId: input.userId,
            ...agent,
            ruleId: row.id,
            workspaceId: pb.workspaceId,
            intent: row.meta.intent,
            scope: row.meta.scope,
            draft: true,
            auditSource: "playbook-activator",
            ...asPlaybookChange,
          });
          outcomes.push(updateOutcome(key, row.id, r, "retired"));
          if (r.status === "updated")
            memory.rules[key] = { ruleId: row.id, retired: true };
        }
        continue;
      }
      const seed: RuleSeed = {
        template: workerSeedTemplate(pb.id),
        key,
        hash: templateRuleHash(built),
      };
      if (row.meta.draft) {
        if (!(remembered?.ruleId === row.id && remembered.retired)) {
          outcomes.push({
            key,
            status: "owner_choice",
            ruleId: row.id,
            reason: "disabled by a person — left off",
          });
          continue;
        }
        if (input.atStart) {
          outcomes.push(heldAtStart(key, row.id));
          continue;
        }
        const r = await updateRuleGoverned({
          userId: input.userId,
          ...agent,
          ruleId: row.id,
          workspaceId: pb.workspaceId,
          intent: built.intent,
          scope: row.meta.scope,
          sentence: built.sentence,
          draft: false,
          seed,
          auditSource: "playbook-activator",
        });
        outcomes.push(updateOutcome(key, row.id, r, "reactivated"));
        if (r.status === "updated") {
          liveRules.set(row.id, ACTIVATOR_ROLE);
          delete memory.rules[key];
        }
        continue;
      }
      const d = decideTemplateRule({
        decl: built,
        stored: row.meta,
        ref: null,
        refRowExists: false,
      });
      if (
        d.action === "update" &&
        (input.atStart || input.triggers === "keep") &&
        !(await ruleRunsAsCompiled(row.id, row.meta))
      ) {
        outcomes.push(
          input.atStart ? heldAtStart(key, row.id) : theirsKept(key, row.id)
        );
      } else if (d.action === "update") {
        const r = await updateRuleGoverned({
          userId: input.userId,
          ...agent,
          ruleId: row.id,
          workspaceId: pb.workspaceId,
          intent: built.intent,
          scope: row.meta.scope,
          sentence: built.sentence,
          seed,
          auditSource: "playbook-activator",
        });
        outcomes.push(updateOutcome(key, row.id, r, "updated"));
      } else {
        outcomes.push({
          key,
          status: d.action === "none" ? toOutcomeStatus(d.status) : "unchanged",
          ruleId: row.id,
        });
      }
      liveRules.set(row.id, ACTIVATOR_ROLE);
    } catch (err) {
      outcomes.push({
        key,
        status: "failed",
        ruleId: row.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // A key neither declared nor backed by a rule is forgotten (re-declaring it
  // later creates afresh); an undeclared key whose rule the OWNER paused keeps
  // no claim either.
  for (const key of Object.keys(memory.rules)) {
    if (declaredKeys.has(key)) continue;
    if (parseWorkerEnablementKey(key)) {
      // A project / session enablement's memory lives while its rule does.
      if (!workerRows.some((r) => r.id === memory.rules[key]!.ruleId))
        delete memory.rules[key];
      continue;
    }
    const row = byKey.get(key);
    if (!row || memory.rules[key]!.retired !== true) delete memory.rules[key];
  }

  await syncActivatorLinks(pb.id, liveRules);
  if (retired) await settleRetiredSchedule(pb, retired, outcomes);

  // The compile version is a marker: stamped only by a pass where every
  // declared activator converged. A failed or refused one is retried at the
  // next boot (an unchanged decl writes nothing, so a retry costs a read).
  if (!outcomes.some((o) => o.status === "failed" || o.status === "denied")) {
    memory.compileVersion = ACTIVATOR_COMPILE_VERSION;
  }
  if (JSON.stringify(memory) !== memoryBefore) {
    await db
      .update(playbooks)
      .set({
        metadata: drizzleSql`jsonb_set(COALESCE(${playbooks.metadata}, '{}'::jsonb), ${`{${ACTIVATOR_MEMORY_KEY}}`}::text[], ${JSON.stringify(memory)}::jsonb, true)`,
      })
      .where(eq(playbooks.id, pb.id));
  }

  const bad = outcomes.filter(
    (o) => o.status === "failed" || o.status === "denied"
  );
  if (bad.length > 0) {
    logger.warn(
      { playbookId: pb.id, outcomes: bad },
      "some activators did not compile into a rule"
    );
  }
  return { playbookId: pb.id, status: "applied", outcomes };
}

/** How each sentence about a trigger an edit did not reach starts. */
export const TRIGGER_NOT_CHANGED = "A trigger of this playbook was not changed";

/** The triggers a pass left as they were though the playbook moved, in words. */
function triggersNotChanged(outcomes: readonly ActivatorOutcome[]): string[] {
  return outcomes.flatMap((o) =>
    // A refusal's own words; an error's text stays in the log.
    o.status === "failed" || /Failed query:/.test(o.reason ?? "")
      ? [
          `${TRIGGER_NOT_CHANGED}, so it works as before: its rule could not be written.`,
        ]
      : o.status === "denied"
        ? [`${TRIGGER_NOT_CHANGED}, so it works as before: ${o.reason}`]
        : o.status === "conflict"
          ? [
              `${TRIGGER_NOT_CHANGED}, so it works as before: its rule was edited by hand.`,
            ]
          : []
  );
}

/**
 * The ONE non-fatal wrapper every caller uses (playbooks create / update /
 * archive, the installed-playbook reconcile): the playbook write already
 * committed, so a pass that throws is logged and retried by the next write or
 * boot — never allowed to fail the write that declared the activators. Answers
 * what it left as it was, for the write to say.
 */
export async function convergePlaybookActivatorsSafely(input: {
  playbookId: string;
  userId: string;
  agentUserId?: string | null;
  ownerUserId?: string;
  atStart?: boolean;
  triggers?: TriggersOnUpdate;
}): Promise<string[]> {
  try {
    return triggersNotChanged((await applyPlaybookActivators(input)).outcomes);
  } catch (err) {
    logger.error(
      { err, playbookId: input.playbookId },
      "playbook activators did not converge — the next write or boot reconcile retries"
    );
    return [
      `${TRIGGER_NOT_CHANGED}, so it works as before: its rules could not be read or written.`,
    ];
  }
}

/**
 * BOOT: converge every live playbook that declares activators and is either
 *   - compiled at an older `ACTIVATOR_COMPILE_VERSION` (its memory says so,
 *     or has none) — the once-per-version re-convergence (D4), or
 *   - declares an `enters_status` activator — the recompile of rules whose
 *     subject profile has since declared (or retired) its lifecycle, or
 *   - declares a `run_ended` link — the playbook it follows may have been
 *     installed (or renamed) since its last pass.
 *
 * Not a conversion op: the recompile IS the activator convergence above —
 * the governed rule door, the three-way seed stamp (an owner-edited rule is
 * KEPT, never rewritten), the owner's pause and delete respected. A raw SQL
 * rewrite of `trigger_config` would bypass all three. It never starts anything
 * (`atStart`): a rule that is not there yet, or that was switched off, waits
 * for a person's save or accepted update. Template-installed
 * playbooks already reach this pass on every boot (the installed-playbook
 * reconcile); this covers pod-local ones (`synap_create_playbook`), which
 * otherwise converge only on their next write. Idempotent: an unchanged decl
 * writes nothing, and a converged playbook stamps the version so the next
 * boot skips it. Attributed like the template reconcile: the space owner, or
 * the playbook's creator for a pod-wide one.
 */
export async function convergeActivatorsAtBoot(): Promise<{
  playbooks: number;
  failed: number;
}> {
  const rows = await db
    .select({
      id: playbooks.id,
      createdBy: playbooks.createdBy,
      ownerId: workspaces.ownerId,
    })
    .from(playbooks)
    .leftJoin(workspaces, eq(workspaces.id, playbooks.workspaceId))
    .where(
      or(
        // A retired schedule is folded into an activator (any status).
        isNotNull(playbooks.schedule),
        and(
          eq(playbooks.status, "active"),
          drizzleSql`jsonb_array_length(coalesce(${playbooks.subjectProfile}->'activators', '[]'::jsonb)) > 0`,
          drizzleSql`(
            ${playbooks.subjectProfile}->'activators' @> '[{"on":"enters_status"}]'::jsonb
            OR ${playbooks.subjectProfile}->'activators' @> '[{"on":"run_ended"}]'::jsonb
            OR coalesce((${playbooks.metadata}->${ACTIVATOR_MEMORY_KEY}->>'compileVersion')::int, 1) < ${ACTIVATOR_COMPILE_VERSION}
          )`
        )
      )
    );
  let failed = 0;
  for (const row of rows) {
    const userId = row.ownerId ?? row.createdBy;
    try {
      await applyPlaybookActivators({
        playbookId: row.id,
        userId,
        atStart: true,
      });
    } catch (err) {
      failed++;
      logger.error(
        { err, playbookId: row.id },
        "activators did not converge at boot — the next write or boot retries"
      );
    }
  }
  return { playbooks: rows.length, failed };
}

/** A playbook's retired `schedule`, read before its activators compile. */
interface RetiredSchedule {
  /** The process to compile: the folded activator appended when new. */
  process: PlaybookProcess;
  driver: ScheduleDriver | null;
  activator: PlaybookActivator;
  /** Not declared yet: settling stores it. */
  appended: boolean;
  /** Declared already: the schedule's `enabled` switches its rule. */
  toggle: { key: string; live: boolean } | null;
}

/**
 * A playbook still carrying the retired `schedule` column. The schedule
 * becomes a `schedule` activator compiled with the others; only once its rule
 * is live does {@link settleRetiredSchedule} pause the cron automation that
 * drove it and clear the column, so a compile that fails leaves the old
 * automation firing and the next pass tries again. A schedule no activator
 * can say (`scheduleActivatorOf`) is left as it was while the playbook
 * declares no schedule of its own: its automation fires while the playbook
 * is live, is paused when it is not, and resumes when it is live again.
 */
async function readRetiredSchedule(
  pb: { id: string; status: string; schedule: unknown },
  process: PlaybookProcess,
  atStart?: boolean
): Promise<RetiredSchedule | null> {
  if (pb.schedule === null || pb.schedule === undefined) return null;
  const driver = await readScheduleDriver(db, pb.id);
  const folded = scheduleActivatorOf(
    pb.schedule,
    process.profileSlug,
    !driver || driver.status === "active"
  );
  if (!folded) return null;
  if ("error" in folded) {
    if (!process.activators.some((a) => a.on === "schedule")) {
      logger.warn(
        { playbookId: pb.id, reason: folded.error },
        "retired schedule cannot become an activator — it fires only while the playbook is live"
      );
      if (driver) {
        await followPlaybookLiveness(driver, pb.status === "active", atStart);
      }
    }
    return null;
  }
  const key = activatorKey(folded.activator);
  const appended = !process.activators.some((a) => activatorKey(a) === key);
  return {
    process: appended
      ? { ...process, activators: [...process.activators, folded.activator] }
      : process,
    driver,
    activator: folded.activator,
    appended,
    toggle: appended
      ? null
      : { key, live: folded.activator.startsPaused !== true },
  };
}

/** The outcomes that leave the folded activator's rule as it should be. */
const SETTLED_OUTCOMES: ReadonlySet<ActivatorOutcomeStatus> = new Set([
  "created",
  "updated",
  "unchanged",
  "kept",
  "reactivated",
  "owner_choice",
]);

/**
 * The second half of the fold: once the activator's rule settled (or the
 * playbook is not live, so nothing should fire), pause and unlink the old
 * automation, store the activator and clear the column, in one transaction.
 */
async function settleRetiredSchedule(
  pb: { id: string; status: string; subjectProfile: unknown },
  retired: RetiredSchedule,
  outcomes: readonly ActivatorOutcome[]
): Promise<void> {
  const key = activatorKey(retired.activator);
  const outcome = outcomes.find((o) => o.key === key);
  if (
    pb.status === "active" &&
    !(outcome && SETTLED_OUTCOMES.has(outcome.status))
  ) {
    logger.warn(
      { playbookId: pb.id, key, outcome },
      "retired schedule kept: its activator's rule is not live yet — the next pass folds it"
    );
    return;
  }
  await db.transaction(async (tx) => {
    if (retired.driver) await retireScheduleDriver(tx, retired.driver, pb.id);
    await tx
      .update(playbooks)
      .set({
        schedule: null,
        ...(retired.appended
          ? {
              subjectProfile: {
                ...((pb.subjectProfile as Record<string, unknown> | null) ??
                  {}),
                activators: retired.process.activators,
              },
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(playbooks.id, pb.id));
  });
}

/**
 * An unfoldable schedule's automation follows its playbook: paused (and
 * marked) when the playbook is not live, resumed when it is live again — only
 * one this pass paused, never one a person paused.
 *
 * NEVER resumed at a pod start. Any status move clears the mark
 * (`setAutomationStatus`), a person pausing what we had paused included, but
 * one written before that did cannot prove the pause is still ours: a person's
 * switch by hand used to leave it. A resume a failed pass still owes waits for
 * a save that changes the playbook's name or status or sends its process
 * (`playbooks.update` runs this pass only then), or for the person to switch
 * the automation on.
 */
async function followPlaybookLiveness(
  driver: ScheduleDriver,
  live: boolean,
  atStart?: boolean
): Promise<void> {
  const meta = driver.metadata ?? {};
  if (!live && driver.status === "active") {
    await setAutomationStatus(db, {
      id: driver.id,
      from: "active",
      to: "paused",
      pausedWithPlaybook: true,
      set: { nextRunAt: null },
    });
  } else if (
    live &&
    driver.status === "paused" &&
    meta[PAUSED_WITH_PLAYBOOK] === true
  ) {
    if (atStart) {
      logger.warn(
        { automationId: driver.id },
        "a paused schedule stays paused at a pod start — changing its playbook's name or status, sending its process, or switching the automation on resumes it"
      );
      return;
    }
    await setAutomationStatus(db, {
      id: driver.id,
      from: "paused",
      to: "active",
      set: { nextRunAt: nextCronRunAtFor(driver.triggerConfig, new Date()) },
    });
  }
}

function heldAtStart(key: string, ruleId?: string): ActivatorOutcome {
  return {
    key,
    status: "held",
    ...(ruleId ? { ruleId } : {}),
    reason: "a pod start never starts or takes back an automation",
  };
}

/** Its automation is the person's now: the template's words do not reach it. */
function theirsKept(key: string, ruleId: string): ActivatorOutcome {
  return {
    key,
    status: "owner_choice",
    ruleId,
    reason:
      "its automation was changed or deleted by its owner — left as it is",
  };
}

function toOutcomeStatus(s: string): ActivatorOutcomeStatus {
  return s === "unchanged" || s === "kept" || s === "conflict"
    ? s
    : "unchanged";
}

function updateOutcome(
  key: string,
  ruleId: string,
  r: Awaited<ReturnType<typeof updateRuleGoverned>>,
  ok: ActivatorOutcomeStatus
): ActivatorOutcome {
  if (r.status === "updated") return { key, status: ok, ruleId };
  if (r.status === "proposed")
    return { key, status: "offered", ruleId, proposalId: r.proposalId };
  return {
    key,
    status: "denied",
    ruleId,
    reason: "reason" in r ? r.reason : r.status,
  };
}

/** A pending or declined `rule/create` proposal already carrying this seed. */
async function priorOffer(
  template: string,
  key: string
): Promise<{ id: string; status: string } | null> {
  const [row] = await db
    .select({ id: proposals.id, status: proposals.status })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, "rule"),
        inArray(proposals.status, ["pending", "rejected"]),
        drizzleSql`coalesce(${proposals.data}->'seed', ${proposals.data}->'data'->'seed') @> ${JSON.stringify({ template, key })}::jsonb`
      )
    )
    .limit(1);
  return row ?? null;
}

/**
 * The automations of the LIVE activator rules are linked with their role
 * (`activator`, or `link` for a `run_ended` link); every other `activator` or
 * `link` row of this playbook is removed (a retired rule's archived
 * automation, a rule since deleted by its owner). A rule's automations are
 * read through the ONE lineage reader (`readRuleAutomationIds`, the
 * `skill --activates--> automation` edge).
 */
async function syncActivatorLinks(
  playbookId: string,
  liveRules: ReadonlyMap<string, string>
): Promise<void> {
  const live = new Map<string, string>();
  for (const [id, role] of liveRules) {
    for (const a of await readRuleAutomationIds(id)) {
      if (!live.has(a)) live.set(a, role);
    }
  }
  for (const [automationId, role] of live) {
    await db
      .insert(playbookAutomations)
      .values({ playbookId, automationId, role })
      .onConflictDoUpdate({
        target: [
          playbookAutomations.playbookId,
          playbookAutomations.automationId,
        ],
        set: { role, updatedAt: new Date() },
      });
  }
  await db
    .delete(playbookAutomations)
    .where(
      and(
        eq(playbookAutomations.playbookId, playbookId),
        inArray(playbookAutomations.role, [ACTIVATOR_ROLE, LINK_ROLE]),
        ...(live.size > 0
          ? [notInArray(playbookAutomations.automationId, [...live.keys()])]
          : [])
      )
    );
}
