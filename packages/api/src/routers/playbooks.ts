/**
 * Playbooks tRPC Router (+ folded `links` read + `capabilities` list)
 *
 * Playbooks & Capability Substrate — the session-template store.
 * A Playbook is CONFIGURATION (a template of a Session): goal + params +
 * granted capabilities + input-strategy + channel-spec + expected outputs +
 * activators (its schedule among them) + executor target.
 *
 * Governance: every create / update / archive flows through
 * `checkPermissionOrPropose({ subjectType: "playbook", action })` and the
 * write-gate — mutations load the row by id and gate on the LOADED row's
 * workspaceId, never a caller-supplied value. Reads are auto-approved
 * ("playbook.read" / "link.read" / "capability.read" in @synap/governance-policy)
 * and scoped through the access layer (scopedDb visibility rule).
 *
 * Design doc: team/platform/playbooks-capability-substrate.mdx (§4.2)
 */

import { doorMeta } from "../access/door-rule.js";
import { unfitForRecord } from "../services/playbooks/record-state.js";
import { trialRunInputSchema } from "../services/playbooks/trial-run.js";
import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
import { z } from "zod";
import { decodeHtmlEntities } from "@synap-core/types/text";
import type { WorkerActivator } from "@synap-core/types/workers";
import {
  router,
  protectedProcedure,
  workspaceProcedure,
  assertWorkspaceUsable,
} from "../trpc.js";
import { TRPCError } from "@trpc/server";
import {
  assertHandRole,
  ROLE_WITHOUT_HAND_SENTENCE,
  type HandedRole,
} from "../services/focus-sessions/hand-role.js";
import {
  compactPlaybookMatches,
  MATCH_PLAYBOOKS_MAX_LIMIT,
} from "./mcp/handlers/match-playbooks-compact.js";
import { listMemberWorkspaces } from "../utils/workspace-membership.js";
import { loadVisibleProject } from "../services/projects/load-visible-project.js";
import {
  countProjectsUsingMethod,
  countProjectsUsingMethods,
  resolveTrackFiling,
} from "../services/tracks/tracks-service.js";
import { dispatchOwed } from "@synap/events";
import { owePlaybookStatusChanges } from "../services/playbooks/playbook-status-fact.js";
import {
  getActingAgentUserId,
  getDb,
  eq,
  and,
  or,
  gt,
  lt,
  isNull,
  ne,
  asc,
  desc,
  drizzleSql,
  playbooks,
  skills,
  focusSessions,
  automations,
  playbookAutomations,
  playbookEnrollments,
  entities,
  profiles,
  secrets,
  vaultGrants,
  workspaceMembers,
  links,
  loadFacetSlugsBatch,
  isUniqueViolation,
  ownerAndActor,
  usableInSpace,
  subjectKeptPrivate,
  subjectReachInSpace,
  usableInSpaceWhere,
  withSpaceGrants,
  verifyPermission,
  userVisibleWhere,
  workspaces,
  type FlowDefinition,
} from "@synap/database";
import { spacesWithinRequestGrant } from "../utils/grant-spaces.js";
import { requiredPermissionFor } from "@synap/governance-policy";
import type {
  Playbook,
  PlaybookRun,
  FocusSession,
} from "@synap/database/schema";
import {
  collectPlaybookCriteria,
  mergeCriteria,
  resolveStageCategory,
  type PlaybookStageCategory,
} from "@synap/playbooks";
import { playbookStagesSchema } from "../schemas/playbook-stage.js";
import type { RecordClause } from "@synap-core/types/automations";
import { clauseRefusal } from "../utils/record-clause-where.js";
import { subjectFilterVerdicts } from "../services/playbooks/subject-filter.js";
import {
  carryProcessOver,
  foldProcessIntoSubjectProfile,
  keepDeclaredZones,
  humanOnlyStatusesSchema,
  playbookActivatorsSchema,
  playbookSubjectProfileSchema,
  ProcessDeclarationError,
  readPlaybookProcess,
} from "../schemas/playbook-process.js";
import {
  goalCriterionKeysSchema,
  playbookCriteriaSchema,
} from "../schemas/session-criteria.js";
import { criteriaParamProblems } from "../schemas/goal-template.js";
import {
  goalChecksDifferLine,
  goalCriteriaNotCarriedLine,
  openGoalCriteriaLine,
  pickGoalCriteria,
} from "../services/tracks/goal-run-criteria.js";
import {
  foldScheduleInput,
  playbookScheduleInputSchema,
} from "../schemas/playbook-schedule.js";
import {
  playbookDefinitionSchema,
  playbookWorkSchema,
  playbookParamsInputSchema,
  playbookExecutorSchema,
  playbookStatusSchema,
  playbookScopeSchema,
  playbookExpectedOutputSchema,
  playbookRequiredIntentsSchema,
  playbookToolsSchema,
  playbookGuidanceSchema,
  playbookMetadataSchema,
  foldPlaybookTools,
  describeStageToolsOutside,
} from "../schemas/playbook-definition.js";
import {
  playbookRunnerSchema,
  stageRunnerSchema,
  requiresSchema,
} from "../schemas/playbook-runner.js";
import type { TriggersOnUpdate } from "../services/playbooks/playbook-activators.js";
import { recordPlaybookVersion } from "../services/playbooks/playbook-versions.js";
import { resolveStageUses } from "../services/playbooks/stage-uses.js";
import {
  findPlaybookLinkCycle,
  playbookLinkCycleMessage,
  playbookKey,
} from "../services/playbooks/playbook-links.js";
import type { RunChoice } from "@synap-core/types/agents";
import {
  mapRunnerAtRun,
  runnerOfferFor,
  type RunnerOffer,
} from "../services/playbooks/run-runner-choice.js";
import { AccessContext, scopedDb } from "../access/index.js";
import {
  playbookGoalsAndHealth,
  withPlaybookSchedules,
} from "../services/playbooks/workers.js";
import { rankRouteCandidates } from "../services/routing/suggest-routes.js";
import {
  preferTrackTemplates,
  templateKindFields,
  wantsTrackTemplate,
} from "../services/playbooks/template-kind.js";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  checkPermissionOrPropose,
  previewPermissionDecision,
  proposedMessageFor,
} from "../utils/permission-check.js";
import {
  assertUnchangedSinceBase,
  editBaseOf,
  hasStagesBase,
  mergeStagesOnBase,
  stagesEditBase,
  withoutStagesBase,
  type EditBase,
} from "../services/proposals/edit-base.js";
import { definitionVersionChanged } from "../services/playbooks/definition-version.js";
import {
  playbookSearchText,
  playbookTriggers,
} from "../services/playbooks/playbook-search-text.js";
import {
  PINNED_ENTITY_IDS_KEY,
  explainPinnedIdRejection,
  parsePinnedEntityIds,
  isPinnedStrategy,
  dedicatedSubjectId,
  subjectProfileSlug,
} from "../services/playbooks/pinned-subject.js";
import { loadVisibleEntitiesById } from "../services/playbooks/pinned-subject-query.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import { assertKnownProfileSlug } from "../utils/assert-known-profile-slug.js";
import { assertStatusesAreOptions } from "../services/playbooks/assert-status-options.js";
import { accessScopeWhere } from "../utils/project-scope.js";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { findDuplicateCandidates } from "../services/duplicates/find-duplicate-candidates.js";
import type { DuplicateCheck } from "@synap-core/types/proposals";
import { getLinksFor, createLinks } from "../services/links/links-service.js";
import {
  listCapabilities,
  listCapabilityGrants,
} from "../services/capabilities/capability-registry.js";
import { getWorkspaceRole, requirePodAdmin } from "../utils/workspace-role.js";
import { auditLog } from "../utils/audit-log.js";
import {
  PlaybookParamsError,
  playbookRunRefusal,
  promoteSessionToPlaybook,
} from "../services/playbooks/playbook-lifecycle.js";
import {
  runPlaybook,
  resolveRunChoice,
  handedToLine,
} from "../services/playbooks/run-playbook.js";
import { runGoalFilingLine } from "../services/playbooks/run-goal-filing.js";
import {
  alreadyRunningMessage,
  findLiveRunOfGoalCriteria,
  findLiveRunOfSubject,
  type AlreadyRunningReason,
} from "../services/playbooks/live-run-of-subject.js";
import {
  PRE_APPROVAL_HELD_LINE,
  isSafeAgentRun,
} from "../services/playbooks/pre-approved-run.js";
import { readPlaybookRunChoice } from "../services/playbooks/run-choice.js";
import {
  declaresStepTools,
  refuseRunMissingTools,
  runToolsSaveWarnings,
} from "../services/playbooks/run-tools-missing.js";
import { setPlaybookRunChoiceGoverned } from "../services/playbooks/set-run-choice.js";
import { setRunChoice } from "../services/agent-dispatch/agent-assignment.js";
import { resolvePlaybookRunWriteWorkspace } from "../services/playbooks/resolve-playbook-name.js";
import { computePlaybookScorecard } from "@synap/jobs/utils/playbook-scorecard.js";
import {
  addPlaybookAutomation,
  readFlowAutomationId,
} from "../services/playbooks/playbook-automation-links.js";
import {
  listProcesses,
  processReaderOf,
  readProcess,
} from "../services/playbooks/process-read.js";
import {
  describeGoalPlaceholderProblems,
  findGoalPlaceholderProblems,
  findUnresolvedGoalReferences,
} from "../services/playbooks/goal-references.js";
import { findUnenabledPlaybookSkills } from "../services/playbooks/playbook-skill-preflight.js";
import { proposeCapabilityEnable } from "../services/capabilities/propose-capability-enable.js";
import { requestOfNobody } from "../services/proposals/approved-request.js";
import { revokeGrantApprovalRows } from "../services/capabilities/grant-approval-rows.js";
import {
  decodeDefinitionCursor,
  encodeDefinitionCursor,
} from "../utils/keyset-cursor.js";

const logger = createLogger({ module: "playbooks-router" });

/**
 * Load the surviving non-archived playbook for (workspaceId, name).
 * Case-insensitive on name; NULL workspace = pod-wide (matches the unique index
 * COALESCE sentinel). Oldest-wins so concurrent 23505 recovery agrees with the
 * migration's soft-archive keep-oldest rule.
 */
async function findNonArchivedPlaybookByName(
  database: Awaited<ReturnType<typeof getDb>>,
  workspaceId: string | null | undefined,
  name: string
): Promise<Playbook | null> {
  const scope =
    workspaceId == null || workspaceId === ""
      ? isNull(playbooks.workspaceId)
      : eq(playbooks.workspaceId, workspaceId);
  const [row] = await database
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
  return (row as Playbook | undefined) ?? null;
}

/**
 * WARN about what a persisted goal still carries that substitution cannot
 * resolve — after the write. Two things reach here: braced prose that is not
 * a placeholder (`{see below}`, never refused), and a placeholder the stored
 * row ALREADY had when this write did not introduce it (grandfathered by
 * {@link assertGoalPlaceholdersDeclared}). This is the catch-all door — MCP,
 * CLI, Hub, the browser and the package installer all land here, and it sees
 * the MERGED stored row.
 */
function warnUnresolvedGoalReferences(playbook: Playbook): void {
  const unresolved = findUnresolvedGoalReferences(
    playbook.goalTemplate,
    playbook.params
  );
  const placeholders = findGoalPlaceholderProblems(
    playbook.goalTemplate,
    playbook.params
  );
  if (unresolved.length === 0 && placeholders.length === 0) return;
  logger.warn(
    {
      playbookId: playbook.id,
      workspaceId: playbook.workspaceId,
      unresolved,
      placeholders,
    },
    "Playbook goalTemplate has references no run will fill — substitution will drop or pass them through"
  );
}

/**
 * REFUSE a goalTemplate whose placeholders no run will fill (founder decision
 * 2026-09-28, space-brief plan item 9): a `{name}` / `@{arg:name}` with no
 * declared param, or any bare `{{name}}` — see `goal-references.ts` for why
 * `{{name}}` is filled by nobody. Measured: 10 live playbooks shipped one, and
 * a run then hands the agent `Run the dev task "{{task}}"` verbatim while
 * persisting `metadata.params: {}`.
 *
 * Same shape and placement as {@link assertSubjectProfileResolves}: checked
 * BEFORE the governance gate, so an agent's broken goal is refused with the
 * fix instead of being filed as a proposal that can only mislead at run time.
 *
 * `previous` is the stored row on UPDATE: only placeholders this write
 * INTRODUCES are refused. One the row already carried is left to the warning
 * above — an existing broken playbook must stay editable (including editable
 * to fix it), exactly as the subject guard on update.
 */
function assertGoalPlaceholdersDeclared(
  next: { goalTemplate: unknown; params: unknown },
  previous?: { goalTemplate: unknown; params: unknown }
): void {
  const grandfathered = new Set(
    previous
      ? findGoalPlaceholderProblems(previous.goalTemplate, previous.params).map(
          (p) => p.text
        )
      : []
  );
  const introduced = findGoalPlaceholderProblems(
    next.goalTemplate,
    next.params
  ).filter((p) => !grandfathered.has(p.text));
  if (introduced.length === 0) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: describeGoalPlaceholderProblems(introduced),
  });
}

/**
 * Why a record the person reads cannot be used here, naming the space it is
 * kept in and ONE next step, offered only when this person can take it:
 * sharing a playbook and starting it there both ask to write that space, and
 * sharing also the playbook's own (`assertMayPlace`); an archived space takes
 * no start, so there only the reason is said. `null` when the person, or the
 * key they ask with, may not read that space: then nothing is said about it.
 */
async function keptElsewhere(
  database: Awaited<ReturnType<typeof getDb>>,
  record: { title: string | null; workspaceId: string | null },
  userId: string,
  playbook: Pick<Playbook, "workspaceId"> | undefined
): Promise<string | null> {
  if (spacesWithinRequestGrant([record.workspaceId!]).length === 0) return null;
  const [space] = await database
    .select({
      id: workspaces.id,
      name: workspaces.name,
      archivedAt: workspaces.archivedAt,
    })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, record.workspaceId!),
        userVisibleWhere(workspaces.id, userId)
      )
    );
  if (!space) return null;
  const why = `${record.title?.trim() ? `"${record.title.trim()}"` : "This record"} is kept in the space "${space.name}", so it can’t be used in this space.`;
  if (!playbook || space.archivedAt) return why;
  const writes = (workspaceId: string) =>
    assertWorkspaceWrite(database, userId, { workspaceId }).then(
      () => true,
      (err: unknown) => {
        if (err instanceof TRPCError) return false;
        throw err;
      }
    );
  const home = playbook.workspaceId;
  const mine = (await writes(space.id)) && (!home || (await writes(home)));
  if (!home)
    return mine
      ? `${why} Start it in "${space.name}" instead.`
      : `${why} Somebody who can edit in "${space.name}" can start it there.`;
  return mine
    ? `${why} Share the playbook with "${space.name}", then start it there.`
    : `${why} Somebody who can edit in both spaces can share the playbook with "${space.name}" and start it there.`;
}

/**
 * Resolve a subject entity id to bind to a run/session: `subject_entity_id`
 * has no FK, so the id must name a record the person can read (the entity
 * read floor) that a run in this space can be about (`subjectReachInSpace`:
 * pod-wide, the space's own, or one it knows by role that everybody here
 * reads). Throws NOT_FOUND otherwise, or says why one they read is kept out.
 * `playbook`: the one being started, so the refusal can say what to do next.
 */
async function resolveVisibleSubjectId(
  database: Awaited<ReturnType<typeof getDb>>,
  subjectId: string | undefined,
  workspaceId: string | null,
  ownerId: string,
  playbook?: Pick<Playbook, "workspaceId">
): Promise<string | undefined> {
  if (!subjectId) return undefined;
  const subj = await database.query.entities.findFirst({
    columns: {
      id: true,
      type: true,
      profileId: true,
      workspaceId: true,
      title: true,
    },
    where: and(eq(entities.id, subjectId), entityReadVisibleWhere(ownerId)),
  });
  const reach = subj
    ? await subjectReachInSpace(database, {
        entity: subj,
        workspaceId,
        userId: ownerId,
      })
    : "elsewhere";
  if (subj && reach === "usable") return subj.id;
  if (subj && reach === "private")
    throw new TRPCError({
      code: "FORBIDDEN",
      message: subjectKeptPrivate(subj.title),
    });
  const kept =
    subj?.workspaceId && subj.workspaceId !== workspaceId
      ? await keptElsewhere(database, subj, ownerId, playbook)
      : null;
  if (kept) throw new TRPCError({ code: "FORBIDDEN", message: kept });
  throw new TRPCError({
    code: "NOT_FOUND",
    message:
      "The record you chose can’t be used in this space: it is kept in another one, or it no longer exists.",
  });
}

/**
 * The fields of `playbooks.run`'s `status: "already_running"` answer (the
 * person already has a live run of the playbook on the subject, one live run
 * per object): NOTHING started. `session` is the live run to open, `run` its
 * newest ledger row (null for an agent's draft that waits for the person),
 * `reason` why nothing started. The status literal stays at each return in
 * `run` itself, where `write-door-outcome-contract.test.ts` reads the
 * door's statuses.
 */
function alreadyRunningFields(
  playbookName: string,
  live: {
    session: FocusSession;
    run: PlaybookRun | null;
    reason: AlreadyRunningReason;
  },
  /** The goal criteria this call named: those the live run lacks are said. */
  goalCriterionKeys?: string[],
  on?: "record" | "check"
) {
  const goalCriteria = goalCriteriaNotCarriedLine(
    goalCriterionKeys,
    live.session.criteria
  );
  return {
    ...(goalCriteria ? { goalCriteria } : {}),
    run: live.run,
    session: live.session as FocusSession | null,
    reason: live.reason,
    message: alreadyRunningMessage(playbookName, live.reason, on),
    proposalId: null as string | null,
  };
}

/** The run choice a `playbooks.run` call carries, as its checks read it. */
interface RunChoiceAsked {
  handToAgentId?: string;
  runOn?: "synap_ai";
  remember?: boolean;
  agentUserId?: string;
}

/**
 * RUN CHOICE — refuse a choice this run cannot take (an agent nobody could
 * hand it to, Synap AI on a playbook that runs only on agents, or both at
 * once), and a `remember` that an agent asked for or that names nothing,
 * with exactly the arguments `runPlaybook` resolves the choice with again
 * when the run starts.
 */
async function assertRunChoice(args: {
  input: RunChoiceAsked;
  ctxAgentUserId: string | null | undefined;
  userId: string;
  workspaceId: string;
  playbook: Playbook;
}): Promise<void> {
  const { input } = args;
  if (input.handToAgentId || input.runOn) {
    await resolveRunChoice({
      userId: args.userId,
      workspaceId: args.workspaceId,
      agentUserId: input.agentUserId,
      handToAgentId: input.handToAgentId,
      runOn: input.runOn,
      playbook: args.playbook,
    });
  }
  if (input.remember) {
    if (input.agentUserId || args.ctxAgentUserId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only a person can choose who runs this from now on — an agent cannot.",
        cause: { reasonCode: "PERSON_ONLY" },
      });
    }
    if (!input.runOn && !input.handToAgentId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          'Nothing to remember: pass runOn "synap_ai" or handToAgentId with remember.',
      });
    }
  }
}

/**
 * Remember the person's run choice for this playbook (`remember`, checked by
 * {@link assertRunChoice}) so the next launch does not ask
 * (`readPlaybookRunChoice`). The playbook's own runner comes before a
 * remembered choice: when it names another, the answer is the offer to make
 * this one its runner. Null when nothing is to be remembered.
 */
