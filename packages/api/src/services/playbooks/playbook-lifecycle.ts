/**
 * Playbook lifecycle — instantiate (config → runtime) and promote (runtime → config).
 *
 * - instantiateSession: turn a Playbook (template) into a runtime focus_session.
 *   Resolves the goalTemplate against caller params, copies expectedOutputs, and
 *   writes the `session → instantiated_from → playbook` edge.
 *
 *   TITLE vs PROMPT (they are two different strings and always were).
 *   `focus_sessions.goal` is read as a TITLE by essentially every consumer —
 *   the runs list (`services/runs/index.ts` → `flowName`), the unblock reactor
 *   (`notifications/session-unblock-reactor.ts` → `title`), diagnose
 *   (`resolve-object-kind.ts` → `displayName`), the channel namer
 *   (`ensure-session-channel.ts`), spawn-project (→ `project.name`) and the
 *   workflow place. Exactly ONE consumer read it as an INSTRUCTION: the
 *   executor dispatch in `run-playbook.ts`, which handed the rendered
 *   `goalTemplate` to the agent as its kickoff prompt. Because both roles were
 *   served by one column, every run row in every list rendered as a paragraph
 *   ("You are the CRM hygiene maintenance agent, running unattended…").
 *   Automation runs never had the problem: `automation-executor.ts` passes
 *   `automation.name` to `openRunSession`.
 *
 *   So the two strings are now stored separately:
 *     - `goal`             = the run's TITLE — `<playbook name>`, plus
 *                            ` for <subject entity title>` when a subject is
 *                            bound (`buildRunSessionTitle`).
 *     - `metadata.prompt`  = the RENDERED goalTemplate, i.e. the agent's
 *                            instruction (`RUN_PROMPT_METADATA_KEY`). Read it
 *                            with `runPromptFor(session)`, which falls back to
 *                            `goal` so sessions created before this change
 *                            still dispatch their paragraph as the prompt. The channel is left
 *   null (wired on run start by the executor, P3), matching focus_sessions
 *   semantics. The run's granted capabilities are read from the playbook's
 *   `grants` links at run time — not copied here.
 * - promoteSessionToPlaybook: snapshot a validated session into a reusable
 *   Playbook. Captures goal + expectedOutputs, declares in its ONE `tools` list
 *   what the session's work had (the origin playbook's tools, the capabilities
 *   the session USED by name, and the core's write tools: the promoted playbook
 *   is short-class, whose floor is reads only), keeps the used capabilities as
 *   `grants` links for governance, and writes the `session → promoted_to →
 *   playbook` lineage edge.
 *
 * GOVERNANCE: these are pure domain operations — the caller (tRPC router / Hub
 * REST) MUST run `checkPermissionOrPropose` before invoking them. The link
 * writes here are side effects of an already-gated mutation, so they ride the
 * parent's approval (the bare links-service write path stays caller-gated).
 *
 * Part of the Playbooks & Capability Substrate
 * (team/platform/playbooks-capability-substrate.mdx).
 */

import { TRPCError } from "@trpc/server";
import { START_STANDING_META_KEY } from "../focus-sessions/session-metadata.js";
import { dispatchOwed, type OweExecutor, type OwedEvent } from "@synap/events";
import {
  askerOnSlot,
  newlyAskedSlots,
  oweSlotsAsked,
  stampPlaybookAsks,
} from "../focus-sessions/slot-asked-event.js";
import {
  getDb,
  isUsableInSpace,
  usableInSpaceWhere,
  notUsableInSpaceReason,
  eq,
  and,
  isNull,
  ne,
  asc,
  drizzleSql,
  entities,
  focusSessions,
  inArray,
  isUniqueViolation,
  playbooks,
  skills,
  tools,
  insertFocusSessionRow,
  ownerAndActor,
} from "@synap/database";
import type { Playbook, FocusSession } from "@synap/database/schema";
import {
  buildDerivedSessionTitle,
  resolveSessionTitle,
  type SessionTitleSource,
} from "@synap-core/types/focus-sessions";
import {
  collectPlaybookCriteria,
  describeMissingParams,
  MAX_STORED_SESSION_CRITERIA,
  LONG_RUN_WRITES,
  readToolsList,
  readCriteria,
  readPlaybookParams,
  validatePlaybookParams,
  type ExpectedOutput,
  type LinkInput,
  type PlaybookParam,
  type PlaybookParamTypeError,
  type SessionCriterion,
} from "@synap/playbooks";
import {
  paramOwedSlots,
  PARAM_SLOT_CIRCUMSTANCE,
  unfilledPlaceholders,
} from "../focus-sessions/param-slots.js";
import { fileAskList } from "../focus-sessions/file-ask-list.js";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  playbookAtVersion,
  recordPlaybookVersion,
} from "./playbook-versions.js";
import { fillRunParams } from "./fill-run-params.js";
import { sanitizeDeclaredOutputs } from "../focus-sessions/update-session.js";
import {
  withBirthStageSlots,
  writeSessionBirthSubjectMove,
} from "../focus-sessions/session-birth.js";
import { readFittingStart } from "../focus-sessions/fitting-start.js";
import { parseCommandTemplate } from "../../utils/command-template.js";
import { authoringMisses } from "../../utils/template-diagnostics.js";
import {
  createLinks,
  extractCapabilities,
  getLinksFor,
} from "../links/links-service.js";
import { enqueueSessionRecall } from "../focus-sessions/session-recall.js";
import { scopePlaybookToStage } from "./stage-of.js";
import {
  recordConversion,
  type ConversionReceipt,
} from "../focus-sessions/session-conversion.js";

const logger = createLogger({ module: "playbook-lifecycle" });

/**
 * Resolve a playbook's goalTemplate against caller-supplied param values.
 *
 * An unresolved reference still renders as `""` (or, for a bare `{name}`, as
 * the literal braces) — flows depend on that and it does not change here. What
 * changes is that it is no longer SILENT: the substitution runs inside a
 * diagnostics scope and the authoring-level misses are logged with the
 * playbook's id, so "the agent ignored my param" is greppable instead of being
 * a mutilated prompt nobody can explain.
 */