async function rememberRunChoice(args: {
  input: RunChoiceAsked;
  userId: string;
  playbook: Playbook;
}): Promise<RunnerOffer | null> {
  if (!args.input.remember) return null;
  const remembered: RunChoice = args.input.handToAgentId
    ? { executor: "external-agent", agentUserId: args.input.handToAgentId }
    : { executor: "is-agent" };
  await setRunChoice({
    callerId: args.userId,
    playbookId: args.playbook.id,
    choice: remembered,
  });
  return runnerOfferFor(args.playbook, remembered);
}

// ── Shared input schemas ─────────────────────────────────────────────────────

const executorRefSchema = playbookExecutorSchema;

const linkEndpointTypeSchema = z.enum([
  "playbook",
  "tool",
  "skill",
  "command",
  "session",
  "source",
  "entity",
  "channel",
  "participant",
]);

// The richer JSONB shapes (params/inputStrategy/channelSpec/expectedOutputs)
// conform to @synap/playbooks contracts; stored loosely and validated at the
// domain boundary, so accept them as open JSON here. `stages` is the
// exception — validated by its own schema (../schemas/).
const jsonRecord = z.record(z.string(), z.unknown());

/**
 * The definition fields are the ONE wire schema (`playbookDefinitionSchema`,
 * schemas/playbook-definition.ts) every package / capability / loop door also
 * extends — so a field added to a playbook definition reaches EVERY door, and
 * no door can silently strip `scope` / `stages` again. Only the caller-side
 * fields live here.
 */
export const createInputSchema = playbookDefinitionSchema.extend({
  /** AI attribution — set by AI callers so the governance gate runs the agent ladder. */
  agentUserId: z.string().uuid().optional(),
  source: z.string().optional(),
  reasoning: z.string().optional(),
  /**
   * The id a PROPOSAL promised for this playbook (its `targetId`). The
   * `playbook/create` approval executor passes it so the approved playbook
   * lands under the id the agent was handed — before, the database minted a
   * second id and the proposal's `targetId` named no playbook (live ee96643d →
   * 48e6878a, 2026-10-21). Same contract as `entities.create.proposedEntityId`:
   * an id that already names this workspace's playbook returns it (a replayed
   * approval); any other taken id mints a fresh one.
   */
  proposedPlaybookId: z.string().uuid().optional(),
  executor: executorRefSchema.default("is-agent"),
  /**
   * NO schema default: an unstated status must stay unstated in a PROPOSAL's
   * stored data, so approval can tell "the author asked for draft" (kept) from
   * "the author said nothing" (an approval IS the activation, `playbook/create`
   * executor). A direct, ungated create still lands `draft` (insert below).
   */
  status: playbookStatusSchema.optional(),
  /**
   * Layer-2 "context skill" — an AI-generated HOW-to-run-this-playbook
   * instruction (Markdown). Persisted as a non-runnable `instruction` skill and
   * linked to the playbook via a `documents` edge; the executor prepends its
   * body to the kickoff. The CALLER generates the body (this mutation stays
   * LLM-free). Optional — omit for playbooks whose goalTemplate is sufficient.
   */
  contextSkill: z
    .object({
      name: z.string().max(200).optional(),
      body: z.string().min(1).max(20000),
    })
    .optional(),
});

/**
 * The ONE fold of the process declarations, as a tRPC refusal: an activator
 * with no subject kind is a BAD_REQUEST, not a stored rule that would fire on
 * every entity.
 */
function foldProcessDeclarationsOrRefuse(
  def: Parameters<typeof foldProcessIntoSubjectProfile>[0]
): Record<string, unknown> | undefined {
  try {
    return foldProcessIntoSubjectProfile(def) ?? undefined;
  } catch (err) {
    if (err instanceof ProcessDeclarationError) {
      throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
    }
    throw err;
  }
}

/**
 * A playbook's links and steps must not start each other in a loop
 * (`findPlaybookLinkCycle`): refused at the write door, before the gate,
 * over the definition as it will be stored.
 */
async function assertNoPlaybookLinkCycle(self: {
  id: string | null;
  name: string;
  workspaceId: string | null;
  subjectProfile: unknown;
  stages: unknown;
}): Promise<void> {
  const { activators } = readPlaybookProcess(self.subjectProfile);
  // A playbook nothing new starts (no link, no step that uses one, and on a
  // create no id another step could use) can close no loop: no read.
  const starts =
    activators.some((a) => a.on === "run_ended") ||
    (Array.isArray(self.stages) &&
      self.stages.some((s) => !!(s as { uses?: unknown } | null)?.uses));
  if (!starts && self.id === null) return;
  const cycle = await findPlaybookLinkCycle({ ...self, activators });
  if (cycle) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: playbookLinkCycleMessage(cycle),
    });
  }
}

/** The retired `schedule` input as the activator it says (`foldScheduleInput`), or refused. */
function foldScheduleOrRefuse(
  schedule: unknown,
  subjectProfile: unknown
): z.infer<typeof updateInputSchema>["subjectProfile"] {
  const folded = foldScheduleInput(schedule, subjectProfile);
  if ("error" in folded) {
    throw new TRPCError({ code: "BAD_REQUEST", message: folded.error });
  }
  return (folded.subjectProfile ?? undefined) as z.infer<
    typeof updateInputSchema
  >["subjectProfile"];
}

/**
 * This write is a pod start's own (a template or capability reconcile), with
 * nobody accepting anything: its activator pass may start nothing. Set on the
 * context by those passes only; no client can.
 */
const startPassOf = (
  ctx: unknown
): { atStart?: true; triggers?: TriggersOnUpdate; ownerUserId?: string } => {
  const { atStart, templateTriggers, rulesOwnerUserId } = ctx as {
    /** An approved request's own person: whose the rules it makes are. */
    rulesOwnerUserId?: string | null;
    atStart?: boolean;
    /** A template's update of this playbook (`reconcileInstalledPlaybook`). */
    templateTriggers?: TriggersOnUpdate;
  };
  return {
    ...(atStart === true ? { atStart: true as const } : {}),
    ...(templateTriggers ? { triggers: templateTriggers } : {}),
    ...(rulesOwnerUserId ? { ownerUserId: rulesOwnerUserId } : {}),
  };
};

/** The agent acting in this request: the supplied one, else the ambient one. */
const actingAgentOf = (supplied: string | null | undefined) =>
  supplied ?? getActingAgentUserId();

/**
 * Converge a playbook's activator rules after its definition or status landed
 * — through the ONE non-fatal wrapper (`convergePlaybookActivatorsSafely`).
 */
async function convergeActivatorsAfterWrite(
  playbookId: string,
  actor: {
    userId: string;
    agentUserId?: string | null;
    atStart?: true;
    triggers?: TriggersOnUpdate;
    ownerUserId?: string;
  }
): Promise<string[]> {
  const { convergePlaybookActivatorsSafely } =
    await import("../services/playbooks/playbook-activators.js");
  return convergePlaybookActivatorsSafely({ playbookId, ...actor });
}

/**
 * An approved request that records nobody (`rulesOwnerUserId` null) may not
 * make or change a rule: refused before anything is written. A playbook with
 * none, and none declared, has nothing to refuse.
 */
async function refuseRulesOfNobody(
  ctx: unknown,
  playbook: { id: string | null; subjectProfiles: unknown[]; schedule: unknown }
): Promise<void> {
  if ((ctx as { rulesOwnerUserId?: string | null }).rulesOwnerUserId !== null)
    return;
  let hasRules =
    !!playbook.schedule ||
    playbook.subjectProfiles.some(
      (p) => readPlaybookProcess(p).activators.length > 0
    );
  if (!hasRules && playbook.id) {
    const { activatorSeedTemplate, rulesOfSeedTemplate, workerSeedTemplate } =
      await import("../services/playbooks/playbook-activators.js");
    hasRules =
      (await rulesOfSeedTemplate(activatorSeedTemplate(playbook.id))).length >
        0 ||
      (await rulesOfSeedTemplate(workerSeedTemplate(playbook.id))).length > 0;
  }
  if (hasRules) throw requestOfNobody();
}

/** What a refused compare-and-set says (`updateInputSchema.expectedVersion`). */
function playbookVersionConflictMessage(
  read: number,
  stored: number | null
): string {
  return stored === null
    ? `This playbook changed while your change was being saved (you read version ${read}): read it again.`
    : `This playbook changed since you read it (it is at version ${stored}, you read version ${read}): read it again.`;
}

/** Playbook fields a proposal carries that are not definition content. */
const NOT_EDITED_KEYS = new Set([
  "id",
  "expectedVersion",
  "__editBase",
  "agentUserId",
  "source",
  "reasoning",
]);

/**
 * The base of a playbook edit as the playbook stands now: a fingerprint per
 * field it writes, and its stage list per stage (`stagesEditBase`).
 */
function playbookEditBase(
  existing: Record<string, unknown>,
  input: Record<string, unknown>
): EditBase {
  const fields = Object.keys(input).filter(
    (k) => input[k] !== undefined && !NOT_EDITED_KEYS.has(k) && k !== "stages"
  );
  return {
    ...editBaseOf(existing, fields),
    ...(input.stages !== undefined ? stagesEditBase(existing.stages) : {}),
  };
}

/**
 * Check an approved edit against its base: CONFLICT when a field it writes
 * changed since. Returns the stage list merged onto the current one when the
 * edit writes stages (else `null`).
 */
function playbookEditOnBase(
  existing: Record<string, unknown>,
  input: Record<string, unknown>,
  base: EditBase
): unknown[] | null {
  assertUnchangedSinceBase("playbook", existing, withoutStagesBase(base));
  if (input.stages === undefined || !hasStagesBase(base)) return null;
  const merged = mergeStagesOnBase(existing.stages, input.stages, base);
  if (!merged.ok) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `STALE_REVISION: this playbook changed since the edit was proposed (${merged.changed.join(", ")}). Not overwritten: ask for the change again against the current version.`,
    });
  }
  return merged.stages;
}

export const updateInputSchema = z.object({
  id: z.string().uuid(),
  /**
   * Compare-and-set: the definition `version` the caller read (`playbooks.get`
   * / `playbooks.process`). When it is no longer the stored one, somebody
   * else changed the definition since, and the write is refused (`CONFLICT`)
   * rather than laid over their change: `stages` REPLACES the stored list, so
   * a form opened on an older read would drop the stages or words it never
   * saw. Checked on load, and again in the UPDATE itself. Never part of a
   * proposal's payload: a proposed edit is judged by its reviewer.
   */
  expectedVersion: z.number().int().positive().optional(),
  /**
   * The base a PROPOSED edit was filed on (`services/proposals/edit-base`):
   * stamped by the gate, replayed by the `playbook/update` executor. The
   * approval writes each touched field only if it still holds its base, and
   * merges a stage list stage by stage onto the current one (finding
   * 4f3db0c9). `__`: server-stamped, never drawn on the review card.
   */
  __editBase: z.record(z.string(), z.string()).optional(),
  agentUserId: z.string().uuid().optional(),
  source: z.string().optional(),
  reasoning: z.string().optional(),
  name: z.string().min(1).max(500).optional(),
  description: z.string().optional(),
  goalTemplate: z.string().min(1).max(5000).optional(),
  /** REPLACES the param list — see `playbookParamsInputSchema`. */
  params: playbookParamsInputSchema.optional(),
  inputStrategy: jsonRecord.optional(),
  channelSpec: jsonRecord.optional(),
  /** See `playbookExpectedOutputSchema` — `ask` is parsed, the rest loose. */
  expectedOutputs: z.array(playbookExpectedOutputSchema).optional(),
  /** See `createInputSchema.stages` — validated, `category` required. */
  stages: playbookStagesSchema.optional(),
  /** See `createInputSchema.criteria`. */
  criteria: playbookCriteriaSchema.optional(),
  /**
   * See `playbookDefinitionSchema.tools` — REPLACES the list (the same
   * all-optional PATCH contract `params` has), the ONE door's schema.
   */
  tools: playbookToolsSchema.optional(),
  /** DEPRECATED input, folded into `tools` (`foldPlaybookTools`). */
  requiredIntents: playbookRequiredIntentsSchema.optional(),
  /** See `playbookGuidanceSchema` — REPLACES the declared list, same schema. */
  guidance: playbookGuidanceSchema.optional(),
  /** See `playbookDefinitionSchema.subjectProfile` — the same schema. */
  subjectProfile: playbookSubjectProfileSchema.optional(),
  /** See `playbookDefinitionSchema.activators` — folded into `subjectProfile`. */
  activators: playbookActivatorsSchema.optional(),
  /** See `playbookDefinitionSchema.humanOnlyStatuses` — folded likewise. */
  humanOnlyStatuses: humanOnlyStatusesSchema.optional(),
  /** RETIRED input, folded into a `schedule` activator (`schemas/playbook-schedule.ts`). */
  schedule: playbookScheduleInputSchema.optional(),
  executor: executorRefSchema.optional(),
  status: playbookStatusSchema.optional(),
  /** See `createInputSchema.scope`. */
  scope: playbookScopeSchema.optional(),
  /** See `playbookDefinitionSchema.runner` — REPLACES it; `null` clears. */
  runner: playbookRunnerSchema.nullable().optional(),
  /** See `playbookDefinitionSchema.requires` — REPLACES the set. */
  requires: requiresSchema.optional(),
  /** See `playbookDefinitionSchema.work` — REPLACES it. */
  work: playbookWorkSchema.optional(),
  /**
   * A PATCH shallow-merged onto the row's `metadata` bag (keys not named are
   * kept) — the same contract views/skills/automations `.update` honour. It is
   * how the template reconcile advances a playbook's `metadata.marketSource`
   * baseline through this governed door instead of a raw UPDATE. Parsed with
   * the create door's schema, so a `triggers` list is checked the same way
   * (`playbookTriggersSchema`).
   */
  metadata: playbookMetadataSchema.optional(),
});

/**
 * A REVISION of a still-pending playbook proposal (`playbook/create` or
 * `playbook/update`), validated with exactly what its approval will run: the
 * procedure's own input schema over the revised payload, then the shared
 * {@link assertPlaybookDefinitionWritable} (over the stored row, for an
 * update). Called by the shared revise core (`mergeProposalRevision`), so a
 * bad revised stage or goal is refused at revise time — on every revise door —
 * instead of landing as an approval failure later.
 */
export async function assertRevisedPlaybookPayload(
  changeType: "create" | "update",
  payload: Record<string, unknown>
): Promise<void> {
  const parsed = (
    changeType === "create" ? createInputSchema : updateInputSchema
  ).safeParse(payload);
  if (!parsed.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: parsed.error.issues
        .map((i) => `${i.path.join(".") || "playbook"}: ${i.message}`)
        .join("; "),
    });
  }
  const database = await getDb();
  let previous: Playbook | undefined;
  if (changeType === "update") {
    previous = (await database.query.playbooks.findFirst({
      where: eq(playbooks.id, (parsed.data as { id: string }).id),
    })) as Playbook | undefined;
    if (!previous) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "The playbook this proposal edits no longer exists.",
      });
    }
  }
  const data = parsed.data as {
    goalTemplate?: unknown;
    params?: unknown;
    subjectProfile?: unknown;
    criteria?: unknown;
    metadata?: unknown;
    stages?: unknown;
    activators?: unknown;
  };
  await assertPlaybookDefinitionWritable(
    database,
    {
      goalTemplate: data.goalTemplate,
      params: data.params,
      subjectProfile: data.subjectProfile,
      criteria: data.criteria,
      metadata: data.metadata,
      stages: data.stages,
      activators: data.activators,
      // An update names its row's space; a pending create's payload may carry
      // it (else the kind is read as the pod sees it, pod-wide first).
      workspaceId:
        previous?.workspaceId ??
        (typeof payload.workspaceId === "string" ? payload.workspaceId : null),
    },
    previous
  );
}

// ── Links sub-router (read-only) ─────────────────────────────────────────────

const linksRouter = router({
  /**
   * The ONE query that powers a detail page's "related" panel + the capability
   * graph: every edge touching (type, id) on either end.
   */
  getFor: protectedProcedure
    .input(
      z.object({
        type: linkEndpointTypeSchema,
        id: z.string(),
      })
    )
    .query(async ({ ctx, input }) => {
      // Scoped to the caller's visible workspaces (incl. pod-wide) in the service.
      return getLinksFor(ctx.userId, input.type, input.id);
    }),
});

// ── Capabilities sub-router (read-only adapter) ──────────────────────────────

const capabilitiesRouter = router({
  /**
   * The unified capability read-model for the active workspace (tools + skills
   * + commands today; builtin IS tools deferred to a later slice).
   */
  list: workspaceProcedure.query(async ({ ctx }) => {
    return listCapabilities({
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
    });
  }),
});

// ── Capability grants sub-router (polymorphic grant management) ──────────────

const GRANT_KINDS = ["secret", "tool", "skill", "command"] as const;

const capabilityGrantsRouter = router({
  /**
   * List capability grants across ALL grantable kinds (tool · skill · command ·
   * secret) the caller can see, each enriched with the granted capability's
   * display name. Generalizes `secretsVault.listAllGrants` (secret-only) so the
   * polymorphic grants the applier seeds become LISTABLE. Visibility = pod-wide
   * grants + grants in the caller's workspaces.
   */
  list: protectedProcedure
    .input(z.object({ kind: z.enum(GRANT_KINDS).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      const memberships = await db.query.workspaceMembers.findMany({
        where: eq(workspaceMembers.userId, ctx.userId),
        columns: { workspaceId: true },
      });
      return listCapabilityGrants({
        visibleWorkspaceIds: memberships.map((m) => m.workspaceId),
        kind: input?.kind,
      });
    }),

  /**
   * Revoke a capability grant (sets `revokedAt`). Owner/pod-admin gated PER kind:
   *   - workspace-scoped grant → caller must be owner of that workspace;
   *   - pod-wide grant (null workspaceId) → caller must be pod-admin;
   *   - secret grant → caller must own the secret (mirrors the secrets-vault path).
   * Idempotent — re-revoking is a no-op. REUSES the same `vault_grants` table and
   * the shared owner/pod-admin gates (`getWorkspaceRole` / `requirePodAdmin`); it
   * does NOT duplicate `secretsVault.revokeGrant`, which stays for the per-secret
   * surface.
   */
  revoke: protectedProcedure
    .input(z.object({ grantId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const grant = await db.query.vaultGrants.findFirst({
        where: eq(vaultGrants.id, input.grantId),
        columns: {
          id: true,
          grantableType: true,
          grantableId: true,
          grantedTo: true,
          workspaceId: true,
          revokedAt: true,
        },
      });
      if (!grant)
        throw new TRPCError({ code: "NOT_FOUND", message: "Grant not found" });

      // Owner/pod-admin gate, keyed off the LOADED grant (never caller input).
      if (grant.grantableType === "secret") {
        // Secret grant — caller must own the underlying secret (same gate as
        // secretsVault.revokeGrant), so the two surfaces agree.
        const secret = await db.query.secrets.findFirst({
          where: and(
            eq(secrets.id, grant.grantableId),
            eq(secrets.userId, ctx.userId)
          ),
          columns: { id: true },
        });
        if (!secret)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Not your secret",
          });
      } else if (grant.workspaceId) {
        const role = await getWorkspaceRole(ctx.userId, grant.workspaceId);
        if (role !== "owner") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only workspace owners can revoke capability grants.",
          });
        }
      } else {
        // Pod-wide (null-workspace) grant — pod-level privileged action.
        await requirePodAdmin(ctx.userId);
      }

      if (!grant.revokedAt) {
        await db.transaction(async (tx) => {
          await tx
            .update(vaultGrants)
            .set({ revokedAt: new Date() })
            .where(eq(vaultGrants.id, input.grantId));
          // The grant's "runs without asking" is an approval row (decision
          // D2): revoking the grant takes back the auto row on exactly its
          // agent × action × space, so the agent asks again.
          if (grant.grantableType !== "secret") {
            await revokeGrantApprovalRows(tx, [grant]);
          }
        });

        auditLog({
          subjectType: "capability_grant",
          action: "revoke",
          phase: "completed",
          subjectId: grant.grantableId,
          userId: ctx.userId,
          workspaceId: grant.workspaceId ?? undefined,
          data: { grantId: input.grantId, grantableType: grant.grantableType },
        });
      }

      return { success: true };
    }),
});

// ── Playbook automations sub-router (first-class, editable composition) ──────
//
// A playbook composes N automations. Historically expressed ONLY as read-only
// `automation --member_of--> playbook` `links` edges; `playbook_automations`
// (0179) promotes that to a first-class, editable, ordered, role-tagged set
// (packages/database/src/schema/playbook-automations.ts). These procedures are
// the first EDITABLE surface for that composition — until now only the
// automation-trigger-matcher worker read it. Auth mirrors this router's other
// write procedures: load-by-id, `assertWorkspaceWrite` on the LOADED
// workspaceId (never caller input) — see `update` above.
const playbookAutomationsRouter = router({
  /** List a playbook's composed automations, joined + ordered by sortOrder. */
  listAutomations: protectedProcedure
    .input(z.object({ playbookId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      // Visibility gate — same pattern as `get`.
      const playbook = await scopedDb(
        AccessContext.from(ctx)
      ).findFirst<Playbook>(playbooks, {
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      const database = await getDb();
      const rows = await database
        .select({
          id: automations.id,
          name: automations.name,
          triggerType: automations.triggerType,
          role: playbookAutomations.role,
          sortOrder: playbookAutomations.sortOrder,
        })
        .from(playbookAutomations)
        .innerJoin(
          automations,
          eq(playbookAutomations.automationId, automations.id)
        )
        .where(eq(playbookAutomations.playbookId, input.playbookId))
        .orderBy(asc(playbookAutomations.sortOrder));

      return rows;
    }),

  /**
   * Compose an automation into a playbook. Write-gate on the LOADED playbook's
   * workspaceId (mirrors `update`), plus an explicit IDOR guard that
   * the automation itself is visible in that same workspace (or pod-wide) —
   * mirrors `resolveVisibleSubjectId` above. Governance-gated as a playbook
   * "update" (composition is a playbook-shape change).
   */
  addAutomation: protectedProcedure
    .input(
      z.object({
        playbookId: z.string().uuid(),
        automationId: z.string().uuid(),
        role: z.string().optional(),
        sortOrder: z.number().int().optional(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();

      // 1. Load the playbook by id ONLY — never trust a caller-supplied workspaceId.
      const playbook = await database.query.playbooks.findFirst({
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      // 2. Write-gate on the LOADED playbook's workspaceId.
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: playbook.workspaceId,
      });

      // 3. IDOR guard: the automation being composed in must be visible in the
      // playbook's own workspace (or pod-wide) — otherwise a caller with write
      // access to playbook A could splice in an automation from workspace B.
      const automation = await database.query.automations.findFirst({
        where: eq(automations.id, input.automationId),
      });
      if (
        !automation ||
        !usableInSpace(
          { ...automation, sharedWith: null },
          playbook.workspaceId
        )
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Automation ${input.automationId} not found in this workspace`,
        });
      }

      // 4. Governance membrane — same verb/subject as update.
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: playbook.workspaceId,
        subjectType: "playbook",
        action: "update",
        source: input.source,
        reasoning: input.reasoning,
        data: {
          id: input.playbookId,
          name: playbook.name,
          addAutomationId: input.automationId,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Composing automation into playbook proposed for review"
          ),
          proposalId: perm.proposalId,
        };
      }

      // 5. The ONE link (0425): the join row. The legacy
      // `automation --member_of--> playbook` edge is no longer written.
      await addPlaybookAutomation(database, {
        playbookId: input.playbookId,
        automationId: input.automationId,
        role: input.role ?? null,
        sortOrder: input.sortOrder ?? null,
      });

      return {
        status: "added" as const,
        message: "Automation composed into playbook",
        proposalId: null as string | null,
      };
    }),

  /**
   * Remove an automation from a playbook's composition. Same write-gate +
   * governance contract as `addAutomation`.
   */
  removeAutomation: protectedProcedure
    .meta(
      doorMeta({
        class: "governed",
        act: "record.change",
        target: { on: "row", table: "playbooks", field: "playbookId" },
      })
    )
    .input(
      z.object({
        playbookId: z.string().uuid(),
        automationId: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();

      const playbook = await database.query.playbooks.findFirst({
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: playbook.workspaceId,
      });

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: playbook.workspaceId,
        subjectType: "playbook",
        action: "update",
        source: input.source,
        reasoning: input.reasoning,
        data: {
          id: input.playbookId,
          name: playbook.name,
          removeAutomationId: input.automationId,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Removing automation from playbook proposed for review"
          ),
          proposalId: perm.proposalId,
        };
      }

      await database
        .delete(playbookAutomations)
        .where(
          and(
            eq(playbookAutomations.playbookId, input.playbookId),
            eq(playbookAutomations.automationId, input.automationId)
          )
        );

      await database
        .delete(links)
        .where(
          and(
            eq(links.fromType, "automation"),
            eq(links.fromId, input.automationId),
            eq(links.toType, "playbook"),
            eq(links.toId, input.playbookId),
            eq(links.linkType, "member_of")
          )
        );

      return {
        status: "removed" as const,
        message: "Automation removed from playbook",
        proposalId: null as string | null,
      };
    }),
});

/**
 * Enrollment shapes exposed to the frontend (contract with the parallel
 * enrollment-UI agent — field names are load-bearing, do not rename).
 */
export interface EnrollmentRow {
  entityId: string;
  entityName: string;
  stepKey: string | null;
  stepLabel: string | null;
  status: string;
}

export interface FunnelStep {
  stepKey: string;
  label: string;
  /** Closed rollup category — resolved via `resolveStageCategory` (legacy-safe). */
  category: PlaybookStageCategory;
  count: number;
}

/**
 * Read a playbook's stored `stages` jsonb for DISPLAY. Tolerant on purpose: a
 * stage stored before `category` existed must still render, so the category
 * comes from `resolveStageCategory` — the ONE place that default lives — rather
 * than being re-derived here.
 */
function readStoredStages(
  stored: unknown
): Array<{ key: string; name: string; category: PlaybookStageCategory }> {
  if (!Array.isArray(stored)) return [];
  return (stored as Array<{ key: string; name: string }>).map((stage) => ({
    key: stage.key,
    name: stage.name,
    category: resolveStageCategory(stage),
  }));
}

/**
 * `step_state` is jsonb with no fixed shape yet (0180_playbook_enrollments.sql
 * added the column ahead of any writer — the "firing" behavior that advances
 * an enrollment's step is a later wave). By convention with the rest of the
 * playbook runtime (focus_sessions.currentStage is the flat analog), this
 * reads a `{ currentStep: string }` shape when present and falls back to null
 * — i.e. every enrollment is stepKey=null until that wave ships.
 */
function deriveStepKey(stepState: unknown): string | null {
  if (
    stepState &&
    typeof stepState === "object" &&
    "currentStep" in stepState &&
    typeof (stepState as { currentStep?: unknown }).currentStep === "string"
  ) {
    return (stepState as { currentStep: string }).currentStep;
  }
  return null;
}

const playbookEnrollmentsRouter = router({
  /** List a playbook's enrolled entities, joined for display + current step. */
  list: protectedProcedure
    .input(z.object({ playbookId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      // Visibility gate — same pattern as `listAutomations`.
      const playbook = await scopedDb(
        AccessContext.from(ctx)
      ).findFirst<Playbook>(playbooks, {
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      const stages = readStoredStages(playbook.stages);
      const stageLabelByKey = new Map(stages.map((s) => [s.key, s.name]));

      const database = await getDb();
      const rows = await database
        .select({
          entityId: playbookEnrollments.entityId,
          entityName: entities.title,
          status: playbookEnrollments.status,
          stepState: playbookEnrollments.stepState,
        })
        .from(playbookEnrollments)
        .innerJoin(entities, eq(playbookEnrollments.entityId, entities.id))
        .where(eq(playbookEnrollments.playbookId, input.playbookId))
        .orderBy(asc(playbookEnrollments.enrolledAt));

      const result: EnrollmentRow[] = rows.map((row) => {
        const stepKey = deriveStepKey(row.stepState);
        return {
          entityId: row.entityId,
          entityName: row.entityName ?? "",
          stepKey,
          stepLabel: stepKey ? (stageLabelByKey.get(stepKey) ?? null) : null,
          status: row.status,
        };
      });

      return result;
    }),

  /**
   * Braze-style funnel: one row per declared stage (template steps once),
   * each carrying a live count of active enrollments currently at that step.
   * Every stage is included even at count 0 so the funnel shape is stable.
   */
  funnel: protectedProcedure
    .input(z.object({ playbookId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const playbook = await scopedDb(
        AccessContext.from(ctx)
      ).findFirst<Playbook>(playbooks, {
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      const stages = readStoredStages(playbook.stages);

      const database = await getDb();
      const activeEnrollments = await database
        .select({ stepState: playbookEnrollments.stepState })
        .from(playbookEnrollments)
        .where(
          and(
            eq(playbookEnrollments.playbookId, input.playbookId),
            eq(playbookEnrollments.status, "active")
          )
        );

      const countByStepKey = new Map<string, number>();
      for (const row of activeEnrollments) {
        const stepKey = deriveStepKey(row.stepState);
        if (!stepKey) continue;
        countByStepKey.set(stepKey, (countByStepKey.get(stepKey) ?? 0) + 1);
      }

      const result: FunnelStep[] = stages.map((stage) => ({
        stepKey: stage.key,
        label: stage.name,
        category: stage.category,
        count: countByStepKey.get(stage.key) ?? 0,
      }));

      return result;
    }),

  /**
   * Enroll an entity into a playbook. Write-gate on the LOADED playbook's
   * workspaceId (mirrors `addAutomation`), plus an explicit IDOR guard —
   * reuses `resolveVisibleSubjectId` (module-level above) to verify the
   * entity is visible in the playbook's own workspace (or pod-wide) before
   * binding, since `entityId` has no FK (see schema/playbook-enrollments.ts).
   */
  enroll: protectedProcedure
    .input(
      z.object({
        playbookId: z.string().uuid(),
        entityId: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();

      // 1. Load the playbook by id ONLY — never trust a caller-supplied workspaceId.
      const playbook = await database.query.playbooks.findFirst({
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      // 2. Write-gate on the LOADED playbook's workspaceId.
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: playbook.workspaceId,
      });

      // 3. IDOR guard: the entity being enrolled must be visible in the
      // playbook's own workspace (or pod-wide) — mirrors `addAutomation`'s
      // automation-visibility check above (playbooks.ts:371-386), via the
      // shared `resolveVisibleSubjectId` helper (playbooks.ts:67-84).
      const visibleEntityId = await resolveVisibleSubjectId(
        database,
        input.entityId,
        playbook.workspaceId,
        ctx.userId
      );
      if (!visibleEntityId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Entity ${input.entityId} not found in this workspace`,
        });
      }

      // 4. Governance membrane — same verb/subject as addAutomation/update.
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: playbook.workspaceId,
        subjectType: "playbook",
        action: "update",
        source: input.source,
        reasoning: input.reasoning,
        data: {
          id: input.playbookId,
          name: playbook.name,
          enrollEntityId: visibleEntityId,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Enrolling entity into playbook proposed for review"
          ),
          proposalId: perm.proposalId,
        };
      }

      // Re-enroll after unenroll: unenroll soft-cancels the row (unique on
      // playbookId+entityId), so onConflictDoNothing would silently no-op a
      // later re-enroll. Reactivate on conflict instead — keep existing
      // stepState (progress), don't reset it.
      await database
        .insert(playbookEnrollments)
        .values({
          playbookId: input.playbookId,
          entityId: visibleEntityId,
          status: "active",
          stepState: {},
        })
        .onConflictDoUpdate({
          target: [
            playbookEnrollments.playbookId,
            playbookEnrollments.entityId,
          ],
          set: { status: "active", updatedAt: new Date() },
        });

      return {
        status: "enrolled" as const,
        message: "Entity enrolled into playbook",
        proposalId: null as string | null,
      };
    }),

  /**
   * Unenroll an entity from a playbook. Soft (status='cancelled') rather than
   * a hard delete, so the funnel/history stays reconstructable — mirrors the
   * lifecycle-status convention already used by focus_sessions.status.
   */
  unenroll: protectedProcedure
    .input(
      z.object({
        playbookId: z.string().uuid(),
        entityId: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();

      const playbook = await database.query.playbooks.findFirst({
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: playbook.workspaceId,
      });

      // Governance membrane — same verb/subject as addAutomation/enroll.
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: playbook.workspaceId,
        subjectType: "playbook",
        action: "update",
        source: input.source,
        reasoning: input.reasoning,
        data: {
          id: input.playbookId,
          name: playbook.name,
          unenrollEntityId: input.entityId,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Unenrolling entity from playbook proposed for review"
          ),
          proposalId: perm.proposalId,
        };
      }

      await database
        .update(playbookEnrollments)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(
          and(
            eq(playbookEnrollments.playbookId, input.playbookId),
            eq(playbookEnrollments.entityId, input.entityId)
          )
        );

      return {
        status: "unenrolled" as const,
        message: "Entity unenrolled from playbook",
        proposalId: null as string | null,
      };
    }),
});

// ── Playbooks router ─────────────────────────────────────────────────────────

/**
 * Refuse a `subjectProfile` that names a kind/role slug no profile resolves.
 *
 * MEASURED DEFECT (live, 2026-09-21). The shipped CRM playbook "Qualify a CRM
 * lead" carries `subjectProfile: { profileSlug: "crm-lead" }`, and NO profile
 * with that slug exists in the pod. Nothing ever checked. The playbook is
 * permanently unusable — `matchForEntity` keys candidates off
 * `subjectProfile->>'profileSlug'` (see the matcher below), so a slug that
 * resolves to nothing can never match any entity, and the failure is silent:
 * the playbook simply never appears as a candidate for anything. A second
 * playbook in the same workspace points at `lead`, which IS real but is a
 * ROLE in another workspace — the "two lead models" the dogfood report hit.
 *
 * This is the same class as the twin-slug `finding` bug: a STORED CONFIG
 * references a kind by slug, and nothing validates the reference at write
 * time. Config-over-code only works if the references are checked when they
 * are written; otherwise the config is a dangling pointer nobody can see.
 *
 * Deliberately routed through `assertKnownProfileSlug` — the ONE existing door
 * for "does this slug resolve" (it is what every entity read already uses, and
 * it returns the rows so no second query is needed). A local `profiles WHERE
 * slug = ?` here would be a second implementation of a question that already
 * has an answer.
 *
 * Checked BEFORE the governance gate on purpose: otherwise an agent's bad slug
 * is filed as a proposal that can only fail at approve time, handing the user
 * a review item that was never approvable. Same placement and same reason as
 * the reserved-kind guard in `entities/create.ts`.
 *
 * A `subjectProfile` with no `profileSlug` key is untouched — the column is a
 * free JSON bag and this guard makes no claim about its other contents.
 */
async function assertSubjectProfileResolves(
  db: Parameters<typeof assertKnownProfileSlug>[0],
  subjectProfile: unknown,
  reader?: { userId: string }
): Promise<void> {
  if (!subjectProfile || typeof subjectProfile !== "object") return;
  const slug = (subjectProfile as { profileSlug?: unknown }).profileSlug;
  if (typeof slug !== "string" || slug.length === 0) return;
  // Throws TRPCError NOT_FOUND naming the slug and pointing at list_profiles.
  await assertKnownProfileSlug(db, slug);
  const dedicated = dedicatedSubjectId(subjectProfile);
  if (!dedicated) return;
  // An activator compiles per KIND, so on a playbook dedicated to one record
  // it would fire on every record of the kind. Run it on its record instead.
  const activators = (subjectProfile as { activators?: unknown }).activators;
  if (
    Array.isArray(activators) &&
    activators.some((a) => (a as { on?: unknown } | null)?.on !== "manual")
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A playbook dedicated to one record (subjectProfile.entityId) takes no activator: an activator fires on every record of the kind. Remove the activators, or the dedicated record.",
    });
  }
  // The record is one the writer can read, of the playbook's kind. A
  // revision of a pending proposal names no reader: its approval replays
  // through `update`, which checks it then.
  if (!reader) return;
  const [row] = await db
    .select({ kind: profiles.slug })
    .from(entities)
    .leftJoin(profiles, eq(profiles.id, entities.profileId))
    .where(
      and(
        eq(entities.id, dedicated),
        isNull(entities.deletedAt),
        accessScopeWhere({
          workspaceIdColumn: entities.workspaceId,
          entityIdColumn: entities.id,
          ownerColumn: entities.userId,
          userId: reader.userId,
        })
      )
    )
    .limit(1);
  if (row?.kind !== slug) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `subjectProfile.entityId names no ${resolveObjectNoun(slug).toLowerCase()} you can read`,
    });
  }
}

/**
 * The ONE definition check a playbook write gets BEFORE the governance gate,
 * shared by `create`, `update` (every door: browser, MCP `synap_create_playbook`
 * / `synap_update_playbook`, Hub `POST`/`PATCH /playbooks`) and a revision of a
 * pending playbook proposal (the shared revise core), so a bad definition is
 * refused with the same message wherever it is written:
 *   - a `subjectProfile` the write carries must name a kind that resolves;
 *   - a status the write names (a stage's `subjectStatus` / `onApproved`, an
 *     activator's `status`) must be an option of the kind's declared
 *     lifecycle, judged over what this write INTRODUCES
 *     (see {@link assertStatusesAreOptions});
 *   - the goal's placeholders must be declared in `params` — over the MERGED
 *     row (`previous` = the stored row on update), and only for what this
 *     write INTRODUCES (see {@link assertGoalPlaceholdersDeclared});
 *   - a check's `{ param }` (`windowDays`, a filter's value, `period`,
 *     `reduce`) belongs to a goal template (`metadata.goal`): in any other
 *     playbook nothing would fill it, and the check could never be counted
 *     (`criteriaParamProblems`, as a package's). Over the merged row, when
 *     the write carries `criteria` or `metadata`, and only what it introduces.
 * The field SHAPES are the procedures' own input schemas
 * (`createInputSchema` / `updateInputSchema`); this is what they cannot say.
 */
/**
 * A start's `record` filters compile on its kind: an unknown or a secret field
 * is refused here, never found out when the start fires. One the stored
 * playbook already has never blocks another edit.
 */