export function resolveGoal(
  goalTemplate: string,
  params: Record<string, unknown>,
  playbookId?: string
): string {
  const argValues: Record<string, string> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    argValues[k] = v == null ? "" : String(v);
  }
  const { text, misses } =
    parseCommandTemplate(goalTemplate).substituteWithMisses(argValues);
  const reportable = authoringMisses(misses);
  if (reportable.length > 0) {
    logger.warn(
      { playbookId, misses: reportable },
      "Playbook goal template had references that resolved to nothing"
    );
  }
  return text;
}

/**
 * A DECLARED param the caller left unanswered renders as `""`, never as its
 * literal `{name}` braces. `resolveGoal` keeps braces for names nobody
 * declared (flows rely on that); an optional declared param is a known blank.
 */
export function withDeclaredParamsDefaulted(
  declared: readonly PlaybookParam[],
  values: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...values };
  for (const p of declared) {
    if (out[p.name] === undefined || out[p.name] === null) out[p.name] = "";
  }
  return out;
}

/**
 * The values the PROMPT renders: an entity param holding the run's subject
 * renders as the subject's title, not its uuid. The id still reaches the agent —
 * the executor heads the kickoff with `[Subject: … · id …]` — and the stored
 * `metadata.params` keep the id. Only the subject is rendered by name: its
 * visibility was enforced by the caller, while an arbitrary entity id in params
 * was not, so naming it here would leak a title past the access floor.
 */
export function renderSubjectParamValues(
  declared: readonly PlaybookParam[],
  values: Record<string, unknown>,
  subject: { id: string; title: string | null } | null
): Record<string, unknown> {
  if (!subject?.title) return values;
  const rendered = { ...values };
  for (const p of declared) {
    if (p.type === "entity" && rendered[p.name] === subject.id) {
      rendered[p.name] = subject.title;
    }
  }
  return rendered;
}

/**
 * The `focus_sessions.metadata` key holding a run session's rendered agent
 * prompt. The column is a free-form bag (schema/focus-sessions.ts:192).
 *
 * This module writes THREE keys: this one, {@link RUN_PARAMS_METADATA_KEY}, and
 * `titleSource`. (It said "the only key this module writes" until params became
 * enforced; that sentence was already false of `titleSource` and is now false
 * twice over.)
 */
export const RUN_PROMPT_METADATA_KEY = "prompt";

/**
 * The `focus_sessions.metadata` key holding the run's RESOLVED param answers —
 * what was actually substituted into the prompt, defaults applied and values
 * coerced to their declared types.
 *
 * It exists because the param map was previously CONSUMED AND DISCARDED: the
 * substitution happened and nothing remembered what the answers were, so
 * "what was this run given?" had no answer anywhere in the pod, and a re-run
 * could not reuse them. Stored on the metadata bag rather than a new column
 * deliberately — `focusSessions.get` already projects `metadata`, so this is
 * zero new surface: no migration, no baseline edit, no schema-coherence entry.
 */
export const RUN_PARAMS_METADATA_KEY = "params";

/**
 * A run refused because the playbook's declared params were not satisfied.
 *
 * TYPED rather than a bare `Error` so a door can render the refusal instead of
 * 500-ing on it — the shape `PromoteResult`'s typed refusal exists for, and the
 * same reason: an unanswered form is a legitimate refusal, not an invariant
 * break. `missingRequired` / `typeErrors` ride on it so the door can name the
 * fields rather than re-deriving them.
 */
export class PlaybookParamsError extends Error {
  readonly code = "PLAYBOOK_PARAMS_INVALID" as const;
  constructor(
    readonly playbookId: string,
    readonly missingRequired: PlaybookParam[],
    readonly typeErrors: PlaybookParamTypeError[]
  ) {
    super(describeParamFailure(missingRequired, typeErrors));
    this.name = "PlaybookParamsError";
  }
}

/** The refusal sentence — one place, so every door says the same thing. */
export function describeParamFailure(
  missingRequired: readonly PlaybookParam[],
  typeErrors: readonly PlaybookParamTypeError[]
): string {
  const parts: string[] = [];
  if (missingRequired.length > 0) {
    parts.push(
      `This playbook requires ${describeMissingParams(missingRequired)}. Nothing was started — supply ${missingRequired.length === 1 ? "it" : "them"} and run again.`
    );
  }
  for (const e of typeErrors) {
    parts.push(
      e.options
        ? `"${e.name}" must be one of ${e.options.map((o) => `"${o}"`).join(", ")} — got "${e.received}".`
        : `"${e.name}" must be a ${e.type}${e.fromDefault ? " (its own default is not one)" : ""} — got "${e.received}".`
    );
  }
  return parts.join(" ");
}

/** Max length of a generated run title (the column allows far more; a title should not need it). */
const RUN_TITLE_MAX = 300;

/**
 * The run session's TITLE. `<playbook name>`, plus ` for <subject title>` when
 * the run is bound to a subject entity. Pure so it is unit-testable and so the
 * propose-time path in `routers/playbooks.ts` can build the identical string
 * (its proposal `data.goal` must match what the direct path writes).
 *
 * The subject is named by its TITLE, never its id — a uuid in a list is the
 * same unreadable row this change exists to fix.
 */
export function buildRunSessionTitle(
  playbookName: string,
  subjectTitle?: string | null
): string {
  const base = playbookName.trim() || "Playbook run";
  const subject = subjectTitle?.trim();
  return (subject ? `${base} for ${subject}` : base).slice(0, RUN_TITLE_MAX);
}

/**
 * The run session's display NAME (`focus_sessions.title`) — the shared derived
 * builder, wrapped so the propose path in `routers/playbooks.ts` and the direct
 * path here build it from the same two inputs. `buildRunSessionTitle` above
 * stays the `goal` (the dedup/proposal key); this is the short name beside it.
 */
export function buildRunSessionName(
  playbookName: string,
  subjectTitle?: string | null
): string {
  // With no subject, the instance date names the run ("Plan next content —
  // 12 Oct"); with one, the subject does.
  return buildDerivedSessionTitle({
    kind: "run",
    name: playbookName,
    subject: subjectTitle,
    at: new Date(),
  });
}

/**
 * What a run with NO subject works on, for its name (plan fbfadf54 5b): six
 * runs all named "Improve a recipe (from its runs) — 9 Nov" could not be told
 * apart. In order: the first declared param whose value is the id of a pod
 * object the starter can see (its title); else the first required text or
 * choice param's own value; else null (the date names the run, as before).
 * An id never names a run: one that resolves to nothing is skipped.
 */
export async function runWorksOnLabel(
  declared: readonly PlaybookParam[],
  values: Record<string, unknown>,
  nameOf: (id: string) => Promise<string | null>
): Promise<string | null> {
  for (const p of declared) {
    const v = values[p.name];
    const id = typeof v === "string" ? v.trim() : "";
    if (!isUuid(id)) continue;
    const name = (await nameOf(id))?.trim();
    if (name) return name;
  }
  const first = declared.find((p) => p.required);
  if (!first || (first.type !== "text" && first.type !== "choice")) {
    return null;
  }
  const v = values[first.name];
  const text = typeof v === "string" ? v.trim() : "";
  return text && !isUuid(text) ? text : null;
}

/**
 * The title of an entity or a playbook the user can see, by id; null = none
 * visible. The floor matters: a param id was not checked by the run door (only
 * the subject is), so naming it unread would leak a title past it.
 */
export async function visibleObjectName(
  db: Awaited<ReturnType<typeof getDb>>,
  userId: string,
  id: string
): Promise<string | null> {
  const [entity] = await db
    .select({ title: entities.title })
    .from(entities)
    .where(
      and(
        eq(entities.id, id),
        isNull(entities.deletedAt),
        entityReadVisibleWhere(userId)
      )
    )
    .limit(1);
  if (entity?.title) return entity.title;
  const [playbook] = await db
    .select({ name: playbooks.name })
    .from(playbooks)
    .where(
      and(
        eq(playbooks.id, id),
        scopedDb(AccessContext.from({ userId })).predicate(playbooks)
      )
    )
    .limit(1);
  return playbook?.name ?? null;
}

/**
 * The instruction to hand an agent for this session: the rendered prompt when
 * one was stored, else the goal. The fallback is what keeps every session
 * created BEFORE this change dispatching exactly as it did — their paragraph
 * lives in `goal` and nowhere else, so there is nothing to back-fill.
 */
export function runPromptFor(session: {
  goal: string;
  metadata?: unknown;
}): string {
  const bag = (session.metadata ?? {}) as Record<string, unknown>;
  const stored = bag[RUN_PROMPT_METADATA_KEY];
  return typeof stored === "string" && stored.trim() ? stored : session.goal;
}