async function assertStartRecordsReadable(
  write: { subjectProfile?: unknown; activators?: unknown },
  previous: { subjectProfile?: unknown } | undefined,
  reader: { userId: string } | undefined
): Promise<void> {
  const startsOf = (list: unknown) =>
    (Array.isArray(list) ? list : []).flatMap((a) => {
      const record = (a as { record?: RecordClause } | null)?.record;
      return record ? [record] : [];
    });
  const nested = (sp: unknown) =>
    (sp as { activators?: unknown } | null | undefined)?.activators;
  const records = startsOf(write.activators ?? nested(write.subjectProfile));
  if (records.length === 0) return;
  const before = new Set(
    startsOf(nested(previous?.subjectProfile)).map((r) => JSON.stringify(r))
  );
  const kind = (
    (write.subjectProfile ?? previous?.subjectProfile) as {
      profileSlug?: string;
    } | null
  )?.profileSlug;
  for (const record of records) {
    if (before.has(JSON.stringify(record))) continue;
    const refusal = await clauseRefusal(
      { ...(kind ? { profileSlug: kind } : {}), ...record },
      reader?.userId ?? "",
      "activators.record"
    );
    if (refusal) throw new TRPCError({ code: "BAD_REQUEST", message: refusal });
  }
}

export async function assertPlaybookDefinitionWritable(
  database: Parameters<typeof assertKnownProfileSlug>[0],
  write: {
    goalTemplate?: unknown;
    params?: unknown;
    subjectProfile?: unknown;
    criteria?: unknown;
    metadata?: unknown;
    stages?: unknown;
    /** The top-level spelling, when the write is not yet folded (a revision). */
    activators?: unknown;
    /** The space it is written in: its own profile of a kind wins. */
    workspaceId?: string | null;
  },
  previous?: {
    goalTemplate: unknown;
    params: unknown;
    criteria?: unknown;
    metadata?: unknown;
    stages?: unknown;
    subjectProfile?: unknown;
  },
  /** The writer, whose floor a dedicated record is read under. */
  reader?: { userId: string }
): Promise<void> {
  if (write.subjectProfile !== undefined) {
    await assertSubjectProfileResolves(database, write.subjectProfile, reader);
  }
  await assertStartRecordsReadable(write, previous, reader);
  await assertStatusesAreOptions({
    write,
    previous,
    workspaceId: write.workspaceId,
  });
  if (write.criteria !== undefined || write.metadata !== undefined) {
    // An update's `metadata` is a PATCH merged onto the stored bag.
    const stored =
      previous?.metadata && typeof previous.metadata === "object"
        ? (previous.metadata as Record<string, unknown>)
        : undefined;
    const metadata =
      write.metadata === undefined
        ? stored
        : stored && write.metadata && typeof write.metadata === "object"
          ? { ...stored, ...(write.metadata as Record<string, unknown>) }
          : write.metadata;
    // Only what this write INTRODUCES: a stored playbook stays editable,
    // to fix it too (as the goal's placeholders, above).
    const before = new Set(
      previous
        ? criteriaParamProblems({
            criteria: previous.criteria,
            metadata: stored,
          }).map((p) => p.path.join("."))
        : []
    );
    const problems = criteriaParamProblems({
      criteria: write.criteria ?? previous?.criteria,
      metadata,
    }).filter((p) => !before.has(p.path.join(".")));
    if (problems.length > 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `This playbook is no goal template (it has no metadata.goal), so nothing fills a param in its checks: ${problems
          .map((p) => `${p.path.join(".")} ${p.message}`)
          .join("; ")}.`,
      });
    }
  }
  if (!previous) {
    assertGoalPlaceholdersDeclared({
      goalTemplate: write.goalTemplate,
      params: write.params,
    });
  } else if (write.goalTemplate !== undefined || write.params !== undefined) {
    assertGoalPlaceholdersDeclared(
      {
        goalTemplate: write.goalTemplate ?? previous.goalTemplate,
        params: write.params ?? previous.params,
      },
      previous
    );
  }
}

/** The input of the ONE playbook matcher (`matchPlaybooks`). */
const playbookMatchInput = z.object({
  profileSlug: z.string().min(1).optional(),
  // When provided, its live facet-role slugs WIDEN the match set (below);
  // also round-tripped by the caller into `instantiate`/`run` as `subjectId`.
  entityId: z.string().uuid().optional(),
  workspaceId: z.string().uuid(),
  /**
   * What the user said they want (capture note / intent). Ranks the
   * candidates, and is the ONLY reason a subject-less playbook is
   * returned; see `rankRouteCandidates`. Sufficient on its own when
   * `profileSlug` is omitted.
   */
  intentText: z.string().max(2000).optional(),
  /**
   * The caller works inside this project. Never a filter — it only
   * lifts a TRACK template (scope project) above its own session twin
   * (`preferTrackTemplates`). An intent naming "project"/"track" does
   * the same.
   */
  projectId: z.string().uuid().optional(),
  /**
   * `entity-actions` — the entity page's action strip. The pod applies
   * the strip's rules BEFORE the cap, so the client needs no per-row
   * `playbooks.get` and never filters a truncated list: only playbooks in
   * THIS workspace or pod-wide (the lens), with a subject, not a track
   * method (`scope: project`), not pinned (`inputStrategy.kind: pinned`
   * — the pin control is their door), and whose `subjectProfile.filter`
   * PASSES on the entity (an unreadable filter is skipped). Without it
   * (capture ranking), only a filter that FAILS on the entity drops a row.
   */
  purpose: z.enum(["entity-actions"]).optional(),
});

export type PlaybookMatchInput = z.infer<typeof playbookMatchInput>;

/**
 * The ONE playbook matcher: `playbooks.matchForEntity` (UI strips, capture),
 * `playbooks.match` (the New goal flows) and MCP `synap_match_playbooks`
 * (through `matchForEntity`) all rank here, never a second matcher. `ctx`
 * carries the workspace lens the caller already validated.
 */
export async function matchPlaybooks(
  ctx: {
    userId: string;
    agentUserId?: string | null;
    isHubProtocol?: boolean;
    workspaceId: string;
  },
  input: PlaybookMatchInput
) {
  const database = await getDb();
  const visibility = scopedDb(AccessContext.from(ctx)).predicate(playbooks);

  // Build the match set: the passed KIND slug (if any) plus, when an entity
  // is given, its live facet-role slugs (deduped). loadFacetSlugsBatch
  // enforces the canonical facet visibility lens (this workspace's facets +
  // pod-wide, owner-floored), so a caller can only widen the set with
  // facets it can see.
  const matchSlugs: string[] = [];
  if (input.profileSlug) matchSlugs.push(input.profileSlug);
  const facetSlugs: string[] = [];
  if (input.entityId) {
    const facetSlugsByEntity = await loadFacetSlugsBatch(
      database,
      [input.entityId],
      { userId: ctx.userId, workspaceId: ctx.workspaceId }
    );
    for (const slug of facetSlugsByEntity.get(input.entityId) ?? []) {
      if (!matchSlugs.includes(slug)) matchSlugs.push(slug);
      if (slug !== input.profileSlug) facetSlugs.push(slug);
    }
  }

  const rows = await database
    .select()
    .from(playbooks)
    .where(
      and(
        visibility,
        eq(playbooks.status, "active"),
        // When a kind/facet set is named: match those slugs OR a NULL
        // subject (null-subject playbooks stay in the pool). When omitted,
        // skip the subject filter so the pool is every active visible row.
        // NOTE: do NOT use `= ANY(${matchSlugs})` — binding a JS array into
        // the SQL template serializes it as a Postgres array literal, which
        // the pod image's postgres.js driver faults on (same class of gotcha
        // as `sql.json()` — see driver notes). An OR of scalar `=` params is
        // the portable form (mirrors automations.matchForEntity).
        matchSlugs.length > 0
          ? or(
              ...matchSlugs.map(
                (slug) =>
                  drizzleSql`${playbooks.subjectProfile}->>'profileSlug' = ${slug}`
              ),
              isNull(playbooks.subjectProfile)
            )
          : undefined
      )
    )
    .orderBy(desc(playbooks.updatedAt));

  // Ranked with a human-readable `reason` (suggest-and-confirm): intent
  // words (rarity-weighted over this pool) first, then kind, then facet.
  // Ties break by relevance, never by updatedAt (suggest-routes.ts).
  // The subject filter is the pod's to judge (`subjectFilterVerdicts`): read
  // only when a candidate has one. A record the caller cannot see passes none.
  const filtered = input.entityId
    ? (rows as Playbook[]).filter(
        (r) => (r.subjectProfile as { filter?: unknown } | null)?.filter != null
      )
    : [];
  let verdicts: Awaited<ReturnType<typeof subjectFilterVerdicts>> | null = null;
  if (input.entityId && filtered.length > 0) {
    const [seen] = await database
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.id, input.entityId),
          scopedDb(AccessContext.from(ctx)).predicate(entities)
        )
      )
      .limit(1);
    verdicts = seen
      ? await subjectFilterVerdicts({
          recordId: input.entityId,
          userId: ctx.userId,
          playbooks: filtered,
        })
      : new Map(filtered.map((p) => [p.id, "fail" as const]));
  }
  const forStrip = input.purpose === "entity-actions";
  // Usable in the entity's space: home or pod-wide, else a share (whose
  // grants are read only for the rows homed elsewhere).
  const space = input.workspaceId ?? null;
  const homedElsewhere = forStrip
    ? (rows as Playbook[]).filter(
        (r) => !usableInSpace({ ...r, sharedWith: null }, space)
      )
    : [];
  const sharedHere = new Set(
    homedElsewhere.length
      ? (await withSpaceGrants(database, "playbook", homedElsewhere))
          .filter((r) => usableInSpace(r, space))
          .map((r) => r.id)
      : []
  );
  // An OFFER for a record looks at its state, not its kind alone. The entity
  // page's own strip stays the person's menu.
  const unfit =
    input.entityId && !forStrip
      ? await unfitForRecord({
          userId: ctx.userId,
          entityId: input.entityId,
          offered: rows as Playbook[],
        })
      : new Set<string>();
  const applicable = rows.filter((r) => {
    const row = r as Playbook;
    if (unfit.has(row.id)) return false;
    // A playbook dedicated to one record is offered for that record only.
    const dedicated = dedicatedSubjectId(row.subjectProfile);
    if (dedicated && dedicated !== input.entityId?.toLowerCase()) return false;
    const verdict = verdicts?.get(row.id);
    if (verdict) {
      if (verdict === "fail") return false;
      if (forStrip && verdict === "unreadable") return false;
    }
    if (!forStrip) return true;
    const sp = row.subjectProfile as { profileSlug?: unknown } | null;
    return (
      (usableInSpace({ ...row, sharedWith: null }, space) ||
        sharedHere.has(row.id)) &&
      typeof sp?.profileSlug === "string" &&
      row.scope !== "project" &&
      (row.inputStrategy as { kind?: unknown } | null)?.kind !== "pinned"
    );
  });

  const ranked = rankRouteCandidates({
    entity: {
      entityId: input.entityId,
      ...(input.profileSlug ? { profileSlug: input.profileSlug } : {}),
      facetSlugs,
    },
    intentText: input.intentText,
    candidates: applicable.map((p) => ({
      kind: "playbook" as const,
      id: p.id,
      name: p.name,
      // The SAME words synap_find's playbook arm ranks (one definition).
      text: playbookSearchText(p),
      description: p.description,
      triggers: playbookTriggers(p.metadata),
      subjectProfileSlug:
        (p.subjectProfile as { profileSlug?: string } | null)?.profileSlug ??
        null,
      row: p,
    })),
  });

  const MATCH_LIMIT = 20;
  // Scope + its noun ride on every row; under a project/track signal a
  // track template sorts above its session twin (`template-kind.ts`).
  const scoped = ranked
    .filter((r) => r.signals.length > 0)
    .map((r) => ({
      ...r,
      name: r.candidate.row.name,
      ...templateKindFields(r.candidate.row.scope),
    }));
  return preferTrackTemplates(scoped, wantsTrackTemplate(input))
    .slice(0, MATCH_LIMIT)
    .map(({ candidate, score, reason, signals, scope, templateKind }) => ({
      id: candidate.row.id,
      name: candidate.row.name,
      scope,
      templateKind,
      // When to use it, in full: the agent door cuts it
      // (`compactPlaybookMatches`), a UI strip may show it whole.
      description: candidate.row.description ?? null,
      goalTemplate: candidate.row.goalTemplate,
      // The phrases it is for, so a second ranking (the capture follow-up,
      // `load-route-suggestions.ts`) admits a trigger-only match too.
      triggers: candidate.triggers ?? [],
      subjectProfileSlug: candidate.subjectProfileSlug,
      // The workers it declares ("How often?" offers these; [] when none or
      // unreadable), read through the ONE process reader, and whether it
      // runs with no subject (a person-chosen clock is open to it,
      // `howOftenEnable`).
      activators: readPlaybookProcess(candidate.row.subjectProfile)
        .activators satisfies WorkerActivator[],
      runsWithoutSubject: candidate.subjectProfileSlug == null,
      // The DECLARATION (name/type/required/options/default), so a caller
      // choosing a candidate can see what it must supply BEFORE it runs —
      // the match→confirm→run path's whole intake contract.
      params: candidate.row.params,
      executor: candidate.row.executor,
      // What a surface needs to judge and disclose a row without a
      // per-candidate `playbooks.get`.
      workspaceId: candidate.row.workspaceId ?? null,
      inputStrategyKind:
        ((candidate.row.inputStrategy as { kind?: unknown } | null)?.kind as
          string | undefined) ?? null,
      subjectFilter:
        (candidate.row.subjectProfile as { filter?: unknown } | null)?.filter ??
        null,
      forceProposeWrites:
        (
          (candidate.row.metadata as Record<string, unknown> | null)
            ?.governance as { forceProposeWrites?: unknown } | undefined
        )?.forceProposeWrites === true,
      score,
      reason,
      signals,
    }));
}