export interface InstantiateInput {
  playbookId: string;
  /** Owed in the row insert's transaction (a run's hand-off to the person). */
  owe?: (tx: OweExecutor, session: FocusSession) => Promise<unknown>;
  /**
   * Takes the born asks' `slot_asked` facts instead of delivering them here:
   * a caller that mints the room after this returns delivers them then, so
   * the room projector finds a room.
   */
  holdAsked?: (owed: OwedEvent[]) => void;
  /**
   * Born from this KEPT version of the playbook, not its live definition (a
   * step that `uses` it is pinned, spec 7111934d §3.2): its stages, slots,
   * criteria, params and goal template. Absent ⇒ the live definition.
   */
  pinnedVersion?: number;
  /**
   * Born from ONE stage of the playbook (`scopePlaybookToStage`): a child run
   * of a `forEach` step. Absent ⇒ every stage.
   */
  stageOnly?: string;
  /** The workspace the session runs in (verified membership upstream). */
  workspaceId: string;
  /** The human/agent starting the run. */
  userId: string;
  params?: Record<string, unknown>;
  channelId?: string | null;
  agentIds?: string[];
  /**
   * Project this session is scoped to (project-centric-scope Phase 4).
   * When provided, the session is anchored to a project (projects TABLE row,
   * NOT an entity) and a `session --targets--> project` link is written.
   * workspaceId is still required for the channel / workspace membership
   * context even when projectId is set.
   */
  projectId?: string | null;
  /**
   * The TRACK (`project_tracks`, 0272) this session is born inside. The caller
   * has already validated it (`resolveTrackFiling`) and set `projectId` to the
   * track's project — this funnel only persists it.
   */
  trackId?: string | null;
  /**
   * The track stage the session is filed at (0274) — already resolved by the
   * caller (`resolveTrackFiling` / `resolveFilingStage`); persisted as given.
   */
  trackStage?: string | null;
  /**
   * The entity this session is about (e.g. a contact, deal, or document).
   * Stored as focus_sessions.subjectEntityId — threads RunContext.subjectId
   * through from the playbook run input.
   */
  subjectId?: string | null;
  /**
   * Pre-resolved PROMPT. When set, it OVERRIDES the goalTemplate substitution —
   * used by the scheduled path, which resolves the template against the
   * automation StepContext (trigger payload + prior step outputs) before this
   * runs. Absent ⇒ the goalTemplate is substituted against `params` as before.
   * Either way the result lands on `metadata.prompt`, never on the title: this
   * is the agent's instruction, and the name is historical.
   */
  goalOverride?: string;
  /**
   * Extra session metadata to stamp at creation (merged into focus_sessions.metadata).
   * Carries the automation chain context (F2 depth floor) and the propose-only
   * governance stamp for scheduled/maintenance runs. `metadata.prompt` is always
   * added on top of whatever the caller passes and cannot be overridden here.
   */
  metadata?: Record<string, unknown>;
  /**
   * The lifecycle state the session is BORN in. Three values, and the choice
   * is about WHAT the session is waiting for:
   *
   * - `"active"` (DEFAULT — every pre-existing caller, unchanged) — the session
   *   is live now. The caller is expected to dispatch an agent / open a channel.
   * - `"scheduled"` — an APPOINTMENT. The session materialized ahead of time and
   *   is waiting for a HUMAN to open it. The caller MUST NOT kick off an agent.
   * - `"forming"` — a PLANNED plan step (P4): it waits on its blockers or its
   *   date, and the pod wakes it (`planned-wake.ts`). No agent kick-off.
   *
   * Deliberately narrowed to the birth statuses (live, an appointment, a
   * planned step: P4) rather than the whole status union: this
   * function births sessions, and `closed`/`failed`/`stale` are exits that have
   * their own doors (`completeFocusSession`, the reaper). `scheduled` is already
   * in OPEN_SESSION_STATUSES and UPDATABLE_SESSION_STATUSES, so the human's
   * scheduled → active transition needs no new door.
   */
  status?: "active" | "scheduled" | "forming";
  /**
   * WHO AUTHORED this session — `focus_sessions.origin`. Defaults to
   * `"playbook"`, which is what every pre-existing caller gets and what this
   * function has always written.
   *
   * The appointment path overrides it to `"human"` on purpose; the argument for
   * that lives at the call site (`schedule-session.ts`), because it is the kind
   * of value the next reader will assume is a bug.
   */
  origin?: "playbook" | "automation" | "agent" | "human";
  /**
   * The run holds its object's ONE live slot (0427): only `runPlaybook`, for
   * a person's run through the run door (`RunPlaybookInput.oneLivePerSubject`).
   * A second live slot-holder makes the insert throw on `ONE_LIVE_RUN_INDEX`.
   */
  oneLivePerSubject?: boolean;
  /**
   * The agent that started the run, when one did. The birth stage's subject
   * move (`writeSessionBirthSubjectMove`) is governed as this agent; absent,
   * it is the person's (`userId`) — the approved-proposal path, where the
   * approval is the person's decision.
   */
  agentUserId?: string | null;
  /**
   * A FIXED row id, for the approved-proposal path: the `focus_session/create`
   * executor materializes at `proposal.targetId` so any link built at propose
   * time resolves. With an id the insert is conflict-safe (a re-approve writes
   * nothing) — see {@link instantiateSessionRow}.
   */
  id?: string;
  /** The proposal chain id, stamped so a later create on the chain finds this row. */
  correlationId?: string | null;
  /**
   * The proposer's OWN name and goal, for the approved-proposal path (a start
   * from a playbook held for review). The direct door (`createFocusSession`)
   * stores the caller's title and goal as given; without these the approved
   * row was renamed "<playbook> — <date>" and its goal replaced by the
   * playbook's name (live 2026-10-19, session 2c08acb0). A title here is the
   * proposer's, so it is stamped `agent`. Absent ⇒ the derived name and goal.
   */
  ownTitle?: string | null;
  ownGoal?: string | null;
  /**
   * The FINAL criteria list, when the caller already merged its own with the
   * playbook's (the approved-proposal path, via `mergeCriteria`). Absent ⇒ the
   * playbook's own (`collectPlaybookCriteria`).
   */
  criteria?: SessionCriterion[];
  /**
   * WHAT TO DO when the playbook declares a `required` param the caller did not
   * answer. The choice belongs to the DOOR, not to this function — it turns on
   * whether the caller has a person in front of it:
   *
   * - `"refuse"` (DEFAULT) — throw {@link PlaybookParamsError} naming the
   *   fields. For an INTERACTIVE door the form IS the gate: a run started with
   *   a hole in its instruction is not a run the person asked for.
   * - `"owe"` — start the run and file an OWED SLOT per unanswered param
   *   (`PARAM_SLOT_KIND`, `owner: "human"`, `blockedReason: "decision"`). For a
   *   HEADLESS door (MCP / CLI / cron / Raycast), which has no form: refusing
   *   would kill an unattended run over a question nobody was asked, and the
   *   pre-existing behaviour — substituting `""` and dispatching — handed the
   *   agent a mutilated instruction and called it success.
   *
   * The default is the FAIL-CLOSED one: a door that forgets to declare itself
   * refuses loudly rather than quietly running on a hole.
   *
   * TYPE ERRORS are NOT covered by this flag — they refuse on BOTH paths. A
   * mistyped value is a malformed call, not an unanswered question, and no
   * amount of human waiting fixes a caller passing a string where the playbook
   * declared a number. Filing it as an owed slot would ask a person to fix a
   * bug they cannot see.
   */
  onMissingRequired?: "refuse" | "owe";
}

/**
 * Resolve a playbook the way every SCHEDULED door must: by id, else by NAME
 * within the workspace, else a pod-wide (NULL-workspace) playbook — then assert
 * the caller's workspace may actually see it.
 *
 * EXTRACTED from `runPlaybook` (which now calls it) rather than copied, because
 * a second door onto the same config — the appointment materializer — must not
 * re-derive the by-name fallback OR the cross-workspace guard. `playbooks.id` on
 * a flow node has no FK and is editor-authored config, so that guard is the
 * write-side IDOR floor; two copies of it is exactly how one of them ends up a
 * version behind.
 *
 * Throws (never returns null) — a scheduled node naming a playbook that is gone
 * or invisible is a config error the run must fail on, not silently skip. The
 * error carries a refusal code (`refusalCodeInCause`): trying again cannot help.
 *
 * A RETIRED playbook (archived or paused) is refused here too, at the one run
 * door every scheduled, automated and manual run shares: an archive that missed
 * its cron teardown kept running it (ticket cdf608a8). A `draft` stays
 * runnable: the catalog installs some playbooks as drafts (agency-skills'
 * Lead Outreach, Client Onboarding) and people run them from there.
 */