export const playbooksRouter = router({
  links: linksRouter,
  // Named `capabilityRegistry` (not `capabilities`) to avoid colliding with the
  // pre-existing top-level `capabilities` router in root.ts.
  capabilityRegistry: capabilitiesRouter,
  // Polymorphic grant management (tool|skill|command|secret) — the listable +
  // revocable counterpart to the seeded `vault_grants` the applier issues.
  capabilityGrants: capabilityGrantsRouter,
  // First-class, editable playbook↔automation composition (0179's
  // playbook_automations join table): listAutomations/addAutomation/
  // removeAutomation, nested the same way `links`/`capabilityRegistry` are.
  automations: playbookAutomationsRouter,
  // Entity↔playbook enrollment (0180's playbook_enrollments table):
  // list/funnel/enroll/unenroll, nested the same way `automations` is.
  enrollments: playbookEnrollmentsRouter,

  /**
   * List playbooks on the caller's USER FLOOR (every member workspace +
   * pod-wide rows), most recent first. Visibility enforced via the scopedDb
   * predicate.
   *
   * `protectedProcedure`, NOT `workspaceProcedure`: the predicate is
   * `scopedDb(AccessContext.from(ctx)).predicate(playbooks)` with NO workspace
   * lens, so `ctx.workspaceId` never narrowed this query — the header gate only
   * REFUSED callers who had no active workspace, while returning the same rows
   * to everyone who did. Dropping it changes no result set; it lets a pod-wide
   * surface (Relay) list exactly what `run` — now also pod-wide — can run.
   *
   * There is deliberately NO `playbooks.listAll`: the list/listAll two-door
   * split was COLLAPSED to one floor-first `.list` door, and
   * `access/read-scoping.tripwire.test.ts` fails CI on a new `listAll:`.
   */
  list: protectedProcedure
    .input(
      z
        .object({
          status: playbookStatusSchema.optional(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const database = await getDb();
      const visibility = scopedDb(AccessContext.from(ctx)).predicate(playbooks);

      const rows = await database
        .select()
        .from(playbooks)
        .where(
          and(
            visibility,
            input?.status !== undefined
              ? eq(playbooks.status, input.status)
              : undefined
          )
        )
        .orderBy(desc(playbooks.createdAt), asc(playbooks.id))
        .limit(input?.limit ?? 50);
      // How many (visible) projects run each METHOD as a track — ONE grouped
      // query for the whole page, never one per row. 0 for a playbook no
      // project runs, which includes every session-scoped playbook.
      const usage = await countProjectsUsingMethods(
        rows.filter((r) => r.scope === "project").map((r) => r.id),
        {
          userId: ctx.userId,
          agentUserId: ctx.agentUserId,
          isHubProtocol: ctx.isHubProtocol,
        }
      );
      return (await withPlaybookSchedules(ctx.userId, rows)).map((r) => ({
        ...r,
        projectsUsingCount: usage.get(r.id) ?? 0,
      }));
    }),

  /**
   * Cursor-paginated definition list. The additive procedure avoids changing
   * `list`'s array response while allowing operational inventories to load all
   * visible playbooks without a misleading 100-row ceiling.
   */
  listPage: workspaceProcedure
    .input(
      z
        .object({
          status: playbookStatusSchema.optional(),
          limit: z.number().int().min(1).max(100).default(50),
          cursor: z.string().min(1).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const database = await getDb();
      const visibility = scopedDb(AccessContext.from(ctx)).predicate(playbooks);
      const cursor = input?.cursor
        ? decodeDefinitionCursor(input.cursor)
        : undefined;
      const limit = input?.limit ?? 50;

      const rows = await database
        .select()
        .from(playbooks)
        .where(
          and(
            visibility,
            input?.status !== undefined
              ? eq(playbooks.status, input.status)
              : undefined,
            cursor
              ? or(
                  lt(playbooks.createdAt, new Date(cursor.at)),
                  and(
                    eq(playbooks.createdAt, new Date(cursor.at)),
                    gt(playbooks.id, cursor.id)
                  )
                )
              : undefined
          )
        )
        .orderBy(desc(playbooks.createdAt), asc(playbooks.id))
        .limit(limit + 1);

      const hasNextPage = rows.length > limit;
      const page = hasNextPage ? rows.slice(0, limit) : rows;
      const last = page.at(-1);
      return {
        playbooks: await withPlaybookSchedules(ctx.userId, page),
        nextCursor:
          hasNextPage && last
            ? encodeDefinitionCursor({ at: last.createdAt, id: last.id })
            : null,
      };
    }),

  /**
   * Pod-wide sibling of `listPage`: same cursor contract, same output shape,
   * but `protectedProcedure` — no `X-Workspace-Id` header required. Visibility
   * is UNCHANGED (`scopedDb(AccessContext.from(ctx)).predicate(playbooks)` was
   * already lens-free / pod-wide — `listPage`'s `workspaceProcedure` gate never
   * narrowed the query, it only forced callers to have an active workspace
   * before they could see ANY playbook, including pod-wide ones). This mirrors
   * `automations.listPage` (routers/automations.ts), which is the pod-wide
   * `protectedProcedure` for automations with the identical optional
   * `workspaceId` narrow-only filter. Follows the `list` / `listAll` contract
   * in `.claude/rules/backend-rules.md`.
   */
  listAllPage: protectedProcedure
    .input(
      z
        .object({
          workspaceId: z.string().uuid().nullable().optional(),
          status: playbookStatusSchema.optional(),
          /** Only the playbook with this key in its template (`marketSource.key`). */
          marketKey: z.string().min(1).max(200).optional(),
          limit: z.number().int().min(1).max(100).default(50),
          cursor: z.string().min(1).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const database = await getDb();
      const visibility = scopedDb(AccessContext.from(ctx)).predicate(playbooks);
      const cursor = input?.cursor
        ? decodeDefinitionCursor(input.cursor)
        : undefined;
      const limit = input?.limit ?? 50;

      const rows = await database
        .select()
        .from(playbooks)
        .where(
          and(
            visibility,
            // Narrow-only: a specific workspace still includes pod-wide (NULL)
            // rows, mirroring `automations.listPage`.
            input?.workspaceId
              ? usableInSpaceWhere(playbooks.workspaceId, input.workspaceId, {
                  type: "playbook",
                  id: playbooks.id,
                })
              : undefined,
            input?.status !== undefined
              ? eq(playbooks.status, input.status)
              : undefined,
            input?.marketKey ? eq(playbookKey, input.marketKey) : undefined,
            cursor
              ? or(
                  lt(playbooks.createdAt, new Date(cursor.at)),
                  and(
                    eq(playbooks.createdAt, new Date(cursor.at)),
                    gt(playbooks.id, cursor.id)
                  )
                )
              : undefined
          )
        )
        .orderBy(desc(playbooks.createdAt), asc(playbooks.id))
        .limit(limit + 1);

      const hasNextPage = rows.length > limit;
      const page = hasNextPage ? rows.slice(0, limit) : rows;
      const last = page.at(-1);
      // Each row: the goals its workers serve and how they are doing — for
      // the whole page in a fixed number of reads.
      const served = await playbookGoalsAndHealth({
        userId: ctx.userId,
        playbookIds: page.map((p) => p.id),
      });
      return {
        playbooks: (await withPlaybookSchedules(ctx.userId, page)).map((p) => ({
          ...p,
          servesGoals: served.get(p.id)?.goals ?? [],
          runHealth: served.get(p.id)?.health ?? null,
        })),
        nextCursor:
          hasNextPage && last
            ? encodeDefinitionCursor({ at: last.createdAt, id: last.id })
            : null,
      };
    }),

  /**
   * Match active playbooks whose subject is a given entity profile — the
   * Capture→Session matcher. Given a captured/created entity's `profileSlug`,
   * answer "is there a playbook FOR this kind of thing?" so the capture UI can
   * offer to launch a session bound to that entity (via `instantiate`/`run`).
   *
   * Scoping is IDENTICAL to `list`: `AccessContext.from(ctx)` with no workspace
   * lens → the user floor (all member workspaces + pod-wide globals). This is
   * deliberate — a pod-wide (NULL-workspace) template-seeded playbook MUST match
   * for any workspace's entity, and narrowing to a single workspace lens would
   * drop globals (the `playbooks` VisibilityRule has `includeGlobalsInLens`
   * off).
   *
   * FACET-AWARE (the funnel-entry fix): a captured entity is ONE kind (e.g.
   * `person`) but may wear role-facets (`lead`, `competitor`), and playbooks are
   * keyed to EITHER a kind or a role slug (`subjectProfile.profileSlug`). The
   * capture caller passes only the KIND slug, so a playbook whose subject is a
   * facet-role (`Enrich this lead`, `Qualify this lead`, `Research Competitor`)
   * would never surface. When `entityId` is given we resolve that entity's live
   * facet-role slugs and match on the UNION {passed kind slug} ∪ {facet slugs}.
   * This is what makes the `entityId` input load-bearing (previously accepted
   * only to round-trip into `instantiate`/`run`). Facet reads go through the
   * canonical `loadFacetSlugsBatch` — the SAME workspace-lens + owner-floor door
   * every other facet read uses, never a raw `entity_facets` query.
   *
   * Filter: status='active' AND the access predicate. When `profileSlug` is
   * given, also require a kind/facet match OR a NULL `subjectProfile` (a
   * null-subject playbook like Content OS "Plan Next Content" stays findable
   * when talking about a post). When `profileSlug` is omitted, the pool is
   * every active visible playbook — ranked by `intentText`, not narrowed to
   * null-subject rows. Returns the lean candidate shape; [] when none.
   */
  matchForEntity: workspaceProcedure
    .input(playbookMatchInput)
    .query(({ ctx, input }) => matchPlaybooks(ctx, input)),

  /**
   * "Which playbook would do this?" from the person's words — the New goal
   * flows. The SAME matcher and the SAME envelope as MCP
   * `synap_match_playbooks` (`matchPlaybooks` + `compactPlaybookMatches`:
   * default 5 rows, a row carried by a shared word alone dropped, the goal
   * text cut at 200 chars). Suggestions only: nothing runs.
   *
   * The space lens: `workspaceId`, else the request's `X-Workspace-Id`, else
   * the caller's first member space, named back as `workspaceId` with
   * `autoPicked: true` (pod-wide playbooks match whatever the lens).
   */
  match: protectedProcedure
    .input(
      z.object({
        intentText: z.string().trim().min(1).max(2000),
        workspaceId: z.string().uuid().optional(),
        projectId: z.string().uuid().optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MATCH_PLAYBOOKS_MAX_LIMIT)
          .optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const named = input.workspaceId ?? ctx.workspaceId ?? undefined;
      const workspaceId =
        named ?? (await listMemberWorkspaces(ctx.userId))[0]?.id;
      if (!workspaceId) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "You are in no space yet: playbooks are matched inside a space.",
        });
      }
      await assertWorkspaceUsable(ctx.userId, workspaceId);
      const rows = await matchPlaybooks(
        { ...ctx, workspaceId },
        {
          intentText: input.intentText,
          workspaceId,
          ...(input.projectId ? { projectId: input.projectId } : {}),
        }
      );
      return {
        playbooks: compactPlaybookMatches(rows, input.limit),
        workspaceId,
        autoPicked: named === undefined,
      };
    }),

  /**
   * Get a single playbook by id. Workspace visibility enforced structurally
   * via scopedDb.findFirst.
   */
  get: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const row = await scopedDb(AccessContext.from(ctx)).findFirst<Playbook>(
        playbooks,
        { where: eq(playbooks.id, input.id) }
      );

      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.id} not found`,
        });
      }

      const [scheduled] = await withPlaybookSchedules(ctx.userId, [row]);
      return {
        ...scheduled!,
        /** Visible projects running this method as a track (0 unless project-scoped). */
        projectsUsingCount:
          row.scope === "project"
            ? await countProjectsUsingMethod(row.id, {
                userId: ctx.userId,
                agentUserId: ctx.agentUserId,
                isHubProtocol: ctx.isHubProtocol,
              })
            : 0,
      };
    }),

  /**
   * How this playbook's runs went, for the CALLER's sessions (sessions are
   * owner-private): runs closed / evaluated / reopened, pass rate per
   * criterion, how often a person overrode the judge, escalations. Derived on
   * read — no table. The one derivation, shared with the weekly lessons
   * scanner: `@synap/jobs/utils/playbook-scorecard`.
   */
  scorecard: protectedProcedure
    .input(z.object({ playbookId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const row = await scopedDb(AccessContext.from(ctx)).findFirst<Playbook>(
        playbooks,
        { where: eq(playbooks.id, input.playbookId) }
      );
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }
      return computePlaybookScorecard(await getDb(), {
        playbookId: row.id,
        userId: ctx.userId,
      });
    }),

  /**
   * ONE process, whole (Process wave plan 0adf8352, W2): the playbook seen as
   * a Process — definition, what starts it, steps, checks, what it moves, its
   * needs with coverage, its skills, its runs and health — composed by the ONE
   * process read (`services/playbooks/process-read.ts`), the same read the Hub
   * REST door and MCP `synap_list_playbooks({ playbookId })` return. A part
   * that could not be read is named in `unavailable`, never answered empty.
   * Contract: `@synap-core/types/processes` `ProcessRead`.
   */
  process: protectedProcedure
    .input(z.object({ playbookId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const read = await readProcess(processReaderOf(ctx), input.playbookId);
      if (!read) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }
      return read;
    }),

  /**
   * A space's process index (`ProcessIndex`): the cards (`ProcessSummary`)
   * and the automations outside any process, or every visible one when no
   * space is named (`null` = pod-wide only). User-floored. Archived
   * playbooks and automations are left out.
   */
  processes: protectedProcedure
    .input(
      z
        .object({ workspaceId: z.string().uuid().nullable().optional() })
        .optional()
    )
    .query(async ({ ctx, input }) =>
      listProcesses(processReaderOf(ctx), {
        ...(input?.workspaceId !== undefined
          ? { workspaceId: input.workspaceId }
          : {}),
      })
    ),

  /**
   * Create a new playbook. Governance-gated: AI callers (agentUserId set) route
   * through checkPermissionOrPropose; on "proposed" the row is NOT written.
   */
  create: workspaceProcedure
    .input(createInputSchema)
    .mutation(async ({ ctx, input }) => {
      // Decode an agent's XML-escaped name once, at the one create door —
      // see `entities/create.ts` for the full rationale.
      if (input.name) input.name = decodeHtmlEntities(input.name);
      // The process declarations (`activators`, `humanOnlyStatuses`) are stored
      // INSIDE `subjectProfile` — folded ONCE, here, so the gate payload, the
      // approval replay and the insert all carry the same stored shape.
      input.subjectProfile = foldProcessDeclarationsOrRefuse(input);
      if (input.schedule) {
        input.subjectProfile = foldScheduleOrRefuse(
          input.schedule,
          input.subjectProfile ?? null
        );
      }
      delete input.schedule;
      await refuseRulesOfNobody(ctx, {
        id: null,
        subjectProfiles: [input.subjectProfile],
        schedule: null,
      });
      await assertNoPlaybookLinkCycle({
        id: input.proposedPlaybookId ?? null,
        name: input.name,
        workspaceId: ctx.workspaceId ?? null,
        subjectProfile: input.subjectProfile,
        stages: input.stages,
      });
      // Dangling `subjectProfile` slugs and goal placeholders no run will
      // fill are refused here, before the gate.
      await assertPlaybookDefinitionWritable(
        await getDb(),
        {
          goalTemplate: input.goalTemplate,
          params: input.params,
          subjectProfile: input.subjectProfile,
          criteria: input.criteria,
          metadata: input.metadata,
          stages: input.stages,
          workspaceId: ctx.workspaceId,
        },
        undefined,
        { userId: ctx.userId }
      );
      // The ONE tools list (plan 08e4fba7 decisions 3-4): the deprecated
      // `requiredIntents` and stage `grants` fold into `tools` ONCE, here, so
      // the gate payload, the approval replay and the insert carry the stored
      // shape; a stage list outside the playbook's is refused.
      {
        const folded = foldPlaybookTools(input);
        if (folded.outside.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: describeStageToolsOutside(folded.outside),
          });
        }
        input.tools = folded.tools;
        input.stages = folded.stages as typeof input.stages;
        delete input.requiredIntents;
      }
      // A step naming a tool a run on this pod cannot use is SAVED, with a
      // warning: its runs would refuse to start (`refuseRunMissingTools`).
      const toolWarnings = await runToolsSaveWarnings({
        playbook: {
          name: input.name,
          executor: input.executor ?? null,
          tools: input.tools,
          stages: input.stages,
        },
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
      });
      const warned = toolWarnings.length > 0 ? { warnings: toolWarnings } : {};
      // A step that IS a playbook is checked and PINNED here, before the gate,
      // so the proposal, its approval replay and the row carry the version.
      input.stages = await resolveStageUses({
        stages: input.stages,
        selfId: input.proposedPlaybookId ?? null,
        workspaceId: ctx.workspaceId ?? null,
        visibility: () =>
          scopedDb(AccessContext.from(ctx)).predicate(playbooks),
      });
      // The id this playbook lands under, minted BEFORE the gate and handed to
      // it as `data.id`, so a proposal's `targetId` IS the playbook's id once it
      // is approved (the gate reads `data.id` as the target). See
      // `proposedPlaybookId` above for the replay rules.
      let playbookId = input.proposedPlaybookId ?? randomUUID();
      if (input.proposedPlaybookId) {
        const [taken] = await (
          await getDb()
        )
          .select()
          .from(playbooks)
          .where(eq(playbooks.id, input.proposedPlaybookId))
          .limit(1);
        if (taken) {
          if (
            taken.workspaceId === ctx.workspaceId &&
            taken.status !== "archived"
          ) {
            return {
              playbook: taken as Playbook,
              status: "created" as const,
              message: "Playbook already created under this id — returning it",
              proposalId: null as string | null,
            };
          }
          playbookId = randomUUID();
        }
      }
      const gateOpts = {
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: ctx.workspaceId,
        // The caller's focus session (verified at the door) — files the
        // playbook, or its proposal, under that session.
        sessionId: ctx.sessionId ?? undefined,
        subjectType: "playbook" as const,
        action: "create" as const,
        source: input.source,
        reasoning: input.reasoning,
        // Widened (object-proposal manifest W1): carry the FULL create input so
        // an approved proposal materializes a real playbook via playbooksRouter
        // .create — not just a labelled shell. Only the PROPOSED (pending) row's
        // stored data changes; the granted/direct-create insert below is
        // untouched. goalTemplate is required by createInputSchema, so without
        // this the approve-path materialization would fail zod validation.
        data: {
          id: playbookId,
          name: input.name,
          description: input.description,
          goalTemplate: input.goalTemplate,
          params: input.params,
          inputStrategy: input.inputStrategy,
          channelSpec: input.channelSpec,
          expectedOutputs: input.expectedOutputs,
          stages: input.stages,
          criteria: input.criteria,
          tools: input.tools,
          guidance: input.guidance,
          subjectProfile: input.subjectProfile,
          metadata: input.metadata,
          executor: input.executor,
          status: input.status,
          scope: input.scope,
          runner: input.runner,
          requires: input.requires,
          work: input.work,
          contextSkill: input.contextSkill,
        },
      };

      // IDEMPOTENCY ABOVE THE PROPOSE PATH (AI callers only).
      //
      // The 23505 recovery below protects only the EXECUTE path — an agent whose
      // write routes to a PROPOSAL filed a fresh proposal on every retry, forever
      // (generic `computeProposalDedupHash` can't collapse them: LLM-authored
      // prose in description/goalTemplate/stages hashes differently each run, so
      // NAME is the only stable identity).
      //
      // ORDER IS LOAD-BEARING: dry-run the governance door FIRST and re-throw a
      // deny exactly as the real gate would, BEFORE the existence lookup — a
      // caller who may not write must never learn whether the playbook exists,
      // nor receive its row. Only a caller that would have been permitted (to
      // execute OR to propose) reaches the lookup.
      // The person it is filed for owns it; the agent that wrote it (here, or
      // the proposal an approval replays) is its actor.
      const owner = await ownerAndActor(
        await getDb(),
        ctx.userId,
        input.agentUserId ?? ctx.approvedAuthorAgentUserId
      );
      // An agent files for its person, never for the approver: a person who
      // may not create playbooks here cannot have one filed in their name.
      if (input.agentUserId && ctx.workspaceId) {
        const allowed = await verifyPermission({
          db: await getDb(),
          userId: owner.ownerId,
          workspace: { id: ctx.workspaceId },
          requiredPermission: requiredPermissionFor("create"),
        });
        if (!allowed.allowed) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "The person this agent works for cannot create playbooks in this space.",
          });
        }
      }
      const isAiCaller =
        Boolean(input.agentUserId) ||
        input.source === "ai" ||
        input.source === "intelligence";
      let duplicate: DuplicateCheck | undefined;
      if (isAiCaller) {
        const preview = await previewPermissionDecision(gateOpts);
        if (preview.decision === "deny") {
          throw new TRPCError({ code: "FORBIDDEN", message: preview.reason });
        }
        const existingByName = await findNonArchivedPlaybookByName(
          await getDb(),
          ctx.workspaceId,
          input.name
        );
        if (existingByName) {
          logger.info(
            {
              playbookId: existingByName.id,
              workspaceId: ctx.workspaceId,
              name: input.name,
            },
            "playbooks.create: name already exists — returning existing playbook without filing a proposal"
          );
          return {
            playbook: existingByName,
            status: "created" as const,
            message: "Playbook already exists (idempotent create)",
            proposalId: null as string | null,
          };
        }

        // The same playbook still WAITING for review is a possible twin (the
        // one duplicate door, B2): filed anyway with "looks like X" for the
        // reviewer. The term-overlap refusal that used to sit here is gone —
        // it refused distinct motions that shared words, and agents learned to
        // reword. A meaning-based match comes later.
        duplicate = (
          await findDuplicateCandidates(await getDb(), {
            subject: "playbook",
            userId: ctx.userId,
            name: input.name,
            workspaceId: ctx.workspaceId ?? null,
          })
        ).check;
      }

      const perm = await checkPermissionOrPropose({
        ...gateOpts,
        ...(duplicate
          ? {
              duplicateCheck: duplicate,
              possibleDuplicate: duplicate.status === "possible",
            }
          : {}),
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          playbook: null as Playbook | null,
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Playbook creation proposed for review"
          ),
          proposalId: perm.proposalId,
          ...warned,
        };
      }

      const database = await getDb();

      // Insert with 23505 recovery against playbooks_workspace_name_active_uq
      // (0227). Reconcile/package-apply already peek-then-create; concurrent
      // callers both miss the peek and race the insert — the unique index makes
      // the loser a unique-violation, and we return the winner instead of a 500
      // or a second clone (mirrors insertPendingProposal / rememberFact).
      let created: Playbook;
      let reused = false;
      try {
        created = await database.transaction(async (tx) => {
          const [row] = await tx
            .insert(playbooks)
            .values({
              id: playbookId,
              workspaceId: ctx.workspaceId,
              createdBy: owner.ownerId,
              agentUserId: owner.agentUserId,
              name: input.name,
              description: input.description ?? null,
              goalTemplate: input.goalTemplate,
              params: input.params ?? [],
              inputStrategy: input.inputStrategy ?? { kind: "none" },
              channelSpec: input.channelSpec ?? {},
              expectedOutputs: input.expectedOutputs ?? [],
              stages: input.stages ?? [],
              criteria: input.criteria ?? [],
              tools: input.tools ?? [],
              guidance: input.guidance ?? [],
              subjectProfile: input.subjectProfile ?? null,
              metadata: input.metadata ?? {},
              executor: input.executor,
              status: input.status ?? "draft",
              // NULL, not a defaulted 'session': the column's documented reading
              // is "NULL means session", and writing the default eagerly would
              // make an unstated scope indistinguishable from a chosen one.
              scope: input.scope ?? null,
              runner: input.runner ?? null,
              requires: input.requires ?? [],
              // Absent ⇒ the column default (`work-folder`).
              work: input.work,
            })
            .returning();
          // Version 1 is kept with the row (0416): a step may pin it.
          await recordPlaybookVersion(
            tx,
            row as Playbook,
            input.agentUserId ?? ctx.userId
          );
          return row as Playbook;
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const winner = await findNonArchivedPlaybookByName(
          database,
          ctx.workspaceId,
          input.name
        );
        if (!winner) throw err;
        created = winner;
        reused = true;
        logger.info(
          {
            playbookId: winner.id,
            workspaceId: ctx.workspaceId,
            name: input.name,
          },
          "playbooks.create: unique violation — returning existing non-archived playbook"
        );
      }

      // Side-effects only for a true insert. A 23505 reuse must NOT recompile
      // activator rules or re-attach a context skill (would spam those too).
      if (!reused) {
        warnUnresolvedGoalReferences(created);

        // Declared activators → governed rules (the ONE rule door).
        await convergeActivatorsAfterWrite(created.id, {
          userId: ctx.userId,
          agentUserId: input.agentUserId,
          ...startPassOf(ctx),
        });

        // W6 Layer-2 context skill — persist the AI-generated "how to run this
        // playbook" instruction as a non-runnable `instruction` skill and link it
        // playbook→skill via a non-grant `documents` edge (kept OUT of the
        // grantable/runnable set so it's never executed). Rides the playbook's
        // approval exactly like the activator rules above (this direct-create path
        // is only reached AFTER checkPermissionOrPropose granted).
        //
        // TWO TRUST BOUNDARIES, deliberately separate: approving the PLAYBOOK is
        // not approving arbitrary prose injected into every future kickoff's
        // system prompt. So the executor injects this body ONLY once it is
        // `approved` (is-agent-executor.ts) — which for an agent author means a
        // human must approve the skill separately. Do not "simplify" either side
        // to match the other. Best-effort — never fail the create.
        if (input.contextSkill?.body?.trim()) {
          try {
            const skillId = randomUUID();
            await database.insert(skills).values({
              id: skillId,
              name: input.contextSkill.name ?? `${input.name} — how to run`,
              kind: "instruction",
              body: input.contextSkill.body,
              scope: "workspace",
              workspaceId: ctx.workspaceId,
              userId: owner.ownerId,
              agentUserId: owner.agentUserId,
              status: "active",
              // Born-approved only for a trusted human author (mirrors
              // insertSkillGoverned). An agent-authored body stays unapproved and
              // the executor SKIPS it (is-agent-executor.ts filters on `approved`)
              // until a human approves — this body is system-prompt surface.
              approved: !input.agentUserId,
            });
            await createLinks([
              {
                workspaceId: ctx.workspaceId,
                fromType: "playbook",
                fromId: created.id,
                toType: "skill",
                toId: skillId,
                linkType: "documents",
              },
            ]);
          } catch (err) {
            // Non-fatal: a context-skill hiccup must never fail the playbook
            // create. Logged, not swallowed — otherwise the playbook looks healthy
            // while every run silently misses the HOW it was meant to carry.
            logger.warn(
              { err, playbookId: created.id },
              "playbooks.create: context skill persist failed (non-fatal)"
            );
          }
        }
      }

      return {
        playbook: created,
        // Minimal API surface: still "created" so call sites that only branch on
        // created|proposed keep working. Idempotent create returns the survivor.
        status: "created" as const,
        message: reused
          ? "Playbook already exists (idempotent create)"
          : "Playbook created",
        proposalId: null as string | null,
        ...warned,
      };
    }),

  /**
   * Update an existing playbook. Write-gate: load the row by id alone, gate on
   * the LOADED row's workspaceId (never a caller-supplied value), then route
   * through checkPermissionOrPropose before executing.
   */
  update: protectedProcedure
    .input(updateInputSchema)
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();

      // 1. Load by id ONLY — never trust a caller-supplied workspaceId.
      const existing = await database.query.playbooks.findFirst({
        where: eq(playbooks.id, input.id),
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.id} not found`,
        });
      }

      // 2. Verify membership on the LOADED row's workspace.
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
      });

      // 2'. Compare-and-set (`expectedVersion`): refuse before anything is
      // checked, proposed or written when the definition moved since the read.
      if (
        input.expectedVersion !== undefined &&
        input.expectedVersion !== existing.version
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: playbookVersionConflictMessage(
            input.expectedVersion,
            existing.version
          ),
        });
      }

      // 2''. An approved proposal carries its base: every field it touches must
      // still hold it, and its stage list is merged onto the current one.
      if (input.__editBase) {
        const merged = playbookEditOnBase(existing, input, input.__editBase);
        if (merged) input.stages = merged as typeof input.stages;
      }

      // 2a. A `subjectProfile` patch keeps the stored process keys it does not
      // name (`carryProcessOver`) — the patch REPLACES the jsonb they live in.
      if (input.subjectProfile !== undefined) {
        input.subjectProfile = carryProcessOver(
          input.subjectProfile as Record<string, unknown> | null,
          existing.subjectProfile
        ) as typeof input.subjectProfile;
      }
      // 2b. Fold the process declarations into `subjectProfile` (their storage)
      // over the row's CURRENT subject when the patch does not restate it.
      if (
        input.activators !== undefined ||
        input.humanOnlyStatuses !== undefined
      ) {
        input.subjectProfile = foldProcessDeclarationsOrRefuse({
          subjectProfile:
            input.subjectProfile ??
            (existing.subjectProfile as Record<string, unknown> | null),
          activators: input.activators,
          humanOnlyStatuses: input.humanOnlyStatuses,
        }) as typeof input.subjectProfile;
      }
      if (input.subjectProfile !== undefined) {
        input.subjectProfile = keepDeclaredZones(
          input.subjectProfile as Record<string, unknown> | null,
          existing.subjectProfile
        ) as typeof input.subjectProfile;
      }
      // A `schedule` input (folded) or `null` replaces a schedule still in the
      // retired column: one clock (`clearRetiredSchedule`, in the write below).
      const clearsRetiredSchedule = input.schedule !== undefined;
      if (input.schedule) {
        input.subjectProfile = foldScheduleOrRefuse(
          input.schedule,
          input.subjectProfile ?? existing.subjectProfile
        );
      }
      delete input.schedule;
      // The same edits that converge its rules below.
      if (
        input.subjectProfile !== undefined ||
        input.name !== undefined ||
        (input.status !== undefined && input.status !== existing.status)
      )
        await refuseRulesOfNobody(ctx, {
          id: existing.id,
          subjectProfiles: [existing.subjectProfile, input.subjectProfile],
          schedule: existing.schedule,
        });
      // 2b'. A loop of links / steps is refused (the create door's rule):
      // on a change of what it follows, its steps or its name, and when it
      // becomes active again (an archived playbook was outside the walk).
      if (
        input.subjectProfile !== undefined ||
        input.name !== undefined ||
        input.stages !== undefined ||
        (input.status === "active" && existing.status !== "active")
      ) {
        await assertNoPlaybookLinkCycle({
          id: existing.id,
          name: input.name ?? existing.name,
          workspaceId: existing.workspaceId,
          subjectProfile: input.subjectProfile ?? existing.subjectProfile,
          stages: input.stages ?? existing.stages,
        });
      }

      // 2b. A patch that REPOINTS the subject must name a slug that resolves —
      // same guard and same reason as the create door. Only when the field is
      // actually in the patch: an update that does not mention it must not be
      // refused for a dangling value it did not introduce (that is the create
      // door's job, and refusing here would make an existing broken playbook
      // uneditable — including uneditable to FIX it).
      // 2c. Same rule for the goal's placeholders, over the MERGED row, and
      // only for what THIS patch introduces (see the helper).
      await assertPlaybookDefinitionWritable(
        database,
        {
          goalTemplate: input.goalTemplate,
          params: input.params,
          subjectProfile: input.subjectProfile,
          criteria: input.criteria,
          metadata: input.metadata,
          stages: input.stages,
          workspaceId: existing.workspaceId,
        },
        existing,
        { userId: ctx.userId }
      );
      // 2c'. A step that IS a playbook: checked and PINNED before the gate
      // (same reason as the create door).
      input.stages = await resolveStageUses({
        stages: input.stages,
        selfId: existing.id,
        workspaceId: existing.workspaceId,
        visibility: () =>
          scopedDb(AccessContext.from(ctx)).predicate(playbooks),
      });
      // 2c''. The ONE tools list: fold the deprecated declarations, and refuse
      // a stage list outside the playbook's (the patch's list, else the row's;
      // the patch's stages, else the row's).
      {
        const folded = foldPlaybookTools(
          {
            tools: input.tools,
            requiredIntents: input.requiredIntents,
            stages:
              input.stages ??
              (input.tools !== undefined || input.requiredIntents !== undefined
                ? (existing.stages as Array<Record<string, unknown>>)
                : undefined),
          },
          existing.tools as string[] | null
        );
        if (folded.outside.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: describeStageToolsOutside(folded.outside),
          });
        }
        input.tools = folded.tools;
        if (input.stages !== undefined) {
          input.stages = folded.stages as typeof input.stages;
        }
        delete input.requiredIntents;
      }
      // Same warning as the create door, over the merged row, when the patch
      // touches what decides it.
      const toolWarnings =
        input.tools !== undefined ||
        input.stages !== undefined ||
        input.executor !== undefined
          ? await runToolsSaveWarnings({
              playbook: {
                name: input.name ?? existing.name,
                executor: input.executor ?? existing.executor,
                tools: input.tools ?? existing.tools,
                stages: input.stages ?? existing.stages,
              },
              workspaceId: existing.workspaceId,
              userId: ctx.userId,
            })
          : [];
      let warned = toolWarnings.length > 0 ? { warnings: toolWarnings } : {};

      // 2d. A pin list is an ordered whitelist on metadata. The request's
      // strategy wins over the stored one: writing ids onto a playbook that
      // is not pinned is a bad request, not a proposal. Omitting the key
      // leaves the stored list alone (the metadata merge below).
      if (
        input.metadata !== undefined &&
        Object.prototype.hasOwnProperty.call(
          input.metadata,
          PINNED_ENTITY_IDS_KEY
        )
      ) {
        const parsed = parsePinnedEntityIds(
          input.metadata[PINNED_ENTITY_IDS_KEY]
        );
        if (!parsed.ok) {
          throw new TRPCError({ code: "BAD_REQUEST", message: parsed.message });
        }
        const effectiveStrategy =
          input.inputStrategy !== undefined
            ? input.inputStrategy
            : existing.inputStrategy;
        if (!isPinnedStrategy(effectiveStrategy)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This playbook does not take a pin list.",
          });
        }
        if (parsed.ids.length > 0) {
          const rows = await loadVisibleEntitiesById({
            ids: parsed.ids,
            workspaceId: existing.workspaceId,
            ownerId: ctx.userId,
          });
          const problem = explainPinnedIdRejection(
            parsed.ids,
            rows,
            subjectProfileSlug(
              input.subjectProfile !== undefined
                ? input.subjectProfile
                : existing.subjectProfile
            )
          );
          if (problem) {
            throw new TRPCError({ code: "BAD_REQUEST", message: problem });
          }
        }
      }

      // 3. Governance membrane decides approve vs propose.
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: existing.workspaceId,
        subjectType: "playbook",
        action: "update",
        source: input.source,
        reasoning: input.reasoning,
        // The WHOLE patch, not `{ id, name }`: the `playbook/update` executor
        // replays these fields, and a reviewer shown only a name cannot judge a
        // change to a goal template, a stage list, or the scope that decides
        // what kind of template this is.
        data: {
          id: input.id,
          // The base the approval is checked against (lost update, 4f3db0c9).
          __editBase: input.__editBase ?? playbookEditBase(existing, input),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(input.goalTemplate !== undefined
            ? { goalTemplate: input.goalTemplate }
            : {}),
          ...(input.params !== undefined ? { params: input.params } : {}),
          ...(input.inputStrategy !== undefined
            ? { inputStrategy: input.inputStrategy }
            : {}),
          ...(input.channelSpec !== undefined
            ? { channelSpec: input.channelSpec }
            : {}),
          ...(input.expectedOutputs !== undefined
            ? { expectedOutputs: input.expectedOutputs }
            : {}),
          ...(input.stages !== undefined ? { stages: input.stages } : {}),
          ...(input.criteria !== undefined ? { criteria: input.criteria } : {}),
          ...(input.tools !== undefined ? { tools: input.tools } : {}),
          ...(input.guidance !== undefined ? { guidance: input.guidance } : {}),
          ...(input.subjectProfile !== undefined
            ? { subjectProfile: input.subjectProfile }
            : {}),
          ...(input.executor !== undefined ? { executor: input.executor } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.scope !== undefined ? { scope: input.scope } : {}),
          ...(input.runner !== undefined ? { runner: input.runner } : {}),
          ...(input.requires !== undefined ? { requires: input.requires } : {}),
          ...(input.work !== undefined ? { work: input.work } : {}),
          ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
          // Replayed as `null`: the approval clears the retired column too.
          ...(clearsRetiredSchedule ? { schedule: null } : {}),
        },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          playbook: null as Playbook | null,
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Playbook update proposed for review"
          ),
          proposalId: perm.proposalId,
          ...warned,
        };
      }

      // 4. Execute only after gate approval — build only supplied fields.
      const set: Partial<typeof playbooks.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (input.name !== undefined) set.name = input.name;
      if (input.description !== undefined) set.description = input.description;
      if (input.goalTemplate !== undefined)
        set.goalTemplate = input.goalTemplate;
      if (input.params !== undefined) set.params = input.params;
      if (input.inputStrategy !== undefined)
        set.inputStrategy = input.inputStrategy;
      if (input.channelSpec !== undefined) set.channelSpec = input.channelSpec;
      if (input.expectedOutputs !== undefined)
        set.expectedOutputs = input.expectedOutputs;
      if (input.stages !== undefined) set.stages = input.stages;
      if (input.criteria !== undefined) set.criteria = input.criteria;
      if (input.tools !== undefined) set.tools = input.tools;
      if (input.guidance !== undefined) set.guidance = input.guidance;
      if (input.subjectProfile !== undefined)
        set.subjectProfile = input.subjectProfile;
      if (input.executor !== undefined) set.executor = input.executor;
      if (input.status !== undefined) set.status = input.status;
      if (input.scope !== undefined) set.scope = input.scope;
      if (input.runner !== undefined) set.runner = input.runner;
      if (input.requires !== undefined) set.requires = input.requires;
      if (input.work !== undefined) set.work = input.work;
      if (input.metadata !== undefined)
        set.metadata = {
          ...((existing.metadata as Record<string, unknown> | null) ?? {}),
          ...input.metadata,
        };

      // D3c: bump the monotonic definition version when a definition-affecting
      // field actually changes (compared against the loaded row, so a no-op
      // save doesn't inflate it). The version is stamped into each run's
      // definitionSnapshot so "what ran" can be diffed against "today".
      // Metadata — including the pin list — is not a definition field.
      if (
        definitionVersionChanged(
          set as Record<string, unknown>,
          existing as unknown as Record<string, unknown>
        )
      ) {
        set.version = (existing.version ?? 1) + 1;
      }

      // The version the UPDATE must still find: the caller's read, or for an
      // approved proposal the version its base was checked against above.
      const casVersion =
        input.expectedVersion ??
        (input.__editBase ? existing.version : undefined);

      let updated: Playbook;
      let owedStatus: Awaited<ReturnType<typeof owePlaybookStatusChanges>> = [];
      try {
        updated = await database.transaction(async (tx) => {
          if (clearsRetiredSchedule) {
            const { clearRetiredSchedule } =
              await import("../services/playbooks/retired-schedule.js");
            await clearRetiredSchedule(tx, input.id);
          }
          const [row] = await tx
            .update(playbooks)
            .set(set)
            .where(
              casVersion !== undefined
                ? and(
                    eq(playbooks.id, input.id),
                    eq(playbooks.version, casVersion)
                  )
                : eq(playbooks.id, input.id)
            )
            .returning();
          // The definition moved between the load above and this write: the
          // compare-and-set holds in the UPDATE itself, nothing was written.
          if (!row) {
            throw new TRPCError({
              code: "CONFLICT",
              message: playbookVersionConflictMessage(
                input.expectedVersion ?? existing.version,
                null
              ),
            });
          }
          // A new version is kept in the same transaction (0416): a step
          // pinned at it can run it after the next edit.
          if (set.version !== undefined) {
            await recordPlaybookVersion(
              tx,
              row as Playbook,
              input.agentUserId ?? ctx.userId
            );
          }
          // The status moved: its fact is owed in this same write.
          owedStatus = await owePlaybookStatusChanges(tx, {
            changes: [
              {
                playbookId: input.id,
                from: existing.status,
                to: (row as Playbook).status,
              },
            ],
            userId: ctx.userId,
            workspaceId: existing.workspaceId,
            agentUserId: input.agentUserId,
          });
          return row as Playbook;
        });
      } catch (err) {
        // Name/status transition collided with another non-archived playbook
        // under playbooks_workspace_name_active_uq — surface as CONFLICT, not 500.
        if (isUniqueViolation(err)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `A non-archived playbook named "${input.name ?? existing.name}" already exists in this workspace`,
          });
        }
        throw err;
      }

      await dispatchOwed(owedStatus);
      warnUnresolvedGoalReferences(updated);

      // Activators live in `subjectProfile` (a retired `schedule` input was
      // folded into it above), their rule prose names the playbook, and only
      // an ACTIVE playbook declares them — converge when any of them moved
      // (idempotent otherwise).
      // An agent's request that leaves the playbook not active only retires,
      // which it may not do: that is left to the fact owed above
      // (`builtin:left-playbook-retires-its-starts`), with no warning.
      if (
        (input.subjectProfile !== undefined ||
          input.name !== undefined ||
          (input.status !== undefined && input.status !== existing.status)) &&
        !(actingAgentOf(input.agentUserId) && updated.status !== "active")
      ) {
        const notChanged = await convergeActivatorsAfterWrite(updated.id, {
          userId: ctx.userId,
          agentUserId: input.agentUserId,
          ...startPassOf(ctx),
        });
        if (notChanged?.length)
          warned = { warnings: [...toolWarnings, ...notChanged] };
      }

      return {
        playbook: updated,
        status: "updated" as const,
        message: "Playbook updated",
        proposalId: null as string | null,
        ...warned,
      };
    }),

  /**
   * Archive a playbook (soft state transition → "archived"). Same write-gate +
   * governance contract as update; "archive" is a destructive verb so an
   * agent's archive proposes.
   */
  archive: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();

      const existing = await database.query.playbooks.findFirst({
        where: eq(playbooks.id, input.id),
      });
      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.id} not found`,
        });
      }

      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: existing.workspaceId,
      });

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: existing.workspaceId,
        subjectType: "playbook",
        action: "archive",
        source: input.source,
        reasoning: input.reasoning,
        data: { id: input.id, name: existing.name },
      });

      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          playbook: null as Playbook | null,
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Playbook archive proposed for review"
          ),
          proposalId: perm.proposalId,
        };
      }

      if (existing.status === "archived") {
        return {
          playbook: existing as Playbook,
          status: "archived" as const,
          message: "Playbook already archived",
          proposalId: null as string | null,
        };
      }

      const { archived, owedStatus } = await database.transaction(
        async (tx) => {
          const [row] = await tx
            .update(playbooks)
            .set({ status: "archived", updatedAt: new Date() })
            .where(eq(playbooks.id, input.id))
            .returning();
          return {
            archived: row,
            owedStatus: await owePlaybookStatusChanges(tx, {
              changes: [
                {
                  playbookId: input.id,
                  from: existing.status,
                  to: "archived",
                },
              ],
              userId: ctx.userId,
              workspaceId: existing.workspaceId,
              agentUserId: input.agentUserId,
            }),
          };
        }
      );
      await dispatchOwed(owedStatus);

      // An archived playbook is not live: it declares no live activator (its
      // schedule included). A person's archive retires its start rules now. An
      // agent's own request does not try: it may not change a rule, so the
      // fact owed above has `builtin:left-playbook-retires-its-starts` do it,
      // as the playbook's owner, and nothing here warns that it "works as before".
      if (!actingAgentOf(input.agentUserId)) {
        await convergeActivatorsAfterWrite(archived!.id, {
          userId: ctx.userId,
          agentUserId: input.agentUserId,
        });
      }

      return {
        playbook: archived as Playbook,
        status: "archived" as const,
        message: "Playbook archived",
        proposalId: null as string | null,
      };
    }),

  /**
   * Promote a validated session into a reusable Playbook (runtime → config).
   * Write-gated on the LOADED session's workspace; governance-gated (playbook
   * create). Re-grants the capabilities the session used and records lineage.
   */
  promote: protectedProcedure
    .input(
      z.object({
        sessionId: z.string().uuid(),
        name: z.string().min(1).max(500).optional(),
        description: z.string().optional(),
        agentUserId: z.string().uuid().optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.name) input.name = decodeHtmlEntities(input.name);
      const database = await getDb();

      // Owner floor: focus_sessions are owner-private, and promote now WRITES
      // the session (rename + conversion receipt), so membership alone would
      // let a co-member rename another person's session and arm its revert.
      const session = await database.query.focusSessions.findFirst({
        where: and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, ctx.userId)
        ),
      });
      if (!session) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Session ${input.sessionId} not found`,
        });
      }
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: session.workspaceId,
      });

      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        agentUserId: input.agentUserId,
        workspaceId: session.workspaceId,
        subjectType: "playbook",
        // Split the overloaded `playbook/create` key: raw create (name +
        // executor + goalTemplate) and promote (sessionId → snapshot a session)
        // both used to emit `playbook/create`, so ONE executor could not
        // materialize both. Promote now emits `playbook/promote` → its own clean
        // executor (playbooksRouter.promote). `requiredPermissionFor("promote")`
        // fail-closes to "write" (identical to "create"), so RBAC/governance is
        // unchanged; only the proposalType string (and thus the apply key) forks.
        action: "promote",
        source: input.source,
        reasoning: input.reasoning,
        data: {
          sessionId: input.sessionId,
          name: input.name,
          description: input.description,
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      if ("proposalId" in perm) {
        return {
          playbook: null as Playbook | null,
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Playbook promotion proposed for review"
          ),
          proposalId: perm.proposalId,
        };
      }

      const result = await promoteSessionToPlaybook({
        sessionId: input.sessionId,
        userId: input.agentUserId ?? ctx.userId,
        name: input.name,
        description: input.description,
        agentUserId: input.agentUserId,
      });
      // The project-scope guard is a REFUSAL, not a server fault — it used to
      // throw a bare Error and surface as a 500. BAD_REQUEST carries the typed
      // reason so a caller can branch on it instead of matching prose.
      if (result.status === "refused") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: result.message,
          cause: result.reason,
        });
      }
      return {
        playbook: result.playbook,
        status: "promoted" as const,
        message: "Session promoted to playbook",
        proposalId: null as string | null,
        /**
         * The conversion receipt — `created` (kind/id/name), `renamedFrom` (the
         * session's goal BEFORE the rename) and `undoUntil`. Consumed verbatim
         * by the frontend receipt, which names BOTH sides of the conversion and
         * offers Undo (`focusSessions.revertConversion`).
         */
        receipt: result.receipt,
        reused: result.reused,
      };
    }),

  /**
   * Run a playbook (config → runtime → dispatch). The executor spine (P3):
   * instantiates a session, creates the run channel, records a playbook_run, and
   * dispatches to the playbook's executor (is-agent | external-agent | hybrid).
   *
   * POD-WIDE DOOR (parity with `runPlaybookDoor`, the Hub/MCP door). This is a
   * `protectedProcedure`, NOT a `workspaceProcedure`: the playbook is resolved
   * on the USER FLOOR and the run's write workspace is then derived FROM the
   * playbook through the one ladder `resolvePlaybookRunWriteWorkspace`.
   *
   * Why: `list` (and Relay's picker on top of it) is already pod-wide — its
   * predicate carries no workspace lens — so what a caller can SEE and what it
   * could RUN disagreed. A playbook in workspace A launched while
   * `X-Workspace-Id` said B was filed into B, and `resolveRunnablePlaybook`'s
   * cross-workspace floor threw "playbook <id> not visible in workspace B".
   * The header is now the LAST rung of the ladder (an ambient lens), never the
   * first.
   *
   * Nothing is widened. The playbook read is the same `scopedDb` user floor it
   * always was (`workspaceProcedure` never narrowed it — it only forced a
   * header to exist). Every guard below now runs against the RESOLVED
   * workspace, which is the one the session/channel/run rows actually land in:
   *   - `assertWorkspaceUsable` — membership + not-archived, the same check
   *     `workspaceProcedure` applies, on the resolved workspace.
   *   - `assertWorkspaceWrite`  — the editor+ write floor (strictly stronger
   *     than `workspaceProcedure`'s any-role membership).
   *   - `resolveVisibleSubjectId` — the subject IDOR guard.
   *   - `findUnenabledPlaybookSkills` / `checkPermissionOrPropose` — preflight
   *     and governance.
   * A pod-wide playbook with no explicit/subject/ambient workspace REFUSES
   * (BAD_REQUEST) rather than picking a membership.
   *
   * Governance: editor+ write floor + checkPermissionOrPropose
   * ({ subjectType: "playbook", action: "run" }). On "denied" → 403; on
   * "proposed" → no run is created (the proposal is the record). Only on
   * approval does `runPlaybook` execute.
   */
  run: protectedProcedure
    .input(
      z.object({
        playbookId: z.string().uuid(),
        /**
         * Explicit write lens — the caller NAMING where this run belongs. Tops
         * the ladder. Omit it and the run lands in the playbook's own home.
         */
        workspaceId: z.string().uuid().optional(),
        params: z.record(z.string(), z.unknown()).optional(),
        agentIds: z.array(z.string()).optional(),
        agentUserId: z.string().uuid().optional(),
        /** Subject entity to bind this run to (polymorphic — any entity). */
        subjectId: z.string().uuid().optional(),
        /**
         * The session this run is started FROM (an agent working in session A
         * runs a playbook). Becomes `run --spawned_from--> A` via
         * `recordSessionSpawn` (owner-floored there). Carried on the proposal
         * `data` so an approved run keeps its lineage too.
         */
        parentSessionId: z.string().uuid().optional(),
        /** With parentSessionId: the run is a detour; the parent waits on it. */
        suspendedIntent: z.string().max(400).optional(),
        /**
         * File the run into a PROJECT and, optionally, a TRACK (a method
         * running in that project, 0272). A track names its own project; a
         * mismatch is refused. Validated before anything is proposed or run
         * (`resolveTrackFiling`), and again inside `runPlaybook` on replay.
         */
        projectId: z.string().uuid().optional(),
        trackId: z.string().uuid().optional(),
        /**
         * The STAGE of that track the run is filed at (0274). Absent ⇒ the
         * track's current stage; a key the track does not pin is refused.
         * Needs `trackId`.
         */
        trackStage: z.string().min(1).max(120).optional(),
        /**
         * WHICH of that goal's criteria the run works on, by key: copied onto
         * the run's session, never required there, so a pass counts for it
         * (`goal-run-criteria.ts`). Needs `trackId`; an unknown key is refused
         * with the goal's own.
         */
        goalCriterionKeys: goalCriterionKeysSchema.optional(),
        source: z.string().optional(),
        reasoning: z.string().optional(),
        /**
         * What to do about a `required` param this call did not answer — see
         * `InstantiateInput.onMissingRequired` for the contract. DEFAULT
         * `"refuse"`, because this door's primary caller is a person with a
         * form in front of them; the headless doors (MCP / Hub REST, through
         * `runPlaybookDoor`) pass `"owe"`.
         */
        onMissingRequired: z.enum(["refuse", "owe"]).optional(),
        /**
         * A goal template that replaces the playbook's own `goalTemplate` for
         * THIS run — a rule's `goalOverride`. `@{arg:}` references are
         * substituted against `params` (`resolveGoal`, the spine's one
         * resolver). Optional and additive: absent ⇒ the playbook's goal.
         */
        goalOverride: z.string().trim().min(1).max(4000).optional(),
        /**
         * Which agent answers this run (`agents.slug`, the IS `agentType`).
         * Absent ⇒ the default orchestrator. An unknown slug fails the run in
         * the executor, never silently swaps agents.
         */
        agentType: z.string().trim().min(1).max(120).optional(),
        /**
         * HAND-OFF — the agent user id (`synap_list_agents`) this run is
         * handed to: that agent does the work and the playbook's own executor
         * is not dispatched (`RunPlaybookInput.handToAgentId`). An unknown,
         * paused, foreign or pod-run agent is refused by name before anything
         * is proposed or run, never swapped for the built-in AI. Carried on
         * the proposal `data` so an approved run is handed too.
         */
        handToAgentId: z.string().uuid().optional(),
        /**
         * With `handToAgentId`: the ROLE the agent wears for this run (a
         * personality slug the person can wear, `hand-role.ts`), stored on
         * the run's session with the hand (`handedRole`). Refused
         * (`UNKNOWN_ROLE`) before anything is proposed or run when nobody can
         * wear it, and when the run is handed to no agent.
         */
        role: z.string().trim().min(1).max(200).optional(),
        /**
         * RUN CHOICE for this run: `"synap_ai"` = Synap AI runs it, whatever
         * the person remembered (`RunPlaybookInput.runOn`). Never with
         * `handToAgentId`.
         */
        runOn: z.enum(["synap_ai"]).optional(),
        /**
         * WHO runs this run, in the playbook's own runner grammar
         * (`PlaybookRunner`: an agent, a role, an engine, Synap AI, or an
         * ordered list of fallbacks). Mapped onto `handToAgentId` / `runOn`
         * before anything else (`mapRunnerAtRun`): a role, engine or list is
         * resolved now through the route and the wake marks; nobody it names
         * can take it → refused, never swapped. Never with `handToAgentId` or
         * `runOn`. It beats the playbook's runner and the remembered choice.
         */
        runner: playbookRunnerSchema.optional(),
        /**
         * WHO works each step of this run, by stage key, in the step runner
         * grammar (`"self"`, an agent, a role, an engine, Synap AI, or a list
         * of fallbacks). Kept on the run (`playbook_runs.input`); the stage
         * runner reads it when the step is entered, before the step's own
         * `runner` (`RunPlaybookInput.stageRunners`).
         */
        stageRunners: z
          .record(z.string().trim().min(1).max(120), stageRunnerSchema)
          .optional(),
        /**
         * Remember this run's choice (`runOn` or `handToAgentId`) as the
         * person's for this playbook, so the next launch does not ask
         * (`setRunChoice`, the assignment edge). A PERSON's act: refused for
         * an agent. Remembering is part of running this playbook, so the
         * run's own grant (`playbook.run`) covers it.
         */
        remember: z.boolean().optional(),
        /**
         * TRIAL (the rule lab, design b199a3a4 slice 1b): render each draft in
         * place of the current version it names, on Synap AI, writing
         * nothing; the drafted text is the agent's last reply
         * (`GET /runs/:runId?flowType=playbook` → `playbookDetail.trial`).
         * A person's act: refused for an agent, with `remember` or with
         * `handToAgentId`.
         */
        trial: trialRunInputSchema.optional(),
        /**
         * ONE LIVE RUN PER OBJECT (founder, 2026-11-16): while the caller's
         * person already has a live run of this playbook on `subjectId`, a
         * run answers `status: "already_running"` with that run and starts
         * nothing. With no subject, the goal criteria the run names
         * (`trackId` + `goalCriterionKeys`) are what it is the one live run
         * of. `true` starts a second run anyway (the person's explicit
         * "start another"); that run does not hold the object's live slot.
         * Carried on the proposal `data` so an approved run keeps it.
         */
        startAnother: z.boolean().optional(),
        /**
         * An agent's run stays the person's DRAFT until they accept it, even
         * one that would start at once (a safe run, or one a rule of theirs
         * allows). A person's run is never a draft.
         */
        draft: z.boolean().optional(),
        /**
         * The FRAMED VIEW asking (frame contract 24: a command bar drawn by a
         * renderer cell runs a playbook), as pod admin's frame host stamps
         * it: an IDENTITY, never a trust claim. Its trust is resolved below
         * from the pod's own rows (`resolveViewTrust`) and handed to the gate
         * as the issuer: a view that cannot be proven trusted files a
         * proposal, whoever's session it runs in.
         */
        viewContext: z
          .object({
            viewId: z.string().uuid().optional(),
            typeKey: z.string().max(200).optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.runner !== undefined && (input.handToAgentId || input.runOn)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Choose who runs this run once: runner, or handToAgentId / runOn, not both.",
        });
      }
      if (input.trial) {
        if (input.agentUserId || ctx.agentUserId) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Only a person can try a draft rule (a trial run) — an agent cannot.",
            cause: { reasonCode: "PERSON_ONLY" },
          });
        }
        if (input.remember || input.handToAgentId || input.runner) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "A trial runs once on Synap AI: it takes neither remember nor handToAgentId nor runner.",
          });
        }
      }
      // The playbook must be on the caller's USER FLOOR (every member
      // workspace + pod-wide rows) — unchanged predicate, pod-wide as it
      // always was.
      const playbook = await scopedDb(
        AccessContext.from(ctx)
      ).findFirst<Playbook>(playbooks, {
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }
      // A runner chosen for THIS run becomes the hand-off or Synap AI it
      // names, ONCE, before the checks below read them (`mapRunnerAtRun`).
      if (input.runner !== undefined) {
        const mapped = await mapRunnerAtRun({
          ownerId: ctx.userId,
          runner: input.runner,
          playbook,
          // Before the run's space is resolved below: the explicit, the
          // playbook's or the ambient one, for a `need:` entry of `requires`.
          workspaceId:
            input.workspaceId ??
            playbook.workspaceId ??
            ctx.workspaceId ??
            null,
        });
        if (mapped.handToAgentId) input.handToAgentId = mapped.handToAgentId;
        if (mapped.runOn) input.runOn = mapped.runOn;
        if (mapped.agentType && !input.agentType) {
          input.agentType = mapped.agentType;
        }
        input.runner = undefined;
      }
      // THE ROLE the run's agent wears (`hand-role.ts`): only with a hand,
      // checked against what the person can wear, before anything is filed.
      let handRole: HandedRole | null = null;
      if (input.role !== undefined) {
        if (!input.handToAgentId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: ROLE_WITHOUT_HAND_SENTENCE,
          });
        }
        handRole = await assertHandRole(ctx.userId, input.role);
      }

      const database = await getDb();

      // APPROVED REPLAY — the `playbook/run` executor replays an approved
      // proposal through this door with `ctx.governanceProposalId` set (the
      // internal "a decision exists for this write" channel, never
      // wire-supplied — see `Context`). It still passes `input.agentUserId`, so
      // the session/run/channel are OWNED by the agent that asked. But the
      // governance decision was the approver's: gating the replay on the agent
      // again re-proposed every run filed by an agent whose policy is
      // "propose", so such a proposal could never be approved by anyone.
      const approvedReplay = Boolean(ctx.governanceProposalId);

      // WRITE HOME — the ONE ladder, shared with `runPlaybookDoor`:
      // explicit → playbook home → subject home → ambient header. Never a
      // membership pick.
      let subjectWorkspaceId: string | null | undefined;
      if (!input.workspaceId && !playbook.workspaceId && input.subjectId) {
        const subjectRow = await database.query.entities.findFirst({
          columns: { workspaceId: true },
          where: eq(entities.id, input.subjectId),
        });
        subjectWorkspaceId = subjectRow?.workspaceId ?? null;
      }
      const runWorkspaceId = resolvePlaybookRunWriteWorkspace({
        explicitWorkspaceId: input.workspaceId,
        playbookWorkspaceId: playbook.workspaceId,
        subjectWorkspaceId,
        ambientWorkspaceId: ctx.workspaceId,
      });
      if (!runWorkspaceId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `"${playbook.name}" is a pod-wide playbook, so nothing says which workspace this run belongs to. Pass workspaceId (or a subject entity that has one).`,
        });
      }

      // Usable here: refused at FILING by the run door's own rule
      // (`playbookRunRefusal`, as `resolveRunnablePlaybook` applies it), so no
      // proposal is filed that could only fail once approved.
      const notRunnable = await playbookRunRefusal(
        playbook,
        runWorkspaceId,
        database
      );
      if (notRunnable) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: notRunnable,
        });
      }

      // Membership + not-archived on the RESOLVED workspace — the same gate
      // `workspaceProcedure` applies, moved after resolution because the
      // workspace comes from the playbook, not the header.
      await assertWorkspaceUsable(ctx.userId, runWorkspaceId);

      // Editor+ write floor — running a playbook spawns a session + channel +
      // run (all writes), so require editor+ like the rest of this router.
      await assertWorkspaceWrite(database, ctx.userId, {
        workspaceId: runWorkspaceId,
      });

      // Validate the subject (if any) is visible in the workspace the run will
      // be FILED IN before binding (IDOR guard).
      const subjectId = await resolveVisibleSubjectId(
        database,
        input.subjectId,
        runWorkspaceId,
        ctx.userId,
        playbook
      );

      // ONE LIVE RUN PER OBJECT (founder, 2026-11-16, decisions 1–4): a
      // person's run of this playbook on this subject, without "start
      // another", holds the object's one live slot. While the person already
      // has a live run of it there (an agent's draft waiting for them
      // included), the answer is that run: before anything is checked,
      // proposed or started, so a duplicate is never filed for review either.
      // `runPlaybook` asks again (the approved replay comes back through
      // here) and the 0427 index floors the race. Never for a trial.
      const oneLivePerSubject =
        !input.startAnother && !input.trial && !!subjectId;
      // A run with no object, started from a goal's check, is the one run of
      // that check instead: a second tab gets it back, never a twin.
      const oneLivePerCheck =
        !input.startAnother &&
        !input.trial &&
        !subjectId &&
        !!input.trackId &&
        !!input.goalCriterionKeys?.length;
      if (oneLivePerSubject || oneLivePerCheck) {
        const live = oneLivePerSubject
          ? await findLiveRunOfSubject({
              playbookId: playbook.id,
              subjectId: subjectId!,
              userId: ctx.userId,
            })
          : await findLiveRunOfGoalCriteria({
              playbookId: playbook.id,
              userId: ctx.userId,
              trackId: input.trackId!,
              criterionKeys: input.goalCriterionKeys!,
            });
        if (live) {
          // "Run it this way and remember" is the person's choice for the
          // playbook, not for this click: it is kept although nothing starts
          // (checked exactly as below; person-only, the write floor above
          // already ran). Nothing else is checked or proposed.
          const runChoiceArgs = {
            input,
            userId: ctx.userId,
            playbook,
          };
          if (input.remember) {
            await assertRunChoice({
              ...runChoiceArgs,
              ctxAgentUserId: ctx.agentUserId,
              workspaceId: runWorkspaceId,
            });
          }
          const runnerOffer = await rememberRunChoice(runChoiceArgs);
          return {
            ...alreadyRunningFields(
              playbook.name,
              live,
              input.goalCriterionKeys,
              oneLivePerSubject ? "record" : "check"
            ),
            status: "already_running" as const,
            ...(runnerOffer ? { runnerOffer } : {}),
          };
        }
      }

      // D3 preflight — a playbook that depends on installed-but-not-enabled
      // skills says so BEFORE anything launches (and before a run proposal is
      // filed that would only fail on approval). An agent gets a structured
      // refusal plus one enable request per pack; a human gets the names and
      // the Settings pointer. Nothing is enabled here.
      const unenabledSkills = await findUnenabledPlaybookSkills({
        playbook,
        userId: ctx.userId,
        workspaceId: runWorkspaceId,
      });
      if (unenabledSkills.length > 0) {
        const names = unenabledSkills.map((s) => s.name).join(", ");
        // An APPROVED replay (see `approvedReplay` below) is the person's
        // decision, not the agent's: it files no enable request in the agent's
        // name, and it does not throw either — a thrown error would keep the
        // executor's dispatch claim, so the person could not approve again
        // once the skills are enabled. The executor turns this into its reason.
        if (approvedReplay) {
          return {
            run: null,
            session: null as FocusSession | null,
            status: "blocked" as const,
            message: `"${playbook.name}" uses skills that are not enabled yet: ${names}. Enable them in Tools, then approve again.`,
            proposalId: null as string | null,
            unenabledSkills,
            enableProposals: [] as Awaited<
              ReturnType<typeof proposeCapabilityEnable>
            >,
          };
        }
        if (!input.agentUserId) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `"${playbook.name}" uses skills that are not enabled yet: ${names}. Enable them in Tools, then run it again.`,
          });
        }
        const enableProposals = await proposeCapabilityEnable({
          refused: unenabledSkills,
          userId: ctx.userId,
          workspaceId: runWorkspaceId,
          agentUserId: input.agentUserId,
        });
        const filed = enableProposals.some((o) => o.status === "proposed");
        return {
          run: null,
          session: null as FocusSession | null,
          status: "blocked" as const,
          message: filed
            ? `Nothing ran: "${playbook.name}" uses skills that are not enabled yet (${names}). A request to enable them is waiting for review — run the playbook again after it is approved.`
            : `Nothing ran: "${playbook.name}" uses skills that are not enabled yet (${names}), and the request to enable them could not be filed. Ask the user to enable them (Tools).`,
          proposalId: null as string | null,
          unenabledSkills,
          enableProposals,
        };
      }

      // FILING — refuse a bad project/track BEFORE a proposal is filed for a
      // run that could never land where it says. A track names its project.
      let filedProjectId = input.projectId;
      if (input.trackStage && !input.trackId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "trackStage needs trackId — a stage belongs to a goal.",
        });
      }
      const goalKeys = input.goalCriterionKeys ?? [];
      let goalCriteriaLine: string | undefined;
      if (input.trackId) {
        const filed = await resolveTrackFiling({
          trackId: input.trackId,
          projectId: input.projectId ?? null,
          trackStage: input.trackStage ?? null,
          actor: { userId: ctx.userId },
        });
        filedProjectId = filed.projectId;
        const carried = mergeCriteria(
          pickGoalCriteria(filed.goal, goalKeys),
          collectPlaybookCriteria(playbook)
        );
        // A key the playbook checks differently than the goal is said; an
        // agent's run that names none is told which are open.
        if (playbook.executor !== "generate") {
          goalCriteriaLine =
            goalChecksDifferLine(filed.goal, carried) ??
            (input.agentUserId && !approvedReplay
              ? await openGoalCriteriaLine(filed.goal, carried)
              : undefined);
        }
      } else if (goalKeys.length > 0) {
        pickGoalCriteria(null, goalKeys);
      } else if (input.projectId) {
        const visible = await loadVisibleProject(
          database,
          input.projectId,
          ctx.userId
        );
        if (!visible) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Project not found",
          });
        }
      }

      // RUN CHOICE — refused BEFORE a proposal is filed (same placement as
      // FILING above).
      await assertRunChoice({
        input,
        ctxAgentUserId: ctx.agentUserId,
        userId: ctx.userId,
        workspaceId: runWorkspaceId,
        playbook,
      });

      // TOOLS — refuse a run whose tools lack what a step declares BEFORE a
      // proposal is filed for a run that could never start (`runPlaybook`
      // asks it again when the run starts, the approved replay included).
      if (declaresStepTools(playbook)) {
        const choice = await resolveRunChoice({
          userId: ctx.userId,
          workspaceId: runWorkspaceId,
          agentUserId: input.agentUserId,
          handToAgentId: input.handToAgentId,
          runOn: input.runOn,
          playbook,
        });
        await refuseRunMissingTools({
          playbook,
          workspaceId: runWorkspaceId,
          userId: ctx.userId,
          handedToAgent: choice.handOff !== null,
          executor: choice.runOn.executor,
        });
      }

      const heldWhole =
        !!input.agentUserId &&
        !approvedReplay &&
        playbook.executor !== "generate";
      // SAFE RUN (founder decision 6207d8da, 22 Dec 2026): an agent's run on
      // the pod's own data and AI, with no outside tool, no hand-off and no
      // nested playbook, starts at once (`isSafeAgentRun`). Decided HERE,
      // before the check: a safe run is not held whole, so the agent's "asks
      // before every change" (rung 5) still proposes it; `runPlaybook` asks
      // again and holds it if it is no longer safe. `draft` keeps the hold.
      // A named agent is a hand-off, never safe: not resolved a second time
      // (`assertRunChoice` above already did).
      const safeRun =
        heldWhole &&
        !input.draft &&
        !input.trial &&
        !input.handToAgentId?.trim()
          ? await (async () => {
              try {
                const choice = await resolveRunChoice({
                  userId: ctx.userId,
                  workspaceId: runWorkspaceId,
                  agentUserId: input.agentUserId,
                  runOn: input.runOn,
                  playbook,
                });
                return await isSafeAgentRun({
                  db: database,
                  playbook,
                  userId: ctx.userId,
                  handedOff: choice.handOff !== null,
                });
              } catch {
                // Unknown → held, as before.
                return false;
              }
            })()
          : false;
      // A framed view's run: its trust from the pod's own rows, never from
      // the call (an approved replay's decision was the approver's).
      const viewIssuer =
        input.viewContext && !approvedReplay
          ? await (
              await import("../services/view-trust-service.js")
            ).resolveViewTrust(input.viewContext, ctx.userId, runWorkspaceId)
          : undefined;
      const perm = await checkPermissionOrPropose({
        userId: ctx.userId,
        // The approver's own check on an approved replay (see `approvedReplay`);
        // the agent's otherwise. Attribution is unaffected: `runPlaybook`
        // below still receives `input.agentUserId`.
        agentUserId: approvedReplay ? undefined : input.agentUserId,
        workspaceId: runWorkspaceId,
        subjectType: "playbook",
        action: "run",
        // An untrusted framed view always proposes (rung 4b).
        ...(viewIssuer ? { issuer: viewIssuer } : {}),
        // B6: an agent's own run is HELD as the person's draft by `runPlaybook`
        // below and starts only when they accept it — that accept is the ask,
        // so the engine's plain default does not file a second one (dogfood
        // e3c39721 §5: the draft was unreachable). Floors and rules above the
        // default still propose. Not on a replay: its approval was the accept.
        ...(input.agentUserId && !approvedReplay ? { heldAsDraft: true } : {}),
        // Held WHOLE only when `runPlaybook` holds it: a one-shot
        // (`executor: "generate"`) makes its model call at once, so an agent
        // whose writes need approval must still be asked (rung 5).
        // A safe run starts at once: not held whole (see `safeRun`).
        ...(heldWhole && !safeRun ? { heldBeforeAnyEffect: true } : {}),
        // Pre-approval (founder, 10 Nov 2026): a rule a person made for THIS
        // playbook at THIS version may lift that hold; the grant then says so
        // (`preApprovedByRuleId`). A broad rule never does.
        ruleSubject: {
          id: playbook.id,
          version: playbook.version,
          forUserId: ctx.userId,
        },
        ...(filedProjectId ? { projectId: filedProjectId } : {}),
        source: input.source,
        reasoning: input.reasoning,
        /**
         * The RUN ARGUMENTS ride with the proposal, not just the target.
         *
         * They used to be dropped here, and the approval executor could not
         * recover them from anywhere — so it refused every parameterised
         * playbook outright (`executors/playbook.ts`, which says so in its own
         * header). That was the honest choice while the arguments were lost:
         * starting a session under a goal with `{}` substituted into it is
         * worse than not starting one. But it meant the governed path — the
         * DEFAULT for every agent — could not run any playbook that declares
         * params, which is 14 of the ones installed on this pod.
         *
         * `params` feeds both `resolveInputItems` and the goalTemplate
         * substitution, `subjectId` becomes `focus_sessions.subjectEntityId`
         * ("onboard Acme" vs "onboard nobody"), and `agentIds` are the extra
         * agents on the run channel. Storing them is what lets the executor
         * replay the run the caller actually asked for.
         */
        data: {
          playbookId: input.playbookId,
          name: playbook.name,
          ...(input.params ? { params: input.params } : {}),
          ...(input.subjectId ? { subjectId: input.subjectId } : {}),
          ...(input.agentIds?.length ? { agentIds: input.agentIds } : {}),
          ...(input.parentSessionId
            ? { parentSessionId: input.parentSessionId }
            : {}),
          ...(input.parentSessionId && input.suspendedIntent
            ? { suspendedIntent: input.suspendedIntent }
            : {}),
          ...(filedProjectId ? { projectId: filedProjectId } : {}),
          ...(input.trackId ? { trackId: input.trackId } : {}),
          // The stage the run was proposed AT — re-validated by the replay.
          ...(input.trackId && input.trackStage
            ? { trackStage: input.trackStage }
            : {}),
          // The goal's criteria it works on — re-read by the replay.
          ...(goalKeys.length > 0 ? { goalCriterionKeys: goalKeys } : {}),
          // A gated run keeps the goal + agent it was asked with.
          ...(input.goalOverride ? { goalOverride: input.goalOverride } : {}),
          ...(input.agentType ? { agentType: input.agentType } : {}),
          // A gated run is handed to the agent it was asked to be handed to.
          ...(input.handToAgentId
            ? { handToAgentId: input.handToAgentId }
            : {}),
          // ...in the role it was asked to wear (`handedRole`; the approval
          // drops one archived since and says so: `roleAtApproval`).
          ...(input.handToAgentId && handRole ? { handedRole: handRole } : {}),
          ...(input.runOn ? { runOn: input.runOn } : {}),
          ...(input.stageRunners ? { stageRunners: input.stageRunners } : {}),
          // A gated trial stays a trial once approved.
          ...(input.trial ? { trial: input.trial } : {}),
          // A gated "start another" stays one once approved.
          ...(input.startAnother ? { startAnother: true } : {}),
        },
      });
      if ("denied" in perm && perm.denied) {
        throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
      }
      // The person's choice is remembered once the run is allowed, before it
      // starts, so this run already follows it and the next launch does not
      // ask (`readPlaybookRunChoice`).
      const runnerOffer = await rememberRunChoice({
        input,
        userId: ctx.userId,
        playbook,
      });
      if ("proposalId" in perm) {
        return {
          run: null,
          session: null as FocusSession | null,
          status: "proposed" as const,
          message: proposedMessageFor(
            perm.proposalType,
            "Playbook run proposed for review"
          ),
          proposalId: perm.proposalId,
          ...(goalCriteriaLine ? { goalCriteria: goalCriteriaLine } : {}),
          ...(runnerOffer ? { runnerOffer } : {}),
        };
      }

      // Declared params that were not satisfied are a REFUSAL the caller can
      // act on (fill the form), never a 500 — the same reason `PromoteResult`
      // carries a typed refusal. Handled with `.catch` rather than a
      // `try`/`let` pair so this stays the ONE assigned runPlaybook call in
      // this file, which `severed-approval-doors.test.ts` (6b) anchors on (and
      // counts) when it proves this door passes no `idempotentBySubject`.
      const started = await runPlaybook({
        playbookId: input.playbookId,
        workspaceId: runWorkspaceId,
        userId: ctx.userId,
        params: input.params,
        agentIds: input.agentIds,
        agentUserId: input.agentUserId,
        subjectId,
        ...(input.parentSessionId
          ? { parentSessionId: input.parentSessionId }
          : {}),
        ...(input.parentSessionId && input.suspendedIntent
          ? { suspendedIntent: input.suspendedIntent }
          : {}),
        ...(filedProjectId ? { projectId: filedProjectId } : {}),
        ...(input.trackId ? { trackId: input.trackId } : {}),
        ...(input.trackId && input.trackStage
          ? { trackStage: input.trackStage }
          : {}),
        ...(goalKeys.length > 0 ? { goalCriterionKeys: goalKeys } : {}),
        ...(input.onMissingRequired
          ? { onMissingRequired: input.onMissingRequired }
          : {}),
        ...(input.goalOverride
          ? { goalTemplateOverride: input.goalOverride }
          : {}),
        ...(input.agentType ? { agentType: input.agentType } : {}),
        ...(input.handToAgentId ? { handToAgentId: input.handToAgentId } : {}),
        ...(input.handToAgentId && handRole ? { handRole: handRole.slug } : {}),
        ...(input.runOn ? { runOn: input.runOn } : {}),
        ...(input.stageRunners ? { stageRunners: input.stageRunners } : {}),
        ...(input.trial ? { trial: input.trial } : {}),
        // A run asked to stay a draft is held, whatever rule allows it.
        ...(input.agentUserId && !input.draft && "preApprovedByRuleId" in perm
          ? { preApprovedByRuleId: perm.preApprovedByRuleId }
          : {}),
        ...(safeRun ? { safeRun: true } : {}),
        // One live run per object: this door's person run holds the slot
        // (see `oneLivePerSubject` above). Only this door sets it.
        ...(oneLivePerSubject ? { oneLivePerSubject: true } : {}),
      }).catch((err: unknown) => {
        if (err instanceof PlaybookParamsError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      });
      const { run, session, parentLink, skipped, held, heldBecause, handedTo } =
        started;
      const goalFiling =
        "goalFiling" in started ? started.goalFiling : undefined;

      // A live run was found by the spine (the read above raced it, or a
      // concurrent start won the insert): nothing started, the live run is
      // the answer — never "Playbook run started" with no run.
      if (started.alreadyRunning) {
        return {
          ...alreadyRunningFields(
            playbook.name,
            {
              session: started.session,
              run: started.run,
              reason: started.alreadyRunning.reason,
            },
            input.goalCriterionKeys
          ),
          status: "already_running" as const,
          ...(runnerOffer ? { runnerOffer } : {}),
        };
      }

      // ONE-SHOT (`executor: "generate"`): no session. The draft was filed as
      // a proposal on the subject, answered here at once so the app shows it
      // inline (approve, edit or reject) — `generated` names the proposal, its
      // review link and the run that made it.
      if (started.generated) {
        return {
          run,
          session: null as FocusSession | null,
          status: "generated" as const,
          message: started.generated.reused
            ? `A draft of "${started.generated.section}" already waits for review.`
            : `Drafted "${started.generated.section}" for review.`,
          proposalId: started.generated.proposalId as string | null,
          generated: started.generated,
        };
      }

      if (skipped !== undefined || session === null) {
        return {
          run: null,
          session: null,
          status: "skipped" as const,
          message:
            skipped === "cooling_down"
              ? "This record's last run failed recently, so another one was not started yet."
              : "No pinned record was ready, and the fallback found nothing.",
          proposalId: null as string | null,
        };
      }

      const goalLine = runGoalFilingLine(goalFiling, session.id);

      // B6: an agent's direct run is the PERSON's draft and does NOT start
      // until they accept it (`runPlaybook` holds it); say so, so the agent
      // tells them — and never reports a run that is not running.
      if (held) {
        return {
          run: null,
          session,
          status: "draft" as const,
          message:
            "Playbook run created as a draft. It belongs to the person and does not start until they accept it in their sessions." +
            (heldBecause ? ` ${PRE_APPROVAL_HELD_LINE[heldBecause]}` : "") +
            handedToLine(handedTo) +
            goalLine,
          proposalId: null as string | null,
          ...(goalCriteriaLine ? { goalCriteria: goalCriteriaLine } : {}),
          ...(parentLink ? { parentLink } : {}),
          ...(handedTo ? { handedTo } : {}),
          ...(goalFiling ? { goalFiling } : {}),
          ...(runnerOffer ? { runnerOffer } : {}),
        };
      }

      return {
        run,
        session,
        status: "running" as const,
        message:
          "Playbook run started" +
          handedToLine(handedTo) +
          (goalLine ? `${handedTo ? "" : "."}${goalLine}` : ""),
        proposalId: null as string | null,
        ...(goalCriteriaLine ? { goalCriteria: goalCriteriaLine } : {}),
        ...(parentLink ? { parentLink } : {}),
        ...(handedTo ? { handedTo } : {}),
        ...(goalFiling ? { goalFiling } : {}),
        ...(runnerOffer ? { runnerOffer } : {}),
      };
    }),

  /**
   * Get the flow graph for a playbook (Option-C model: playbook references an
   * automation that owns the flow definition: its canvas flow, the `flow`
   * row in `playbook_automations`, 0425; a schedule is an activator).
   *
   * If it has one → load that automation's flowDefinition.
   * If NOT set → return a lazy starter graph (NOT persisted) seeded from the
   * playbook's name and goalTemplate. `automationId: null` signals the caller
   * that no automation exists yet.
   */
  /**
   * WHO RUNS IT, for the caller (slice 5a, plan v2 66d229dc): their
   * remembered choice, whether a launch should ask first, the answers to
   * offer (Synap AI first when the playbook allows it, then their agents
   * with each one's wake mark) and what the next run would do, by the same
   * rule the run uses (`readPlaybookRunChoice`).
   */
  runChoice: protectedProcedure
    .input(z.object({ playbookId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const playbook = await scopedDb(
        AccessContext.from(ctx)
      ).findFirst<Playbook>(playbooks, {
        where: eq(playbooks.id, input.playbookId),
      });
      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }
      return readPlaybookRunChoice({ userId: ctx.userId, playbook });
    }),

  /**
   * Choose who runs this playbook for the caller from now on: Synap AI, or one
   * of their agents (`setRunChoice`, the assignment edge, one per person per
   * playbook). A person's choice applies and returns the read the page draws
   * next. An agent or a third-party app (an agent key) may only ASK: its
   * choice is a proposal the person approves once (decision D7,
   * `playbook/set_run_choice`, floored), saved for that person on approval.
   */
  setRunChoice: protectedProcedure
    .input(
      z.object({
        playbookId: z.string().uuid(),
        choice: z.discriminatedUnion("executor", [
          z.object({ executor: z.literal("is-agent") }),
          z.object({
            executor: z.literal("external-agent"),
            agentUserId: z.string().uuid(),
          }),
        ]),
        reasoning: z.string().max(2000).optional(),
      })
    )
    .mutation(({ ctx, input }) => setPlaybookRunChoiceGoverned(ctx, input)),

  getFlow: protectedProcedure
    .input(z.object({ playbookId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      // Load with visibility gate — same pattern as `get`.
      const playbook = await scopedDb(
        AccessContext.from(ctx)
      ).findFirst<Playbook>(playbooks, {
        where: eq(playbooks.id, input.playbookId),
      });

      if (!playbook) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Playbook ${input.playbookId} not found`,
        });
      }

      // Existing automation → return its persisted canvas flow: the
      // playbook's `flow` join row (0425). A schedule is an activator, never
      // a flow.
      const database = await getDb();
      const driverId = await readFlowAutomationId(database, playbook.id);
      if (driverId) {
        const automation = await database.query.automations.findFirst({
          where: eq(automations.id, driverId),
        });
        if (automation) {
          return {
            flowDefinition: automation.flowDefinition as FlowDefinition,
            automationId: automation.id as string,
          };
        }
        // Dangling pointer (automation deleted) — fall through and return starter.
      }

      // No automation yet → return a lazy starter graph (not persisted).
      const triggerId = "trigger-1";
      const commandId = "command-1";
      const starterFlow: FlowDefinition = {
        nodes: [
          {
            id: triggerId,
            type: "trigger",
            position: { x: 250, y: 50 },
            data: {
              triggerType: "manual",
              label: playbook.name,
              config: {},
            },
          },
          {
            id: commandId,
            type: "command",
            position: { x: 250, y: 200 },
            data: {
              commandTitle: playbook.goalTemplate,
              inputMapping: {},
            },
          },
        ],
        edges: [
          {
            id: `${triggerId}-${commandId}`,
            source: triggerId,
            target: commandId,
          },
        ],
      };

      return {
        flowDefinition: starterFlow,
        automationId: null as string | null,
      };
    }),
});