export async function resolveRunnablePlaybook(input: {
  playbookId?: string;
  playbookName?: string;
  workspaceId: string;
}): Promise<Playbook> {
  const db = await getDb();

  let playbook = input.playbookId
    ? ((await db.query.playbooks.findFirst({
        where: eq(playbooks.id, input.playbookId),
      })) as Playbook | undefined)
    : undefined;
  if (!playbook && input.playbookName) {
    // By name: the space's own, then one shared with it, then a pod-wide one.
    playbook = (await db.query.playbooks.findFirst({
      where: and(
        eq(playbooks.name, input.playbookName),
        usableInSpaceWhere(playbooks.workspaceId, input.workspaceId, {
          type: "playbook",
          id: playbooks.id,
        })
      ),
      orderBy: drizzleSql`case when ${playbooks.workspaceId} = ${input.workspaceId} then 0 when ${playbooks.workspaceId} is null then 2 else 1 end`,
    })) as Playbook | undefined;
  }
  if (!playbook) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Playbook not found (${
        input.playbookId ?? input.playbookName ?? "no id/name given"
      })`,
    });
  }

  const refusal = await playbookRunRefusal(playbook, input.workspaceId, db);
  if (refusal)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: refusal });

  return playbook;
}

/**
 * Why a run of `playbook` in `workspaceId` (`null` = no space) would be
 * refused at the run door, or `null` when it runs: the one usable-in-space
 * rule (`usableInSpace`: its home, the spaces it is shared with, or anywhere
 * when pod-wide),
 * then a retired playbook (archived or paused). Exported so a door that
 * already holds the row asks it BEFORE it files anything (`playbooks.run`
 * before its gate, the `playbook/run` approval before its dispatch claim).
 */
export async function playbookRunRefusal(
  playbook: Pick<Playbook, "id" | "name" | "workspaceId" | "status">,
  workspaceId: string | null,
  db: Awaited<ReturnType<typeof getDb>>
): Promise<string | null> {
  if (!(await isUsableInSpace(db, "playbook", playbook, workspaceId))) {
    return notUsableInSpaceReason("Playbook", playbook, workspaceId);
  }
  if (playbook.status === "archived" || playbook.status === "paused") {
    return `Playbook "${playbook.name}" is ${playbook.status}, so it does not run. Set it active to run it again.`;
  }
  return null;
}

/**
 * Instantiate a runtime focus_session from a playbook. Caller MUST gate first.
 */
export async function instantiateSession(
  input: InstantiateInput
): Promise<FocusSession> {
  const session = await instantiateSessionRow(input);
  if (!session) {
    // Only reachable with a caller-fixed `id` that already exists.
    throw new Error(`Focus session ${input.id} already exists`);
  }
  return session;
}

/**
 * {@link instantiateSession}'s body, returning `null` instead of throwing when
 * a caller-fixed `id` is already taken (the insert then writes nothing — no
 * row, no edges). The approved-proposal executor calls this so a re-approve is
 * a receipt of ZERO rows rather than a crash; every other caller goes through
 * `instantiateSession`, whose ids are always fresh.
 */
export async function instantiateSessionRow(
  input: InstantiateInput
): Promise<FocusSession | null> {
  const db = await getDb();
  const live = await db.query.playbooks.findFirst({
    where: eq(playbooks.id, input.playbookId),
  });
  if (!live) {
    throw new Error(`Playbook ${input.playbookId} not found`);
  }
  const pinned =
    input.pinnedVersion !== undefined
      ? await playbookAtVersion(db, live, input.pinnedVersion)
      : live;
  const playbook = input.stageOnly
    ? scopePlaybookToStage(pinned, input.stageOnly)
    : pinned;

  // PARAMS — validated HERE and nowhere else. This function is the single
  // funnel behind every run door (playbooks.run, the Hub run door, MCP
  // synap_start_session launch, the cron path and the approved-proposal path;
  // `playbooks.instantiate` was retired in W5c); N doors each validating is
  // how drift starts.
  //
  // Until this existed the declaration was decorative: nothing read `required`,
  // `default` or `type` on any run path, so a missing required param rendered
  // as `""` and a default never reached the prompt at all.
  //
  // The run's bound SUBJECT answers what the playbook declares it answers
  // (`fillParamsFromSubject`, @synap/playbooks): an entity param that is the
  // subject, and a `from: "subject.<field>"` param from that field. Done HERE,
  // in the one funnel, so every door fills the same way — an activator's
  // proposal carries no params (it names only its subject), and its approval
  // replay used to be refused for a value the subject already held (Produce
  // Content's `platform`, live 2026-11-09, proposal bff02fbb). The subject's
  // visibility was enforced by the caller; this reads it to fill, never to
  // widen what the run may see.
  const declaredParams = readPlaybookParams(playbook.params);
  const subjectFill = await fillRunParams({
    declared: declaredParams,
    supplied: input.params,
    subjectId: input.subjectId,
    userId: input.userId,
    workspaceId: input.workspaceId,
    database: db,
  });
  const paramResolution = validatePlaybookParams(
    declaredParams,
    subjectFill.values
  );
  const onMissingRequired = input.onMissingRequired ?? "refuse";
  if (
    paramResolution.typeErrors.length > 0 ||
    (paramResolution.missingRequired.length > 0 &&
      onMissingRequired === "refuse")
  ) {
    throw new PlaybookParamsError(
      playbook.id,
      // Only the half this path is actually refusing over: on the `owe` path a
      // missing param is not a refusal, so naming it in the type-error message
      // would report a failure that is about to be filed as a slot instead.
      onMissingRequired === "refuse" ? paramResolution.missingRequired : [],
      paramResolution.typeErrors
    );
  }

  // Playbook-level + every stage's criteria, stageKey stamped (the one copy
  // rule), or the merged list the caller already checked. Past what a session
  // stores it is refused here, before anything is written: a reader would cut
  // the playbook's LAST criteria without a word.
  const sessionCriteria = input.criteria ?? collectPlaybookCriteria(playbook);
  if (sessionCriteria.length > MAX_STORED_SESSION_CRITERIA) {
    throw new Error(
      `"${playbook.name}" would give this session ${sessionCriteria.length} criteria; a session stores at most ${MAX_STORED_SESSION_CRITERIA}. Nothing was started.`
    );
  }

  // The rendered goalTemplate is the agent's PROMPT, not the row's title. The
  // scheduled path's `goalOverride` (resolved against the automation
  // StepContext) is the same thing — an instruction — so it overrides the
  // prompt, never the title.
  //
  // Substituted against the RESOLVED values, so a declared `default` finally
  // reaches the agent's instruction.
  //
  // Title = playbook name + the bound subject's own title. The entity read
  // above (the param fill's), never a caller-passed name: `instantiateSession` has three
  // callers and only one of them resolves the subject. The same title is what
  // an entity param holding the subject renders as in the prompt.
  const subjectTitle: string | null = subjectFill.subjectTitle;
  const promptValues = withDeclaredParamsDefaulted(
    declaredParams,
    renderSubjectParamValues(
      declaredParams,
      paramResolution.values,
      input.subjectId ? { id: input.subjectId, title: subjectTitle } : null
    )
  );
  // An override handed over already "resolved" by the caller's own grammar
  // ({{mustache}}) still reads `{audience}` when the author wrote the other
  // one: nothing rendered it, so the agent got the braces (two prospect-list
  // runs, sessions a43c5ed9 and d3cae694). A run never starts on a placeholder
  // of its own params: that text is rendered here, with the same values.
  const prompt =
    input.goalOverride != null
      ? unfilledPlaceholders([input.goalOverride], declaredParams).length > 0
        ? resolveGoal(input.goalOverride, promptValues, playbook.id)
        : input.goalOverride
      : resolveGoal(playbook.goalTemplate, promptValues, playbook.id);
  const goal =
    input.ownGoal?.trim() || buildRunSessionTitle(playbook.name, subjectTitle);
  // The display NAME. `goal` above stays exactly as it was — it is the
  // dedup/proposal key other doors compare on — and the short name is written
  // beside it, marked `derived` so the background titler may improve it. A
  // proposer's own title (`ownTitle`) wins, marked `agent`.
  const ownTitle = input.ownTitle?.trim() || null;
  const title =
    ownTitle ??
    buildRunSessionName(
      playbook.name,
      subjectTitle ??
        (input.subjectId
          ? null
          : await runWorksOnLabel(
              declaredParams,
              paramResolution.values,
              (id) => visibleObjectName(db, input.userId, id)
            ))
    );
  // Through the ONE declaration sanitizer, like every other door that births
  // slots: a template's stored JSON must not carry a server-stamped receipt
  // or an unparsed `ask` into a live session.
  const declaredOutputs = sanitizeDeclaredOutputs(
    Array.isArray(playbook.expectedOutputs)
      ? (playbook.expectedOutputs as ExpectedOutput[])
      : []
  );
  // On the `owe` path, the unanswered required params become ONE owed question
  // the run carries from birth. `owedSince` is stamped here because the invariant
  // is exact — it is present IFF `owner === 'human'` — and the needs-you feed
  // has nothing to order or age the row by without it.
  const owedAt = new Date().toISOString();
  const paramSlots: ExpectedOutput[] =
    onMissingRequired === "owe"
      ? paramOwedSlots(
          paramResolution.missingRequired,
          playbook.name,
          owedAt,
          PARAM_SLOT_CIRCUMSTANCE.run,
          subjectFill.inferred
        )
      : [];
  // Every one of them is the method's ask (a param slot names its own cause).
  // A record already further on: born at the step that fits it, owing nothing
  // of the steps behind (`fitting-start.ts`). An appointment starts later.
  const fitting =
    (input.status ?? "active") === "active"
      ? await readFittingStart({
          playbook,
          subjectEntityId: input.subjectId,
          workspaceId: input.workspaceId,
        })
      : null;
  const filed = fileAskList(
    [],
    [
      ...withBirthStageSlots(
        playbook,
        fitting?.outputs(declaredOutputs) ?? declaredOutputs,
        fitting?.stageKey
      ),
      ...paramSlots,
    ],
    { door: "playbook_run" }
  );
  const bornSlots = stampPlaybookAsks(filed, filed);
  // The run is born INTO its first stage, so it owes that stage's declared
  // outputs from birth (`withBirthStageSlots`); the row writer seeds the
  // stage, copies the stages and keys every slot.
  const insert = (database: typeof db) =>
    insertFocusSessionRow(
      database,
      {
        id: input.id,
        correlationId: input.correlationId ?? null,
        workspaceId: input.workspaceId,
        userId: input.userId,
        title,
        goal,
        playbook,
        // Typed origin (migration 0240) — instantiating from a playbook IS the
        // definition of a playbook-origin session; the caller knows it without
        // inspecting metadata.
        origin: input.origin ?? "playbook",
        projectId: input.projectId ?? null,
        trackId: input.trackId ?? null,
        trackStage: input.trackStage ?? null,
        subjectEntityId: input.subjectId ?? null,
        expectedOutputs: bornSlots,
        // Written in this body, so the approved-proposal path grades against
        // the same list as a direct instantiate (checked above).
        criteria: fitting?.criteria(sessionCriteria) ?? sessionCriteria,
        startStageKey: fitting?.stageKey,
        channelId: input.channelId ?? null,
        agentIds: input.agentIds ?? [],
        status: input.status ?? "active",
        ...(input.oneLivePerSubject ? { oneLivePerSubject: true } : {}),
        metadata: {
          ...(input.metadata ?? {}),
          ...(fitting ? { [START_STANDING_META_KEY]: fitting.say } : {}),
          [RUN_PROMPT_METADATA_KEY]: prompt,
          // The answers the run was actually given — see RUN_PARAMS_METADATA_KEY.
          // Written unconditionally (an empty object for a param-less playbook) so
          // a reader can tell "this run was given nothing" from "this row predates
          // the field", which absence alone cannot say.
          [RUN_PARAMS_METADATA_KEY]: paramResolution.declaredValues,
          titleSource: (ownTitle
            ? "agent"
            : "derived") satisfies SessionTitleSource,
        },
      },
      // A caller-fixed id (the approved proposal's) is conflict-safe: a
      // re-approve writes nothing and returns null.
      input.id ? { onConflict: "nothing" } : {}
    );
  const { owe } = input;
  // Born with an ask, or with a caller's fact: the row and its records commit
  // together.
  let asked: OwedEvent[] = [];
  const session =
    !owe && newlyAskedSlots([], bornSlots).length === 0
      ? await insert(db)
      : await db.transaction(async (tx) => {
          const row = await insert(tx as unknown as typeof db);
          if (!row) return row;
          if (owe) await owe(tx, row as FocusSession);
          asked = await oweSlotsAsked(tx, {
            userId: input.userId,
            sessionId: row.id,
            before: [],
            after: (row.expectedOutputs ?? []) as ExpectedOutput[],
            askerOf: askerOnSlot,
          });
          return row;
        });
  if (!session) return null;
  if (input.holdAsked) input.holdAsked(asked);
  else await dispatchOwed(asked);

  await finishSessionBirth(session as FocusSession, {
    userId: input.userId,
    agentUserId: input.agentUserId ?? null,
  });

  // The ONE funnel behind every run door. The runner skips a playbook run
  // (`skipped: playbook_run`, founder 9 Nov 2026: runs recall on demand), so
  // this only stamps the skip: no retrieval, no room post. Background, never
  // fails the run; the sweep is the floor.
  void enqueueSessionRecall(session.id, "start");

  return session as FocusSession;
}

/**
 * What a session's birth owes once its row is committed: its subject's move
 * and its edges. Safe to run again: a start that died before them is finished
 * by the next one (`run-playbook.ts`).
 */
export async function finishSessionBirth(
  session: FocusSession,
  by: { userId: string; agentUserId: string | null }
): Promise<void> {
  // BIRTH STAGE = SUBJECT STATUS, the direct start's rule (backend#862): the
  // run was born into its first stage, so that stage's `subjectStatus` moves
  // the subject now, governed as whoever started it. Only a LIVE session: an
  // appointment (`scheduled`) is work nobody has started yet.
  // Born further on, its record's status already stands (and is said).
  if (
    session.status === "active" &&
    !(session.metadata as Record<string, unknown> | null)?.[
      START_STANDING_META_KEY
    ]
  ) {
    await writeSessionBirthSubjectMove({ session, ...by });
  }

  // Provenance edges.
  const edges: LinkInput[] = [];
  if (session.playbookId) {
    edges.push({
      workspaceId: session.workspaceId,
      fromType: "session",
      fromId: session.id,
      toType: "playbook",
      toId: session.playbookId,
      linkType: "instantiated_from",
    });
  }
  // Project scope: session → targets → project (additive; only when provided).
  if (session.projectId) {
    edges.push({
      workspaceId: session.workspaceId,
      fromType: "session",
      fromId: session.id,
      toType: "project",
      toId: session.projectId,
      linkType: "targets",
    });
  }
  await createLinks(edges);
}

export interface PromoteInput {
  sessionId: string;
  /** The promoting principal (used to scope the capability-link read). */
  userId: string;
  /** Optional name for the new playbook (defaults to the session's display name). */
  name?: string;
  description?: string;
  /** Agent attribution, when an agent's approved proposal is materializing. */
  agentUserId?: string | null;
}

/**
 * The promote outcome.
 *
 * The project-scope guard used to `throw` a bare string, which every caller then
 * surfaced as a 500 over a perfectly legitimate refusal. It is now a TYPED
 * refusal the caller can render; a missing session still throws, because that is
 * an invariant break (the caller loaded it a moment earlier), not a refusal.
 */
export type PromoteResult =
  | {
      status: "promoted";
      playbook: Playbook;
      /** True when a same-name playbook already existed and was REUSED. */
      reused: boolean;
      receipt: ConversionReceipt;
    }
  | { status: "refused"; reason: "project_scoped_session"; message: string };

/**
 * Promote a validated session into a reusable Playbook. Caller MUST gate first.
 */
export async function promoteSessionToPlaybook(
  input: PromoteInput
): Promise<PromoteResult> {
  const db = await getDb();
  const session = await db.query.focusSessions.findFirst({
    where: eq(focusSessions.id, input.sessionId),
  });
  if (!session) {
    throw new Error(`Session ${input.sessionId} not found`);
  }

  // Guard the latent project-scope hole: playbooks.workspaceId is NOT NULL, so a
  // project-scoped session (null workspace) would fail the insert at the DB. No
  // path creates such a session today (P4b) — fail with a clear message rather
  // than a raw constraint violation.
  if (!session.workspaceId) {
    return {
      status: "refused",
      reason: "project_scoped_session",
      message:
        "Project-scoped sessions (no workspace) cannot be promoted to a playbook yet.",
    };
  }

  // Capabilities the session USED → re-grant them on the new playbook.
  // NB: `used` edges are part-only today (every `used`-edge writer constrains the
  // kind to tool|skill|command), so `extractCapabilities` (which drops container
  // edges) is correct here. If a `used --> capability` edge ever becomes possible,
  // switch this to `resolveGrantedCapabilities` so the container fans out to its
  // members rather than being silently dropped.
  const sessionLinks = await getLinksFor(input.userId, "session", session.id);
  const grantedCaps = extractCapabilities(sessionLinks, {
    linkType: "used",
    fromType: "session",
  });

  // If this session was instantiated from a playbook that belongs to capability
  // container(s), the PROMOTED playbook joins the SAME capabilities as a
  // `member_of` member. This is the promote-path half of the "capability →
  // materialized flow" edge (create-from-definition seeds the other half): a
  // playbook distilled from a capability's run stays part of that capability's
  // materialized set, so the composition map stays complete. No session ever
  // carries a direct `session --> capability` edge today, so the source is read
  // transitively off the origin playbook's own `member_of` links.
  let sourceCapabilityIds: string[] = [];
  if (session.playbookId) {
    const originLinks = await getLinksFor(
      input.userId,
      "playbook",
      session.playbookId
    );
    sourceCapabilityIds = [
      ...new Set(
        originLinks
          .filter(
            (l) =>
              l.fromType === "playbook" &&
              l.fromId === session.playbookId &&
              l.toType === "capability" &&
              l.linkType === "member_of"
          )
          .map((l) => l.toId)
      ),
    ];
  }

  // WHAT A RUN OF IT MAY USE (0419, "only these"): what the session's work
  // had. A promoted playbook has no stages, so it is SHORT-class and its floor
  // is 6 reads: without the core's writes declared here, its runs could not
  // write what the session wrote. Then the origin playbook's own list (the
  // session followed it), then each capability the session USED, by name.
  const declaredTools = await promotedTools(db, {
    originPlaybookId: session.playbookId,
    used: grantedCaps,
  });

  // The session's NAME (its title, else the goal's first line) — not the
  // goal clipped mid-paragraph.
  const name =
    input.name ??
    (resolveSessionTitle(session, { maxLength: 200 }) || "Playbook");
  // The new playbook's TEMPLATE is the session's instruction, not its title —
  // promoting a run session whose goal is now "<playbook> for Acme Corp" must
  // not hand the next agent that label as its whole prompt.
  const goalTemplate = runPromptFor(session);
  // Honest subject: copy the session's subject entity kind when it has one,
  // leave null when it doesn't. `entities.type` is the profile slug.
  let subjectProfile: { profileSlug: string } | null = null;
  if (session.subjectEntityId) {
    const subject = await db.query.entities.findFirst({
      columns: { type: true },
      where: eq(entities.id, session.subjectEntityId),
    });
    const slug = subject?.type?.trim();
    if (slug) subjectProfile = { profileSlug: slug };
  }
  // The new playbook declares the work type its session was worked as
  // (decision 6b4012f0): a promoted session that named a pull request stays code.
  const { readSessionWork } = await import("../agent-dispatch/work-fit.js");
  const work = await readSessionWork(session.id);
  const owner = await ownerAndActor(db, input.userId, input.agentUserId);
  let playbook: Playbook;
  let reused = false;
  try {
    playbook = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(playbooks)
        .values({
          workspaceId: session.workspaceId,
          createdBy: owner.ownerId,
          agentUserId: owner.agentUserId,
          name,
          description: input.description ?? null,
          goalTemplate,
          expectedOutputs: (session.expectedOutputs as ExpectedOutput[]) ?? [],
          // The session's criteria become the playbook's own — STRUCTURE only
          // (key/statement/required/check). Evaluations are this run's verdicts,
          // not the template's; `stageKey` is dropped because promote copies no
          // stages, so a stage-bound criterion would point at nothing. A copy
          // of the goal's criterion stays with the goal.
          criteria: readCriteria(session.criteria)
            .filter((c) => !c.fromGoal)
            .map(({ stageKey: _stageKey, ...structure }) => structure),
          executor: "is-agent",
          status: "draft",
          subjectProfile,
          tools: declaredTools,
          work,
          // Lineage lives in the `session → promoted_to → playbook` edge below — the
          // single source of truth — not duplicated here.
        })
        .returning();
      // Version 1 is kept with the row (0416): a step may pin it.
      await recordPlaybookVersion(tx, row as Playbook, input.userId);
      return row as Playbook;
    });
  } catch (err) {
    // 0227: concurrent promote / same-name race — return the surviving non-archived
    // playbook instead of failing the promote door.
    if (!isUniqueViolation(err)) throw err;
    const scope = session.workspaceId
      ? eq(playbooks.workspaceId, session.workspaceId)
      : isNull(playbooks.workspaceId);
    const [winner] = await db
      .select()
      .from(playbooks)
      .where(
        and(
          scope,
          drizzleSql`lower(${playbooks.name}) = lower(${name})`,
          ne(playbooks.status, "archived")
        )
      )
      .orderBy(asc(playbooks.createdAt), asc(playbooks.id))
      .limit(1);
    if (!winner) throw err;
    playbook = winner as Playbook;
    reused = true;
    logger.info(
      { playbookId: playbook.id, name, sessionId: session.id },
      "promoteSessionToPlaybook: unique violation — returning existing playbook"
    );
  }

  // Lineage + re-granted capabilities, all as graph edges. createLinks is
  // onConflict-safe, so re-wiring on a reused playbook is idempotent.
  const edges: LinkInput[] = [
    {
      workspaceId: session.workspaceId,
      fromType: "session",
      fromId: session.id,
      toType: "playbook",
      toId: playbook.id,
      linkType: "promoted_to",
    },
    ...grantedCaps.map((cap): LinkInput => ({
      workspaceId: session.workspaceId,
      fromType: "playbook",
      fromId: playbook.id,
      toType: cap.kind,
      toId: cap.id,
      linkType: "grants",
    })),
    // Inherit the origin playbook's capability membership (see above).
    ...sourceCapabilityIds.map((capId): LinkInput => ({
      workspaceId: session.workspaceId,
      fromType: "playbook",
      fromId: playbook.id,
      toType: "capability",
      toId: capId,
      linkType: "member_of",
    })),
  ];
  await createLinks(edges);

  if (reused) {
    logger.debug(
      { playbookId: playbook.id, sessionId: session.id },
      "promoteSessionToPlaybook: reused existing playbook (idempotent)"
    );
  }

  // Rename the source + stamp the receipt through the ONE conversion recorder
  // (shared with spawn-project, so the two verbs cannot disagree about the
  // shape). Prior art: Linear retitles the issue it converted so the list it
  // still lives in says what happened to it.
  // The promotion's event is owed by the conversion's stamp (durable-events
  // E2, FULL): one fact, its history row and its reactors, after commit.
  const receipt = await recordConversion({
    session,
    kind: "playbook",
    createdId: playbook.id,
    createdName: playbook.name,
    userId: input.userId,
    event: {
      agentUserId: input.agentUserId ?? null,
      source: input.agentUserId ? "intelligence" : "api",
      data: (r) => ({
        sessionId: session.id,
        workspaceId: session.workspaceId,
        userId: input.userId,
        playbookId: playbook.id,
        playbookName: playbook.name,
        reused,
        renamedFrom: r.renamedFrom,
        goal: r.renamedTo,
      }),
    },
  });

  return { status: "promoted", playbook, reused, receipt };
}

/**
 * The `tools` of a promoted playbook (see `promoteSessionToPlaybook`): the
 * core's write tools, the origin playbook's list, then each USED capability
 * by its row's name (its id when the row is gone: the resolver matches both).
 * PURE but for the reads; each entry once.
 */
async function promotedTools(
  db: Awaited<ReturnType<typeof getDb>>,
  input: {
    originPlaybookId: string | null;
    used: ReadonlyArray<{ kind: string; id: string }>;
  }
): Promise<string[]> {
  const origin = input.originPlaybookId
    ? await db.query.playbooks.findFirst({
        columns: { tools: true },
        where: eq(playbooks.id, input.originPlaybookId),
      })
    : undefined;
  const toolIds = input.used.filter((c) => c.kind === "tool").map((c) => c.id);
  const skillIds = input.used
    .filter((c) => c.kind === "skill")
    .map((c) => c.id);
  const names = new Map<string, string>();
  if (toolIds.length > 0) {
    for (const r of await db
      .select({ id: tools.id, name: tools.name })
      .from(tools)
      .where(inArray(tools.id, toolIds)))
      names.set(r.id, r.name);
  }
  if (skillIds.length > 0) {
    for (const r of await db
      .select({ id: skills.id, name: skills.name })
      .from(skills)
      .where(inArray(skills.id, skillIds)))
      names.set(r.id, r.name);
  }
  return readToolsList([
    ...LONG_RUN_WRITES,
    ...readToolsList(origin?.tools),
    ...input.used.map((c) => names.get(c.id) ?? c.id),
  ]);
}
