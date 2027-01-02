/**
 * createFocusSession — shared service behind both Hub REST and MCP adapter.
 *
 * Creates a focus session (goal-bound work session) with governance gating.
 * Idempotent by correlationId. Emits realtime events for browser mirroring.
 */
import {
  ORIGIN_CHANNEL_META_KEY,
  START_STANDING_META_KEY,
} from "./session-metadata.js";
import { objectRoomOf, ownRoomNote } from "./session-room.js";
import { bornAsksFirst } from "../../utils/session-governance.js";
import {
  openStageSession,
  resolveTrackFiling,
  type TrackFiling,
} from "../tracks/tracks-service.js";
import {
  db,
  focusSessions,
  playbooks,
  eq,
  and,
  drizzleSql,
  findClientSession,
  clientKeyScope,
  conversationCwdPatch,
  recordSessionSpawn,
  resolveSessionProjectPlacement,
  resolveSessionWorkspacePlacement,
  workspacePlacementPatch,
  type SessionWorkspaceRung,
  startedByAgentPatch,
  handedRolePatch,
  insertFocusSessionRow,
  sessionDefinitionColumns,
  derivedSessionTitle,
  insertPlaybookRun,
  runHolder,
  starterHolder,
  profiles,
} from "@synap/database";
import {
  checkPermissionOrPropose,
  gateAdmitsWorkspace,
  proposedMessageFor,
  type IssuerTrust,
} from "../../utils/permission-check.js";
import { applySessionWorkspaceMove } from "./move-session-workspace.js";
import { canUserSeeChannel } from "../../utils/channel-visibility.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { ensureSessionChannel } from "./ensure-session-channel.js";
import { findStandingSession } from "./standing-sessions.js";
import { createLogger } from "@synap-core/core";
import {
  getAgentFocusProjectId,
  getAgentFocusWorkspaceId,
} from "../agent-identity-service.js";
import type { ExpectedOutput, SessionCriterion } from "@synap/playbooks";
import {
  readCriteria,
  collectPlaybookCriteria,
  criteriaOverflow,
  describeParamTypeError,
  mergeCriteria,
  readPlaybookParams,
  validatePlaybookParams,
} from "@synap/playbooks";
import {
  sessionCriteriaSchema,
  storedSessionCriteriaSchema,
} from "../../schemas/session-criteria.js";
import { checksForThePerson } from "./own-checks.js";
import {
  goalChecksDifferLine,
  goalCriteriaNotCarriedLine,
  openGoalCriteriaLine,
  pickGoalCriteria,
  withNamedGoalCriteria,
} from "../tracks/goal-run-criteria.js";
import { RUN_PARAMS_METADATA_KEY } from "../playbooks/playbook-lifecycle.js";
import { buildDefinitionSnapshot } from "../playbooks/run-playbook.js";
import {
  matchSessionTemplate,
  type SessionPlaybookCandidates,
} from "./match-session-template.js";
import {
  droppedAskWarnings,
  outputKeyWarnings,
  sanitizeDeclaredOutputs,
  vetAskNextTimeOutputs,
} from "./update-session.js";
import { fileAskList } from "./file-ask-list.js";
import { barePermissionAskRefusal } from "./bare-permission-ask.js";
import { readFittingStart } from "./fitting-start.js";
import {
  withBirthStageSlots,
  writeSessionBirthSubjectMove,
} from "./session-birth.js";
import { playbookSlotsMissingFrom } from "./playbook-slots.js";
import {
  guidanceForBlockedSlots,
  newlyBlockedSlots,
  type BlockGuidance,
} from "./block-guidelines.js";
// STATIC — see the note on the same import in `update-session.ts`: there is no
// cycle here, the `await import()` this replaces stated no reason, and
// `block-output.ts` has always imported this module statically.
import {
  findUnreachableOutputRefs,
  isOutputRefVisible,
  unreachableOutputRefError,
} from "./assert-output-ref-visible.js";
import {
  checkSessionTargets,
  normalizeSessionTargets,
  writeSessionTargets,
  type SessionTargetsWrite,
} from "./session-targets.js";
import {
  resolveSubjectRef,
  subjectRefKeys,
  type SubjectRef,
  type SubjectRefResolution,
} from "./subject-ref.js";
import {
  addCreateTimeBlockers,
  type CreateTimeBlockerReport,
} from "./session-blocked-by.js";
import { resolveSpawnTarget, type SpawnTargetCheck } from "./lane-rollup.js";
import {
  applyUnitBlockerEdits,
  type UnitBlockerReport,
} from "../links/unit-blockers.js";
import {
  findOpenSessionTwin,
  sessionTwinLockKey,
  type SessionTwinCandidate,
} from "./find-open-session-twin.js";
import {
  missingParamsRefusal,
  missingRecordRefusal,
  wrongRecordRefusal,
  PARAM_SLOT_CIRCUMSTANCE,
  paramOwedSlots,
  unfilledPlaceholderRefusal,
  unfilledPlaceholders,
} from "./param-slots.js";
import {
  assertRunSubjectMatchesPlaybook,
  SubjectKindMismatchError,
} from "../playbooks/assert-subject-kind.js";
import { subjectProfileSlug } from "../playbooks/pinned-subject.js";
import {
  recordNamedInParams,
  startAnswers,
} from "../playbooks/fill-run-params.js";
import { announceRunInputs } from "../playbooks/announce-run-inputs.js";
import { visibleProfileWhere } from "../diagnose/schema-contract.js";
import { dispatchOwed } from "@synap/events";
import { dispatchNeedsYou, oweSessionNeedsYou } from "./needs-you-raised.js";
import {
  askerOnSlot,
  oweSlotsAsked,
  stampPlaybookAsks,
} from "./slot-asked-event.js";
import { enqueueSessionRecall } from "./session-recall.js";
import {
  gateAgentHandOff,
  handedOffAgentIds,
  type AgentHandOffDecision,
} from "./agent-hand-off.js";
import { attachSessionAgent } from "./attach-session-agent.js";
import { bornOpenReceipt } from "./born-open.js";
import {
  assertHandRole,
  ROLE_WITHOUT_HAND_SENTENCE,
  type HandedRole,
} from "./hand-role.js";
import { readStartOffers, type StartOffersRead } from "./start-offers.js";
import { PLAYBOOK_OFFERED_AT_KEY } from "./session-nudges.js";
import { PARENT_PLAYBOOK_DECLINED_AT_METADATA_KEY } from "./follow-markers.js";
// Types only: the writer is loaded lazily by `session-birth.ts`.
import type { StageSubjectStatusOutcome } from "./stage-subject-status.js";
import {
  normalizeSessionTitle,
  SESSION_TITLE_MAX,
  titleSourcePatch,
  canAutoRetitle,
} from "@synap-core/types/focus-sessions";
import {
  sameCriterionCheck,
  stepBirthStatus,
  stepDateRefusal,
  stepTimePatch,
} from "@synap-core/types/units";
import { isUuid } from "@synap-core/types/property-render";

const logger = createLogger({ module: "focus-sessions/create-session" });

/**
 * The goal a sub-session inherits (structural plan S5, Q6): its parent's
 * `trackId` and stage, when the parent is the caller's own session, is filed
 * into a goal, and that goal still takes work in the project the child was
 * placed in (`resolveTrackFiling`: visible, not closed, same project). Any
 * miss inherits nothing and never fails the start.
 */
async function inheritParentTrack(p: {
  userId: string;
  parentSessionId: string;
  projectId: string;
}): Promise<{
  trackId: string;
  trackStage: string | null;
  goal: TrackFiling["goal"];
} | null> {
  // A uuid only: comparing the uuid column to other text throws in Postgres.
  if (!isUuid(p.parentSessionId)) return null;
  const [parent] = await db
    .select({
      trackId: focusSessions.trackId,
      trackStage: focusSessions.trackStage,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, p.parentSessionId),
        eq(focusSessions.userId, p.userId)
      )
    )
    .limit(1);
  if (!parent?.trackId) return null;
  try {
    const filing = await resolveTrackFiling({
      trackId: parent.trackId,
      projectId: p.projectId,
      trackStage: parent.trackStage ?? null,
      actor: { userId: p.userId },
    });
    return {
      trackId: filing.trackId,
      trackStage: filing.trackStage,
      goal: filing.goal,
    };
  } catch (err) {
    logger.warn(
      { err, parentSessionId: p.parentSessionId },
      "sub-session start: the parent's goal was not inherited"
    );
    return null;
  }
}

/**
 * The criteria of a start that are the caller's own words, with a check an
 * agent may not declare on its own (`checksForThePerson`). One the goal, the
 * goal's pinned steps or the named playbook already asks, checked the same way
 * (`sameCriterionCheck` against their rows), is theirs.
 */
async function ownVerbChecks(
  criteria: readonly SessionCriterion[],
  goal: TrackFiling["goal"] | null,
  playbook: typeof playbooks.$inferSelect | null
): Promise<SessionCriterion[]> {
  const verbChecks = await checksForThePerson(criteria);
  if (verbChecks.length === 0) return [];
  const steps = goal?.definitionSnapshot?.stages;
  const given = [
    ...readCriteria(goal?.criteria),
    // Step by step: two steps may use one key for two checks.
    ...(Array.isArray(steps) ? steps : []).flatMap((step) =>
      collectPlaybookCriteria({ stages: [step] })
    ),
    ...(playbook ? collectPlaybookCriteria(playbook) : []),
  ];
  return verbChecks.filter(
    (c) =>
      !given.some((g) => g.key === c.key && sameCriterionCheck(c.key, g, c))
  );
}

/** The folder a session was started from (`metadata.conversationCwd`), if stamped. */
function readConversationCwd(metadata: unknown): string | null {
  const cwd =
    metadata && typeof metadata === "object"
      ? (metadata as { conversationCwd?: unknown }).conversationCwd
      : undefined;
  return typeof cwd === "string" && cwd !== "" ? cwd : null;
}

/**
 * `templateId: null` is the caller's explicit "no playbook": recorded as the
 * offer already made (`PLAYBOOK_OFFERED_AT_KEY`), so a later update's nudge
 * does not offer the pod's playbooks again (ticket dddeb66c). Absent = the
 * caller said nothing, and the offer stays open. On a door that binds on
 * facts it also declines the parent's playbook
 * (`PARENT_PLAYBOOK_DECLINED_AT_METADATA_KEY`), now and later (finding
 * 42e4af30).
 */
function playbookOptOutPatch(
  templateId: string | null | undefined,
  bindsOnFacts: boolean | undefined
): Record<string, string> {
  if (templateId !== null) return {};
  const at = new Date().toISOString();
  return {
    [PLAYBOOK_OFFERED_AT_KEY]: at,
    ...(bindsOnFacts ? { [PARENT_PLAYBOOK_DECLINED_AT_METADATA_KEY]: at } : {}),
  };
}

/** `reasonCode` of an agent's start that declares no criterion. */
export const NO_CRITERIA = "NO_CRITERIA" as const;

export const NO_CRITERIA_MESSAGE =
  "Not started: an agent's session must say what done means — at least one criterion, or an outcome with `verify` " +
  "(it becomes a criterion), or a templateId whose playbook declares criteria. Example: " +
  '`criteria: [{ key: "tests-pass", statement: "The new tests pass on the devbox", check: { kind: "evidence", evidenceKey: "tests" } }]`, ' +
  'or `outcomes: [{ key: "spec-approved", kind: "fact", label: "The founder approved the spec", verify: { kind: "human" } }]`. ' +
  "Continuing a session that already exists (same goal and scope) needs none.";

export interface CreateFocusSessionParams {
  userId: string;
  /**
   * The space the caller pins the session to (rung 1 of the space ladder,
   * `resolveSessionWorkspacePlacement`). Absent, the ladder places it from
   * its chain (playbook, subject, parent, project home, agent focus); when no
   * rung answers it stays null, a personal resource the membrane auto-grants.
   */
  workspaceId?: string | null;
  /**
   * With a `workspaceId` copied from another session: the rung that placed
   * that session (`readWorkspacePlacementRung`), so the new one keeps its
   * reach. Absent ⇒ the space is the caller's own pin (`explicit`).
   */
  workspaceRung?: SessionWorkspaceRung | null;
  projectId?: string | null;
  /**
   * The TRACK (`project_tracks`, 0272) this session is born inside — the
   * method, within a project, that this work advances. Validated before
   * anything else (`resolveTrackFiling`: visible, not archived) and it NAMES
   * the project: `projectId` becomes the track's project, and a different
   * explicit `projectId` is refused rather than silently corrected.
   */
  trackId?: string | null;
  /**
   * The STAGE of that track this session is filed at (0274, M1). Absent ⇒ the
   * track's CURRENT stage; an explicit stage must be one the track pinned
   * (refused otherwise). Meaningless without `trackId` — refused alone.
   */
  trackStage?: string | null;
  /**
   * The entity this session is "about" — the subject-spine anchor. Written on
   * the ad-hoc start path so a session can be tied to a person/company/deal.
   */
  subjectEntityId?: string | null;
  /**
   * The subject named by an identity the caller holds (a URL, an external id
   * such as `github:<owner>/<repo>#<n>`), resolved through the one identity
   * door (`subject-ref.ts`). A strong hit the caller can see becomes
   * `subjectEntityId`; anything else starts with no subject, said back as
   * `subjectRef: { status: "unresolved" }`. Never with `subjectEntityId`.
   */
  subjectRef?: SubjectRef | null;
  /**
   * The things this session works on as a BATCH (`session-targets.ts`): each
   * an entity id the caller can see (refused NOT_FOUND otherwise, like the
   * subject), written as the SAME `session --targets--> entity` edge a
   * per-batch worker writes, after the row exists. On the PROPOSED path they
   * ride the proposal and are written at approval. Reported on `targets`.
   */
  targets?: string[];
  /**
   * Short optional one-line NAME, separate from `goal` (the outcome). Blank ⇒
   * null (untitled; surfaces show the goal's first line via
   * `resolveSessionTitle`). Longer than `SESSION_TITLE_MAX` is refused.
   */
  title?: string | null;
  goal: string;
  agentUserId?: string;
  correlationId?: string;
  channelId?: string | null;
  agentIds?: string[];
  /**
   * The ROLE the agents this start hands it to wear for its work (a
   * personality slug the person can wear, `hand-role.ts`): stored per agent
   * with the hand (`handedRole`). Refused (`UNKNOWN_ROLE`) before anything
   * is written when nobody can wear it, and when the start hands it to no one.
   */
  role?: string | null;
  templateId?: string | null;
  /**
   * Answers to the playbook's declared params, when `templateId` names a real
   * playbook. Until this existed the door could not accept them AT ALL: a
   * session started from a parameterised playbook remembered nothing about what
   * it was for.
   *
   * This door ALWAYS OWES an unanswered required param and never refuses one —
   * unlike the run doors, and deliberately. A run's instruction IS the rendered
   * `goalTemplate`, so a hole in it mutilates the agent's whole brief; here the
   * instruction is the CALLER's own `goal` and the playbook is structure laid
   * beside it. Nothing is mutilated by an unanswered param, so refusing would
   * block a session the person is already describing in their own words.
   * A MISTYPED value still refuses, on every door — see
   * `InstantiateInput.onMissingRequired`.
   *
   * TRACK params (0274): with `trackId` and NO resolved template, `params` are
   * the answers to the TRACK's method params (as pinned) — `startStageSession`
   * passes the track's own answers, so a REQUIRED method param still missing
   * becomes a human-owned slot here, the same way a template's does. Absent
   * `params` ⇒ no method-param check (a plain tracked session is unchanged).
   */
  params?: Record<string, unknown>;
  /**
   * Declared deliverables. The SHARED type, not an inline copy — the four-field
   * inline shape that used to sit here quietly narrowed what this door believed
   * a slot was, so a slot's delegation, its return note and (now) its
   * blocked-on-human declaration were invisible to the create path.
   */
  expectedOutputs?: ExpectedOutput[];
  /**
   * The PARENT of this session — a child is either a detour or a planned
   * sub-session; both are the ONE edge `session --spawned_from--> session`
   * (never a column: see `schema/links.ts`). The parent stays open and lists its
   * children; closing either never closes the other. The parent must belong to
   * the same user; an unowned or unknown parent does not fail the create, and
   * the miss is REPORTED on the result as `parentLink` — never a silent drop.
   *
   * The child never inherits the parent's `metadata`, with ONE exception:
   * a parent that asks first (`metadata.governance.forceProposeWrites`) makes
   * its child ask first too (the strictest rule wins; tighten only), or a run
   * would escape its rule by spawning a session.
   */
  parentSessionId?: string | null;
  /**
   * "What were you about to do" — one line captured at SUSPENSION and written
   * onto the PARENT's `metadata.suspended`, so popping back restates the goal.
   * Only meaningful together with `parentSessionId`.
   *
   * This is the BLOCKER signal, not a note. When it is set and the parent
   * link lands, the parent is `blocked_by` this child (`blocksParent` on
   * `parentLink`). A child passed with `parentSessionId` alone is a slice of
   * the same goal and does not block anyone.
   */
  suspendedIntent?: string | null;
  /**
   * The key of the PARENT's output this child is spawned to deliver (work
   * model W7). Only with `parentSessionId`. Recorded on the `spawned_from`
   * edge only when the spawner may write the parent (its owner, or an agent
   * on its roster) and the parent declares that output (`checkSpawnTarget`);
   * otherwise the link still lands and `parentLink.forOutput` says why the
   * target was refused. When this child closes done with its own output of
   * that key delivered, the parent's output is met (`lane-rollup.ts`).
   */
  forOutput?: string | null;
  /**
   * Sessions this one is BLOCKED BY, declared at birth. Each becomes a
   * `session --blocked_by--> session` edge through `addCreateTimeBlockers` (the
   * same validate + write door as `POST /links`), after the row exists; each
   * outcome is reported per id on `blockerLinks`. On the PROPOSED path they ride
   * the proposal and are written at approval.
   */
  blockedBySessionIds?: string[];
  /**
   * Entities (a decision) and goals this one is BLOCKED BY, declared at birth:
   * the cross-kind `session --blocked_by--> entity | track` edge, written
   * through THE governed dependency door (`unit-blockers.ts`) after the row
   * exists and reported on `blockerLinks` beside the sessions. On the PROPOSED
   * path they ride the proposal, like `blockedBySessionIds`.
   */
  blockedByEntityIds?: string[];
  blockedByTrackIds?: string[];
  /**
   * BIRTH STATUS (founder decision P4, 21 Nov 2026): a step that waits at
   * birth — a `blockedBy*Ids` given here, `awaitsBlockers`, or a
   * `plannedFor` still to come — is born PLANNED (`forming`: owes nothing,
   * woken by `planned-wake.ts` when its blockers deliver and its date comes)
   * unless `startNow`. THE rule is `stepBirthStatus` (`@synap-core/types`).
   * A planned start never adopts the conversation's auto-opened receipt:
   * that row holds present work.
   */
  startNow?: boolean;
  /** The plan door writes its blockers AFTER the row exists: say so here. */
  awaitsBlockers?: boolean;
  /**
   * The step's time (B5), on `metadata` (no column): `plannedFor` (a month
   * `2027-03`, a day, or an ISO date-time) opens its window, `dueBy` is its
   * deadline. A malformed date is refused (BAD_REQUEST).
   */
  plannedFor?: string | null;
  dueBy?: string | null;
  /**
   * Open a NEW session even when an OPEN session of the same user, normalized
   * goal and scope exists. Without it that session is returned as `deduped`.
   */
  forceCreate?: boolean;
  /**
   * Keep an agent's start a DRAFT: hidden from the person's default lists and
   * needs-you until they accept it (`triage.ts`). Without it an agent's
   * session is born OPEN, its acceptance stamped at birth (founder decision
   * 6207d8da, 22 Dec 2026: the draft guarded nothing, every write still goes
   * through governance). A person's start is never a draft.
   */
  draft?: boolean;
  /**
   * An AGENT's own start (MCP `synap_start_session`, Hub `POST
   * /focus-sessions` with an agent key): a NEW session must declare at least
   * one criterion, an outcome with `verify` (which becomes one), or bind a
   * playbook that brings one (founder, 29 Oct, firewall F11). Refused with
   * `NO_CRITERIA` otherwise, after the dedup (continuing an existing session
   * is never refused) and before the membrane (nothing is filed). The
   * person's starts and every automatic start leave it unset.
   */
  requireCriteria?: boolean;
  /**
   * The caller declared an outcome with an explicit `verify`
   * (`declaresVerify`): that says what done means even when the outcome is a
   * deliverable checked by its own evidence, which makes no criterion. Read
   * only with `requireCriteria`.
   */
  declaredVerify?: boolean;
  /**
   * ONE open session per (user, track, stage): inside the insert transaction,
   * take an advisory lock on `stage-session|user|track|stage`, re-read the
   * caller's open session filed there and return it as `deduped` instead of
   * inserting. `startStageSession` passes it, so its check-then-create cannot
   * race into two open sessions at one stage (goals may differ, so the twin
   * lock alone does not serialize them). Ignored without `trackId`.
   */
  oneOpenPerStage?: boolean;
  /**
   * ONE open session per (user, clientKey): inside the insert transaction, take
   * an advisory lock, re-read the open session carrying that key and return it
   * as `deduped` instead of inserting (the Pod care session,
   * `standing-sessions.ts`). Ignored without `clientKey`.
   */
  oneOpenPerClientKey?: boolean;
  /**
   * INTERNAL ONLY — `metadata.standing` (server-owned), stamped at birth: the
   * session stays open and no sweep ends it. No public door declares it.
   */
  standing?: "pod-care";
  /**
   * Binary acceptance criteria — the definition of done (`focus_sessions.
   * criteria`, Lane B's contract). Validated with the shared write schema; at
   * most `MAX_SESSION_CRITERIA`. A template's own criteria are added after.
   */
  criteria?: SessionCriterion[];
  /**
   * WHICH of its goal's criteria this session works on, by key
   * (`goal-run-criteria.ts`): copied onto the session under the same key, so a
   * pass counts for the goal, and never required here. The goal is `trackId`'s, or
   * the parent's when inherited; without one, or for a key the goal does not
   * declare, the start is refused.
   */
  goalCriterionKeys?: string[];
  /**
   * The CALLING CLIENT (`key:<apiKeyId>`, see `clientKeyForApiKey`). Stamped
   * on the new row as `metadata.clientKey`, which binds the session to that
   * client for write attribution — and, when the gate already AUTO-OPENED a
   * session for this client, that session is ADOPTED instead of a second one
   * being created (session-first: an explicit start always wins, never
   * duplicates). Absent for a human start.
   */
  clientKey?: string | null;
  /**
   * Adopt this client's AUTO-OPENED session instead of inserting (default
   * true). `startStageSession` passes false: a step session's name, goal and
   * slots come from the method, so the writes that auto-opened a session
   * before it (live 2026-10-11: a proposal to start ANOTHER track) are not
   * this step's work and must not be swept into its room. The new row still
   * binds `clientKey`, and a started session outranks an auto-opened one
   * (`findClientSession`), so later writes land on the step.
   */
  adoptAutoOpened?: boolean;
  /**
   * Rank the pod's playbooks against this session's words when the caller
   * named none (`templateId` undefined — an explicit `null` skips matching).
   * Set by the AI start doors only. NOTHING is applied: the ranked candidates
   * ride back on `playbooks` for the caller to choose from.
   */
  matchTemplate?: boolean;
  /**
   * Hand back the START OFFERS (`start-offers.ts`, plan v5 F5/F6): the
   * project's open goals when no `trackId` was named, and the open sessions on
   * close work in the same goal or project. Set by the AI start doors only.
   * NOTHING is applied: no goal is joined, no session adopted.
   */
  offerStartContext?: boolean;
  /**
   * BIND ON FACTS (founder decisions d01–d03, 2026-11-05; `bind-on-facts.ts`):
   * once the row exists, the pod binds the playbook the FACTS name (the
   * subject's kind, the parent's playbook, a `main red:` title) through the
   * follow door, and records why on `metadata.boundBy`. Text never binds.
   * Set by the AI start doors only. The reply carries ONE `binding` line.
   */
  bindOnFacts?: boolean;
  /**
   * The start came through Hub REST or MCP: read as an AI's, as an update
   * there is. INTERNAL ONLY, never a client field.
   */
  throughAiDoor?: boolean;
  /**
   * The GOAL whose loop proposes this run (work model W4, `runGoalLoop`):
   * the start is ALWAYS a proposal a person approves (the gate's
   * `forcePropose`, whoever switched the loop on), and the proposal carries
   * `goalLoopOf` — what the loop's budget and its one-pending rule count.
   * The POD files it ({@link GOAL_LOOP_AUTHOR}), not the owner it asks.
   */
  goalLoopOf?: string;
  /**
   * The FRAMED VIEW that asks (frame contract 39, the palette brain's
   * `start_session`): its trust as the pod resolved it (`resolveViewTrust`,
   * from the host-stamped identity, never the frame's claim), handed to the
   * gate as the issuer, so an untrusted cell's start is a proposal whoever's
   * session it runs in. Absent: the caller's own start, unchanged.
   */
  issuer?: IssuerTrust;
  /**
   * The id this door minted when the start was HELD (a held-writes pack or a
   * join that kept it; the proposal's `data.id`): the replay passes it back
   * (`deferred-writes.ts`), so the session lands under the id the proposal
   * names.
   * Same contract as `entities.create.proposedEntityId` and
   * `documents.createDocument.proposedDocumentId` (#381): a free id is used;
   * the caller's own row already at that id is returned (a replay run twice),
   * never a second row; anyone else's row there ⇒ a fresh id.
   */
  proposedSessionId?: string;
  /**
   * INTERNAL ONLY — session governance stamped at birth as
   * `metadata.governance` (a server-owned key, `session-metadata.ts`), which
   * the gate re-reads on every AI write that carries this session
   * (`loadSessionGovernanceContext`): `forceProposeWrites` turns each agent
   * write in the session into a proposal. No public door (tRPC, Hub, MCP)
   * declares it; `onboarding.startFirstSession` is its caller (plan v1 §2.6).
   * Written on the DIRECT path only: a `proposed` or `deduped` result carries
   * no stamp, so the caller must treat those as not done (and pass
   * `forceCreate`).
   */
  governance?: { forceProposeWrites: true };
}

/**
 * The machine author of every proposal a goal's loop files (code-core F3):
 * the row's `createdBy`, so the run reads as the goal's proposal and not the
 * owner's own act, and the loop's budget finds its rows by an indexed column.
 */
export const GOAL_LOOP_AUTHOR = "system:goal-loop" as const;

/** What happened to the create-time `spawned_from` edge. */
export type CreateTimeParentLink =
  | {
      status: "linked";
      parentSessionId: string;
      suspendedIntentRecorded: boolean;
      /**
       * Present when `suspendedIntent` was set: the parent waits on this
       * child. `null` when the write produced no report.
       */
      blocksParent?: CreateTimeBlockerReport | null;
      /** Present when `forOutput` was asked: recorded, or refused and why. */
      forOutput?: SpawnTargetCheck;
    }
  | {
      status: "failed";
      parentSessionId: string;
      reason: "parent_not_found" | "self_parent" | "error";
      message?: string;
    };

export type CreateFocusSessionResult =
  | {
      status: "created";
      session: typeof focusSessions.$inferSelect;
      /** Present iff the channel asked for is an object's conversation. */
      roomNote?: string;
      /** Guidelines for any slot declared already blocked on the human. */
      blockGuidelines?: BlockGuidance;
      /** Present iff a `parentSessionId` was given. */
      parentLink?: CreateTimeParentLink;
      /** Present iff a `blockedBy*Ids` list was non-empty — one entry per id. */
      blockerLinks?: Array<CreateTimeBlockerReport | UnitBlockerReport>;
      /** Near-goal OPEN sessions in the same scope — suggested, never blocking. */
      candidates?: SessionTwinCandidate[];
      /**
       * Present iff playbook matching ran — the pod's existing processes,
       * ranked against this session's words, with the reason each matched.
       * Suggestions only; nothing here was applied. Bind one by starting
       * again with `templateId`, or carry on ad-hoc.
       */
      playbooks?: SessionPlaybookCandidates;
      /**
       * Present iff `bindOnFacts` decided something: ONE line saying which
       * playbook the pod bound and why, or the fact-based offer.
       */
      binding?: string;
      /**
       * True when the session the gate had auto-opened for this client was
       * adopted (goal/title/criteria updated) rather than a new row
       * created. `session.id` is then that session's id.
       */
      adopted?: true;
      /**
       * Part of the declaration the pod did not keep as sent — an `ask` on a
       * slot that is not the person's is dropped. Said back, never silent
       * (same rule as `updateSession`).
       */
      warnings?: string[];
      /**
       * Present iff an AGENT's start named OTHER agents: one decision per
       * agent (`agent-hand-off.ts`). `proposed` ⇒ that agent is NOT on the
       * roster until a person approves; `granted` ⇒ it is.
       */
      handOffs?: AgentHandOffDecision[];
      /**
       * Present iff `offerStartContext` was set and the session has a project
       * or a goal: open goals it may serve, open sessions on close work.
       * Suggestions only — see `start-offers.ts`. `unavailable` when the read
       * failed: unknown, never "no offers".
       */
      offers?: StartOffersRead;
      /**
       * One line about the goal's criteria: a key this session checks
       * differently than the goal (`goalChecksDifferLine`), or named on a
       * retry and not carried; for an AI start door (`offerStartContext`), the
       * open ones when it carries none (`openGoalCriteriaLine`).
       */
      goalCriteria?: string;
      /** Present iff a `subjectRef` was given: what it resolved to. */
      subjectRef?: SubjectRefResolution;
      /** Present iff `targets` were given: which were added, which already were. */
      targets?: SessionTargetsWrite;
      /**
       * Born INTO a first stage that asks for a subject status: what happened
       * to the subject (written, proposed, skipped with why, failed) — the
       * same report an advance's reply carries (`reportedSubjectMove`).
       * Absent when there was nothing to move, and for a gated first stage.
       */
      subjectMove?: StageSubjectStatusOutcome;
    }
  | {
      /**
       * An OPEN session of the same user, normalized goal and scope already
       * existed, so THAT session is returned and nothing was written. Pass
       * `forceCreate` to open a second one on purpose.
       */
      status: "deduped";
      session: typeof focusSessions.$inferSelect;
      candidates: SessionTwinCandidate[];
      /** The named goal criteria the open session does not carry, in one line. */
      goalCriteria?: string;
    }
  | {
      status: "proposed";
      proposalId: string;
      /** As on `created`. */
      roomNote?: string;
      /**
       * Which proposed outcome this is: a CONTENT proposal, or a workspace-JOIN
       * gate filed INSTEAD of the write. Callers derive their sentence from it
       * (`proposedMessageFor`); without it on the TYPE the value cannot cross
       * this boundary and the door has to hardcode a claim it cannot check.
       */
      proposalType?: string;
      message: string;
      summary?: string;
      reasoning?: string;
      reviewPath?: string;
      reviewUrl?: string;
      /**
       * Join gate that KEPT the write (`perm.deferred`): it is replayed as the
       * agent once the join is approved — the caller must not resend it.
       */
      deferred?: true;
      /** The kept write's ref on the join (`data.deferredOutcomes[ref]`). */
      ref?: string;
      /** The goal's open criteria, when the proposed session carries none. */
      goalCriteria?: string;
    };

/**
 * Is this slug a role a record wears, and which kinds may wear it? Only from
 * the roles this person sees: another's private one names nothing here.
 */
async function roleFacts(
  slug: string,
  userId: string
): Promise<{ role: boolean; wornBy: string[] | null }> {
  const roles = await db
    .select({ kinds: profiles.applicableKinds })
    .from(profiles)
    .where(
      and(
        eq(profiles.slug, slug),
        eq(profiles.profileKind, "role"),
        eq(profiles.isActive, true),
        visibleProfileWhere(userId)
      )
    );
  return {
    role: roles.length > 0,
    // A role named so in several spaces: what any of them allows.
    wornBy: roles.some((r) => !r.kinds?.length)
      ? null
      : [...new Set(roles.flatMap((r) => r.kinds ?? []))],
  };
}

export async function createFocusSession(
  params: CreateFocusSessionParams
): Promise<CreateFocusSessionResult> {
  const {
    userId,
    workspaceId: explicitWorkspaceId = null,
    projectId: explicitProjectId = null,
    trackId: requestedTrackId = null,
    subjectEntityId: explicitSubjectEntityId = null,
    subjectRef = null,
    targets: rawTargets,
    title: rawTitle = null,
    goal,
    agentUserId,
    correlationId,
    channelId: askedChannelId = null,
    agentIds: requestedAgentIds = [],
    templateId: requestedTemplateId = null,
    expectedOutputs: declaredOutputs = [],
    parentSessionId = null,
    suspendedIntent = null,
    forOutput = null,
    blockedBySessionIds = [],
    blockedByEntityIds = [],
    blockedByTrackIds = [],
    clientKey = null,
  } = params;
  const templateId = requestedTemplateId;

  // A session born under one that asks first asks first too (the strictest
  // rule wins): a child of such a session (`parentSessionId`: a hand-off's or
  // a planned sub-session), and any session an AGENT starts while its request
  // belongs to one (a run's MCP `start_session`). Otherwise a run escapes its
  // rule by opening a session of its own. Tighten only: nothing else of the
  // parent's metadata is carried. One derivation: `bornAsksFirst`.
  const governance: { forceProposeWrites: true } | undefined =
    params.governance ??
    ((await bornAsksFirst({ parentSessionId, agentUserId }))
      ? { forceProposeWrites: true }
      : undefined);

  // The step's time and birth status (B5, P4): refused in words before
  // anything is read or written.
  const stepTime = stepTimePatch({
    ...(params.plannedFor !== undefined
      ? { plannedFor: params.plannedFor }
      : {}),
    ...(params.dueBy !== undefined ? { dueBy: params.dueBy } : {}),
  });
  if (!stepTime.ok) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: stepDateRefusal(stepTime.invalid),
    });
  }
  // Only the dates given, never a stored `null` at birth.
  const stepTimeMeta = Object.fromEntries(
    Object.entries(stepTime.patch).filter(([, v]) => v !== null)
  );
  const bornStatus = stepBirthStatus({
    startNow: params.startNow,
    hasBlockers:
      params.awaitsBlockers === true ||
      blockedBySessionIds.length +
        blockedByEntityIds.length +
        blockedByTrackIds.length >
        0,
    plannedFor: params.plannedFor ?? null,
  });

  // A caller-named id (`proposedSessionId`, a held start's replay) that already
  // names a row: the caller's own session ⇒ this start already landed (a
  // replay run twice): return it, before any check that could now refuse it;
  // any other row ⇒ not ours to reuse: mint a fresh id below. Same contract
  // as `proposedEntityId` / `proposedDocumentId`.
  let heldSessionId: string | null = null;
  // A uuid only: comparing the uuid column to other text throws in Postgres.
  if (params.proposedSessionId && isUuid(params.proposedSessionId)) {
    const taken = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, params.proposedSessionId),
    });
    if (taken?.userId === userId) return { status: "created", session: taken };
    if (!taken) heldSessionId = params.proposedSessionId;
  }

  // The agent that starts a session is on its roster. `origin: "agent"` says
  // AN agent opened it; only `agentIds` says WHICH, and every surface names
  // the agent from `agentIds` alone — without this, a session Raycast started
  // read as the person's own, with no agent on it.
  const agentIds =
    agentUserId && !requestedAgentIds.includes(agentUserId)
      ? [agentUserId, ...requestedAgentIds]
      : requestedAgentIds;
  // An AGENT naming OTHER agents is handing them the work — its own governed
  // write (`agent-hand-off.ts`). They are NOT written on the row the direct
  // path inserts; each is asked for once the session exists (below). The
  // PROPOSED start still carries the full roster: the person approving the
  // start approves who it is handed to.
  const handedOff = handedOffAgentIds(agentUserId, requestedAgentIds);
  const directAgentIds = agentIds.filter(
    (id) => !handedOff.includes(id.trim())
  );
  // THE ROLE this start hands its agents in (`hand-role.ts`): a person's
  // agents are on the row from birth and wear it from there; an agent's
  // hand-offs carry it through their gate. Checked before anything is read
  // or written further.
  const roleHandedAgentIds = agentUserId ? [] : directAgentIds;
  let handRole: HandedRole | null = null;
  if (params.role?.trim()) {
    if (roleHandedAgentIds.length === 0 && handedOff.length === 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: ROLE_WITHOUT_HAND_SENTENCE,
      });
    }
    handRole = await assertHandRole(userId, params.role);
  }

  // A target output (W7) names one of the PARENT's outputs: with no parent,
  // or blank, it names nothing. Refused in words, never dropped (a lane that
  // believes it was spawned for an output would wait for a rollup that never
  // comes). Every start door reaches this one check.
  if (forOutput !== null && forOutput !== undefined) {
    if (typeof forOutput !== "string" || !forOutput.trim()) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "forOutput must name the key of one of the parent's outcomes; it is blank.",
      });
    }
    if (!parentSessionId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "forOutput needs parentSessionId: it names one of the PARENT's outcomes, which this session delivers.",
      });
    }
  }

  // TRACK FILING — first, so a bad handle refuses before any read or write.
  // A track names its project; the project ladder below then treats it as the
  // caller's own explicit pin (rung 1), so nothing downstream re-derives it.
  if (!requestedTrackId && params.trackStage) {
    throw Object.assign(
      new Error("trackStage needs trackId — a stage belongs to a track."),
      { code: "BAD_REQUEST" }
    );
  }
  const trackFiling = requestedTrackId
    ? await resolveTrackFiling({
        trackId: requestedTrackId,
        projectId: explicitProjectId,
        trackStage: params.trackStage ?? null,
        actor: { userId },
      })
    : null;
  // The pin rung 1 receives: the track's project when filed into a track
  // (equal to any explicit projectId — a mismatch was refused above).
  const pinnedProjectId = trackFiling?.projectId ?? explicitProjectId;

  // The session ROOM is a pointer, not a grant: the judge and every room reader
  // read it AS the session's. A caller-supplied room the caller cannot read is
  // refused here — the canonical channel read floor, NOT_FOUND so existence is
  // not revealed — before any read, dedup or the membrane, for every door.
  if (
    askedChannelId &&
    !(await canUserSeeChannel(db, askedChannelId, userId))
  ) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No channel ${askedChannelId} you can access`,
    });
  }

  // An object's conversation is never the room (`session-room.ts`): the session
  // gets its own, keeps where it was asked, and the reply says so.
  const objectRoom = askedChannelId
    ? await objectRoomOf(db, askedChannelId)
    : null;
  const channelId = objectRoom ? null : askedChannelId;
  const originChannel = objectRoom
    ? { [ORIGIN_CHANNEL_META_KEY]: askedChannelId }
    : {};
  const roomNote = objectRoom ? { roomNote: ownRoomNote(objectRoom) } : {};

  // A subject named by an identity (`subject-ref.ts`): one way to name it per
  // call, refused in words otherwise.
  if (
    explicitSubjectEntityId &&
    subjectRef &&
    subjectRefKeys(subjectRef).length
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Pass subjectEntityId OR subjectRef, not both: subjectRef names the subject by an identity (url, externalId), subjectEntityId by its id.",
    });
  }
  const subjectRefResolution =
    subjectRef && subjectRefKeys(subjectRef).length
      ? await resolveSubjectRef(userId, subjectRef)
      : null;
  const namedSubjectId =
    subjectRefResolution?.status === "resolved"
      ? subjectRefResolution.entityId
      : explicitSubjectEntityId;

  // The SUBJECT is the same kind of pointer: the room resolves its live title
  // by bare id, and the project ladder below reads its filing. A subject the
  // caller cannot already see is refused here, NOT_FOUND, through the SAME
  // predicate an output's ref goes through (`isOutputRefVisible`), for every
  // start door. The tRPC and Hub doors used to floor it themselves and MCP
  // `start_session` did not, so an agent could anchor a session on any entity
  // id in the pod and read its title back: a read oracle.
  const refuseUnseenSubject = async (id: string | null): Promise<void> => {
    if (
      id &&
      !(await isOutputRefVisible({ userId, kind: "entity", refId: id }))
    ) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `No entity ${id} you can access`,
      });
    }
  };
  await refuseUnseenSubject(namedSubjectId);

  // THE SAME FLOOR for the TARGETS (`session-targets.ts`): every id an
  // entity the caller can see, refused before anything is read or filed.
  const targets = normalizeSessionTargets(rawTargets);
  if (targets.length > 0) {
    const refusal = await checkSessionTargets({ userId, targets });
    if (refusal) {
      throw new TRPCError({ code: refusal.code, message: refusal.message });
    }
  }

  // Refused, never truncated: a clipped name is a claim the caller did not make.
  const title = normalizeSessionTitle(rawTitle);
  if (title && title.length > SESSION_TITLE_MAX) {
    throw Object.assign(
      new Error(
        `title must be at most ${SESSION_TITLE_MAX} characters — ONE line naming the session; put the outcome in goal.`
      ),
      { code: "BAD_REQUEST" }
    );
  }

  // Criteria are a CONTROL: validated with the shared write schema (strict,
  // capped), refused in words rather than stored half-right.
  let criteria: SessionCriterion[] = [];
  if (params.criteria !== undefined) {
    // A replayed start (a kept write, a goal's loop) brings the goal's copies
    // in its list, beside its own.
    const parsed = (
      params.criteria.some((c) => c?.fromGoal)
        ? storedSessionCriteriaSchema
        : sessionCriteriaSchema
    ).safeParse(params.criteria);
    if (!parsed.success) {
      throw Object.assign(
        new Error(
          `Invalid criteria: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "criteria"}: ${i.message}`)
            .join("; ")}`
        ),
        { code: "BAD_REQUEST" }
      );
    }
    criteria = parsed.data as SessionCriterion[];
  }

  // Idempotency: correlationId returns the existing session for this user,
  // scoped to the same workspace when one is given.
  if (correlationId) {
    const existing = await db.query.focusSessions.findFirst({
      where: and(
        eq(focusSessions.correlationId, correlationId),
        eq(focusSessions.userId, userId),
        ...(explicitWorkspaceId
          ? [eq(focusSessions.workspaceId, explicitWorkspaceId)]
          : [])
      ),
    });
    // A retry changes nothing: the named goal criteria it lacks are said.
    const ignored = goalCriteriaNotCarriedLine(
      params.goalCriterionKeys,
      existing?.criteria
    );
    if (existing) {
      return {
        status: "created",
        session: existing,
        ...(ignored ? { goalCriteria: ignored } : {}),
      };
    }
  }

  // If `templateId` is a real Playbook id, this session IS a playbook run: wire
  // the canonical `playbookId` + a `playbook_runs` ledger row so it surfaces in
  // the runs feed. Writing ONLY the deprecated `templateId` (legacy behavior, kept
  // below for compat) produced disconnected "ghost" sessions that ran forever with
  // no ledger row. A non-UUID / free-text templateId resolves to no playbook →
  // unchanged legacy behavior. (Guard the UUID first — comparing a uuid column to
  // free text throws in Postgres.)
  //
  // Read through the access layer at the user floor (no workspace lens: a
  // focused lens would hide the pod-wide playbooks a workspace session runs).
  // A UUID that names no playbook the caller can see is REFUSED, before the
  // dedup and the membrane: starting ad-hoc instead read as "following a
  // playbook" to the agent that named it, while nothing was followed.
  const namedPlaybookId = templateId && isUuid(templateId) ? templateId : null;
  const playbook = namedPlaybookId
    ? ((await scopedDb(AccessContext.agent({ userId, agentUserId })).findFirst<
        typeof playbooks.$inferSelect
      >(playbooks, {
        where: eq(playbooks.id, namedPlaybookId),
      })) ?? null)
    : null;
  if (namedPlaybookId && !playbook) {
    throw Object.assign(
      new Error(
        `templateId ${templateId} names no playbook you can see. Call list_playbooks for the ids you can start from, or pass templateId: null to start without one.`
      ),
      { code: "BAD_REQUEST" }
    );
  }
  // The kind of record the playbook works on. One named only in its params is
  // the session's subject all the same, under the same floor.
  const recordKind = subjectProfileSlug(playbook?.subjectProfile);
  const paramSubjectId =
    playbook && !namedSubjectId
      ? recordNamedInParams({
          declared: readPlaybookParams(playbook.params),
          supplied: params.params,
          recordKind,
        })
      : null;
  await refuseUnseenSubject(paramSubjectId);
  const subjectEntityId = namedSubjectId ?? paramSubjectId;
  // What the caller itself declared as done: a goal's copy never holds the
  // close, so it does not say it (NO_CRITERIA below).
  const declaresCriteria = criteria.some((c) => !c.fromGoal);
  // The playbook's criteria join the caller's below (`mergeCriteria`): a list
  // past what a session stores is refused here, before anything is written,
  // never stored long and cut by a reader (which dropped the playbook's LAST
  // criteria, its merge, deploy and dogfood checks, without a word).
  const refuseTooManyCriteria = (): void => {
    const tooMany = playbook
      ? criteriaOverflow(criteria, collectPlaybookCriteria(playbook))
      : null;
    if (tooMany) {
      throw Object.assign(new Error(`Invalid criteria: ${tooMany}`), {
        code: "BAD_REQUEST",
      });
    }
  };
  refuseTooManyCriteria();
  // A PERSON's start that names an agent hands the run to it through the one
  // launch path (`resolveRunChoice` → `dispatchRunOnSession`), refused by name
  // before anything is written when the agent cannot take it. The starter's
  // own run, and an agent's hand-off (its own governed gate), are born below.
  const namedRunner =
    playbook && !agentUserId ? requestedAgentIds[0]?.trim() || null : null;
  const runChoice = namedRunner
    ? await (
        await import("../playbooks/run-playbook.js")
      ).resolveRunChoice({
        userId,
        handToAgentId: namedRunner,
        playbook: playbook!,
      })
    : null;

  // PROJECT LENS — derived from the context this door already holds, rather
  // than waited for. Before this, `projectId` was whatever the caller passed and
  // essentially nobody passed one (measured: 10% of sessions). The ladder's
  // rung 1 is the caller's own pin, so an explicit project is byte-identical to
  // before; the widening is only over the callers that supplied nothing.
  //
  // Placed BEFORE the governance membrane so the derived lens is the one stamped
  // on the proposal's provenance too. `projectId` is PROVENANCE in
  // `checkPermissionOrPropose` (it is folded into the WriteEnvelope and never
  // read by an access decision), so deriving it here cannot widen a permission.
  //
  // `NONE` → null. No AI rung, no "the only project" fallback.
  //
  // An AGENT's declared project focus is rung 3.5, the same reader and the same
  // rung the auto-opened receipt sessions use (`permission-check.ts`): without
  // it a session the agent STARTED floated outside the project its own ambient
  // writes were filed in. Read only when nothing was pinned.
  const projectId = (
    await resolveSessionProjectPlacement(db, {
      userId,
      explicitProjectId: pinnedProjectId,
      parentSessionId,
      // The conversation asked from still places the session in its project.
      channelId: askedChannelId,
      subjectEntityId,
      focusProjectId:
        !pinnedProjectId && agentUserId
          ? await getAgentFocusProjectId(agentUserId)
          : null,
    })
  ).projectId;

  // SPACE — the session sits in a space read from its chain (W3, D1 a):
  // explicit → the playbook's → the subject's → the parent's → the project's
  // home → the agent's focus, a derived rung counting only where the actor
  // may write (`resolve-session-workspace.ts`). Before the dedup and the
  // membrane: the space is the session's governance home, and the twin check
  // compares it.
  const workspacePlacement = await resolveSessionWorkspacePlacement(db, {
    userId,
    explicitWorkspaceId,
    explicitRung: params.workspaceRung ?? null,
    playbookId: playbook?.id ?? null,
    subjectEntityId,
    parentSessionId,
    projectId,
    focusWorkspaceId: agentUserId
      ? () => getAgentFocusWorkspaceId(agentUserId)
      : undefined,
    // The membrane's own membership check: a space it would not admit this
    // start in is skipped, never turned into a join proposal or a denial.
    mayPlaceIn: (candidate) =>
      gateAdmitsWorkspace({
        userId,
        workspaceId: candidate,
        action: "create",
      }),
  });
  const workspaceId = workspacePlacement.workspaceId;

  // GOAL INHERITANCE (structural plan S5, founder Q6): a sub-session is in its
  // parent's goal, written at creation on the same parent rung that gives it
  // the project — the session page, the goal's lists and Plan then agree.
  // Creation only: no existing row is re-goaled. The caller's own `trackId`
  // wins, and so does an explicit project the parent's goal is not in.
  const inheritedTrack =
    !trackFiling && parentSessionId && projectId
      ? await inheritParentTrack({ userId, parentSessionId, projectId })
      : null;
  const trackId = trackFiling?.trackId ?? inheritedTrack?.trackId ?? null;
  // The stage it is FILED at (M1) — explicit (validated) or the track's current;
  // an inherited goal keeps the parent's stage.
  const trackStage =
    trackFiling?.trackStage ?? inheritedTrack?.trackStage ?? null;
  // THE GOAL'S CRITERIA it works on, named by key: refused here, before the
  // twin question and the membrane, so nothing is filed for a wrong key.
  const goalOfRun = trackFiling?.goal ?? inheritedTrack?.goal ?? null;
  if (params.goalCriterionKeys?.length) {
    criteria = withNamedGoalCriteria(
      criteria,
      pickGoalCriteria(goalOfRun, params.goalCriterionKeys)
    );
    refuseTooManyCriteria();
  }

  // A twin comes back untouched: the named keys it lacks are said, not added.
  const notCarried = (stored: unknown): { goalCriteria?: string } => {
    const line = goalCriteriaNotCarriedLine(params.goalCriterionKeys, stored);
    return line ? { goalCriteria: line } : {};
  };

  // DEDUP — the SAME question the approve executor asks before its insert
  // (`findOpenSessionTwin`). Live, every duplicate pair was an approved
  // proposal's session plus a direct create of the same goal ms later. An
  // exact open twin (same user, normalized goal, scope) is RETURNED, flagged
  // `deduped` — never silent, never merged. Near goals only ride `candidates`.
  // After the project lens (the scope compares the DERIVED project) and before
  // the membrane, so a twin never files a proposal for work that already exists.
  const twinMatch = await findOpenSessionTwin({
    userId,
    goal,
    workspaceId,
    projectId,
    parentSessionId,
    templateId,
    // M3: one goal at two stages of a track is two sessions.
    ...(trackId ? { track: { trackId, trackStage } } : {}),
  });
  if (twinMatch.exact && !params.forceCreate) {
    return {
      status: "deduped",
      session: twinMatch.exact,
      candidates: twinMatch.candidates,
      ...notCarried(twinMatch.exact.criteria),
    };
  }

  // DONE IS DECLARED (F11): an agent's new session says what done means.
  if (
    params.requireCriteria &&
    !declaresCriteria &&
    !params.declaredVerify &&
    (!playbook || collectPlaybookCriteria(playbook).length === 0)
  ) {
    throw Object.assign(
      new Error(
        params.goalCriterionKeys?.length
          ? `${NO_CRITERIA_MESSAGE} A goal criterion named in goalCriterionKeys does not count: it never holds this session's close.`
          : NO_CRITERIA_MESSAGE
      ),
      { code: "BAD_REQUEST", reasonCode: NO_CRITERIA }
    );
  }

  // PLAYBOOKS — only when the AI door asked and the caller named none
  // (`templateId: null` skips matching). SUGGEST-ONLY since 2026-09-20: the
  // door hands back the pod's existing processes, ranked, and applies NOTHING:
  // words never bind. A playbook binds when the caller names it (`templateId`)
  // or when a FACT names it (`bindOnFacts`, below, once the row exists). After
  // the twin check, so a repeated start of the same work still dedups.
  let playbookCandidates: SessionPlaybookCandidates | undefined;
  if (params.matchTemplate && params.templateId === undefined) {
    try {
      playbookCandidates = await matchSessionTemplate({
        userId,
        agentUserId,
        workspaceId,
        title,
        goal,
        excludeGoalTemplates: true,
        subjectEntityId,
      });
    } catch (err) {
      // Suggestions are a courtesy, never a gate. A failed lookup must not
      // read as "you have no playbooks", so the block is OMITTED rather than
      // returned empty — an empty list and a failed read are different facts.
      logger.warn(
        { err },
        "playbook match failed — starting with no candidates"
      );
    }
  }

  // ADOPTION — the gate already auto-opened a session for this client (its
  // first write arrived before it started one). Starting now must not leave two
  // rows for one piece of work: that session becomes this one. Only for a
  // CONVERSATION-scoped client: a key-scoped one's auto-opened session may hold
  // other conversations' writes, which a new goal must never sweep up.
  //
  // Only the receipt of THIS start's project (B4 d, 2026-10-21): receipts are
  // keyed by (client, project), so the writes of another project stay in their
  // own receipt instead of being swept under this goal (live: 142 commercial
  // writes became a CRM-spec session). The project is the one the gate keys
  // receipts by: this start's, else the conversation's declared focus — read
  // only when an adoption can happen (a start with no conversation client
  // adopts nothing, so it pays no focus read).
  const adoptId =
    clientKey &&
    params.adoptAutoOpened !== false &&
    // A planned step is not present work: it never takes over the receipt.
    bornStatus === "active" &&
    clientKeyScope(clientKey) === "conversation"
      ? ((
          await findClientSession(userId, clientKey, {
            onlyAutoOpened: true,
            projectId:
              projectId ??
              (agentUserId ? await getAgentFocusProjectId(agentUserId) : null),
          })
        )?.id ?? null)
      : null;

  // VISIBILITY FLOOR for any `ref` a declared slot carries — the SAME
  // `isOutputRefVisible` the attach-output and update doors apply, and BEFORE
  // the membrane so a ref the caller cannot see is refused to the caller who
  // wrote it rather than laundered into the human's proposal queue.
  //
  // Thrown as FORBIDDEN rather than returned: this result type has no refusal
  // member, and the door beside it (`perm.denied`) already refuses this way.
  if (declaredOutputs.length > 0) {
    const unreachable = await findUnreachableOutputRefs({
      userId,
      outputs: declaredOutputs,
    });
    if (unreachable.length > 0) {
      throw Object.assign(new Error(unreachableOutputRefError(unreachable)), {
        code: "FORBIDDEN",
      });
    }
  }

  // Governance membrane — AI callers route through proposals. A session with no
  // workspace is a personal resource and auto-grants via checkPermissionOrPropose.
  // The session's id is minted ONCE, here, and travels as `data.id`: the
  // auto-approve receipt stamps it as its targetId and the PROPOSED path makes
  // it the prospective id the executor inserts at. Left to the column default,
  // the receipt minted its own random id that no row ever had (live receipt
  // 91191f04, 2026-09-14). The dedup hash strips `id`, so retries still dedup.
  // A held start's replay brings back the id it was first given (see above).
  const sessionId = heldSessionId ?? randomUUID();

  // "Automate this next time" opens a proposal: the ONE vet every ask door runs
  // (`vetAskNextTime`). A new session has no proposal of its own yet, so a
  // foreign id on a declared slot is dropped and said back in `warnings`.
  const vettedStart = await vetAskNextTimeOutputs(declaredOutputs, {
    sessionId,
    author: agentUserId ?? userId,
  });
  const expectedOutputs = vettedStart.outputs;

  // TRACK PARAMS (0274) — resolved BEFORE the membrane so a mistyped answer
  // refuses its author rather than landing in a human's queue. Only when no
  // template resolved (a template's own params win) and the caller passed
  // answers (see `CreateFocusSessionParams.params`).
  const trackParamResolution =
    trackFiling && !playbook && params.params !== undefined
      ? validatePlaybookParams(
          readPlaybookParams(trackFiling.methodParams),
          params.params
        )
      : null;
  if (trackParamResolution && trackParamResolution.typeErrors.length > 0) {
    const [first] = trackParamResolution.typeErrors;
    throw Object.assign(new Error(describeParamTypeError(first!)), {
      code: "BAD_REQUEST",
    });
  }

  // What the subject answers is never asked, of an agent or of a person.
  const answersWith = (
    subjectId: string | null,
    supplied: Record<string, unknown> | undefined
  ) =>
    startAnswers({
      recordKind,
      declared: readPlaybookParams(playbook!.params),
      supplied,
      subjectId,
      userId,
      workspaceId: workspaceId ?? null,
      database: db,
    });

  // THE SUBJECT IS OF THE PLAYBOOK'S KIND, as the run door asks it, where the
  // playbook REQUIRES its record: on another one it has nothing to work on. One
  // that can do without starts on any record, and its steps leave that one
  // alone (`subjectMove` says so). Its roles are read in every space the caller
  // reads: a goal offers the records of its project, whatever space gave them
  // the role, and an offer is a start this door takes.
  if (
    playbook &&
    subjectEntityId &&
    (await answersWith(null, undefined)).ofRecord.length > 0
  ) {
    try {
      await assertRunSubjectMatchesPlaybook({
        subjectId: subjectEntityId,
        subjectProfile: playbook.subjectProfile,
        userId,
      });
    } catch (err) {
      if (!agentUserId || !(err instanceof SubjectKindMismatchError)) throw err;
      const { expected, actual, subjectId } = err;
      throw new SubjectKindMismatchError({
        expected,
        actual,
        subjectId,
        message: wrongRecordRefusal(
          {
            kind: expected,
            ...(await roleFacts(expected, userId)),
            projectId,
            inGoal: !!trackId,
            label: expected,
          },
          actual,
          playbook.name
        ),
      });
    }
  }
  const answers = playbook
    ? await answersWith(subjectEntityId, params.params)
    : null;
  const playbookFill = answers?.fill ?? null;

  // E3 (founder, 2026-10-27): a required param of the playbook an AGENT
  // started this session from, left unanswered, goes back to that agent before
  // the membrane — never a slot in the person's Needs you (`param-slots.ts`).
  // A person's own session still owes it below. A TRACK's method params are
  // not the agent's to supply (they are the person's answers on their own
  // goal, and `startStageSession` takes none), so they still owe.
  if (agentUserId && playbook) {
    const { missing = [], ofRecord = [] } = answers ?? {};
    if (missing.length > 0) {
      const words =
        recordKind && ofRecord.length > 0
          ? missingRecordRefusal(
              {
                kind: recordKind,
                ...(await roleFacts(recordKind, userId)),
                projectId,
                inGoal: !!trackId,
                label: ofRecord[0]!.label ?? recordKind,
              },
              missing.filter((p) => !ofRecord.includes(p)),
              playbook.name
            )
          : missingParamsRefusal(missing, playbook.name);
      throw Object.assign(new Error(words), { code: "BAD_REQUEST" });
    }
    // A goal or title that still reads `{input}` is a run that starts on a
    // placeholder: refused too, naming the input (the missing-value rule above
    // is about the VALUE, this one about the TEXT the run reads).
    const unfilled = unfilledPlaceholders(
      [goal, title],
      readPlaybookParams(playbook.params)
    );
    if (unfilled.length > 0) {
      throw Object.assign(
        new Error(unfilledPlaceholderRefusal(unfilled, playbook.name)),
        { code: "BAD_REQUEST" }
      );
    }
  }

  // A PERMISSION QUESTION WITH NO REQUEST is refused to the agent that wrote it
  // (`bare-permission-ask.ts`). One it names is filed here, and joined below.
  let permissionRequestId: string | undefined;
  let keepOwnCard: ReadonlySet<string> | undefined;
  if (agentUserId && expectedOutputs.length > 0) {
    const permissionAsk = await barePermissionAskRefusal({
      sessionId: null,
      before: [],
      after: sanitizeDeclaredOutputs(expectedOutputs),
    });
    if (permissionAsk.refusal) {
      throw Object.assign(new Error(permissionAsk.refusal), {
        code: "BAD_REQUEST",
      });
    }
    permissionRequestId = permissionAsk.requestId;
    keepOwnCard = permissionAsk.keepOwnCard;
  }

  // A CHECK THE AGENT MAY NOT DECLARE ON ITS OWN waits for the person, as the
  // update door has it: the whole start is proposed, its criteria with it.
  const verbChecks =
    agentUserId || params.throughAiDoor
      ? await ownVerbChecks(criteria, goalOfRun, playbook)
      : [];
  // A proposed start carries its playbook only with a space (`playbookId`
  // below): refused here, before it would be filed without it.
  if (verbChecks.length > 0 && playbook && !workspaceId) {
    throw Object.assign(
      new Error(
        `Not started: ${verbChecks.map((c) => c.key).join(", ")} needs a person's yes, and a start from "${playbook.name}" can wait for one only in a space. Pass workspaceId, or check it by evidence, a person or a judge.`
      ),
      { code: "BAD_REQUEST" }
    );
  }
  const perm = await checkPermissionOrPropose({
    userId,
    agentUserId,
    workspaceId: workspaceId ?? undefined,
    projectId: projectId ?? undefined,
    subjectType: "focus_session",
    action: "create",
    source: "intelligence",
    ...(verbChecks.length > 0 ? { criteriaNeedReview: true } : {}),
    // An untrusted framed view always proposes (rung 4b).
    ...(params.issuer ? { issuer: params.issuer } : {}),
    // A goal's loop never starts a run: it proposes one (W4).
    ...(params.goalLoopOf
      ? { forcePropose: true, machineAuthor: GOAL_LOOP_AUTHOR }
      : {}),
    // Carry the non-goal fields through the proposal so the approve executor
    // (proposals/approve-executors.ts, focus_session/create) can materialize a
    // full session — otherwise they'd be lost on the PROPOSED path. Only include
    // when present to keep the persisted data lean.
    data: {
      id: sessionId,
      goal,
      // Also the proposal's display name (`extractProposalName` reads `title`).
      ...(title ? { title } : {}),
      templateId,
      // A real playbook: the approve executor materializes through the SAME
      // body a direct instantiate uses (`instantiateSessionRow` via its
      // `playbookId` branch) — playbook, first stage, run shape — instead of
      // landing an untemplated row that only remembers `templateId`. That
      // branch needs the workspace the playbook runs in, so a project-only
      // (workspace-less) start keeps the legacy row on the proposed path.
      ...(playbook && workspaceId ? { playbookId: playbook.id } : {}),
      // The template's param answers ride the proposal too. Without them the
      // PROPOSED path would materialize a run that remembers nothing it was
      // given, while the direct path stored them — the two-paths-disagree
      // shape. Validated at the funnel on approval (`instantiateSessionRow`,
      // which the `playbookId` branch materializes through).
      ...(playbook && workspaceId && params.params
        ? { params: params.params }
        : {}),
      // The TRACK's param answers (0274) — the approval replay re-validates
      // them against the track's pinned params and mints the same owed slots.
      ...(trackParamResolution
        ? { trackParams: trackParamResolution.declaredValues }
        : {}),
      ...(subjectEntityId ? { subjectEntityId } : {}),
      // As asked: the approval applies the same room rule.
      ...(askedChannelId ? { channelId: askedChannelId } : {}),
      // Which rung placed it: the approval stamps it on the row as the direct
      // insert does (`proposal.workspaceId` carries the space itself).
      ...(workspacePlacement.workspaceId && workspacePlacement.rung
        ? { workspacePlacement: workspacePlacement.rung }
        : {}),
      // Sanitized BEFORE it is proposed, so the payload a human reviews is the
      // one that will be written — a proposal showing `attestedBy: "Antoine"`
      // is asking someone to approve a claim about themselves. The executor
      // floors it again at the write, because these two moments are weeks apart
      // and only the second one is the door.
      ...(expectedOutputs.length > 0
        ? { expectedOutputs: sanitizeDeclaredOutputs(expectedOutputs) }
        : {}),
      ...(agentIds.length > 0 ? { agentIds } : {}),
      // The role its agents are handed in (re-checked at approval).
      ...(handRole ? { handedRole: handRole } : {}),
      // Detour lineage must survive the PROPOSED path too, or an agent-opened
      // detour silently loses its parent on approval (the plumbed-field-with-
      // no-producer shape this whole slice exists to retire). Applied by
      // `proposals/executors/focus-session.ts` after the row is inserted.
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(suspendedIntent ? { suspendedIntent } : {}),
      ...(forOutput ? { forOutput } : {}),
      // Same reason: written at approval through `addCreateTimeBlockers`.
      ...(blockedBySessionIds.length > 0 ? { blockedBySessionIds } : {}),
      ...(blockedByEntityIds.length > 0 ? { blockedByEntityIds } : {}),
      ...(blockedByTrackIds.length > 0 ? { blockedByTrackIds } : {}),
      // Same reason: written at approval through `writeSessionTargets`.
      ...(targets.length > 0 ? { targets } : {}),
      // The birth status and the step's time ride too (P4, B5): the
      // approved row is born planned exactly as a direct start would be.
      ...(params.startNow === true ? { startNow: true } : {}),
      ...(params.awaitsBlockers === true ? { awaitsBlockers: true } : {}),
      // A start asked to stay a draft stays one once approved (`born-open.ts`).
      ...(params.draft === true ? { draft: true } : {}),
      ...stepTimeMeta,
      ...(criteria.length > 0 ? { criteria } : {}),
      // The track rides the proposal so the approved row is born inside it
      // too; `proposal.projectId` already carries the track's project.
      ...(trackId ? { trackId } : {}),
      // …at the stage it was filed at — re-validated at approval.
      ...(trackId && trackStage ? { trackStage } : {}),
      // The goal whose loop proposed it — counted by the loop, ignored by
      // the approval replay.
      ...(params.goalLoopOf ? { goalLoopOf: params.goalLoopOf } : {}),
    },
  });

  if ("denied" in perm && perm.denied) {
    throw Object.assign(new Error(perm.reason), { code: "FORBIDDEN" });
  }
  // A template's criteria join the caller's (keys unique, caller's first).
  const sessionCriteria = playbook
    ? mergeCriteria(criteria, collectPlaybookCriteria(playbook))
    : criteria;
  // What the start says about its goal's criteria: a key it checks differently
  // than the goal does; to an AI start that carries none, the open ones.
  const goalCriteriaSaid = async (carried: unknown) => {
    const line =
      goalChecksDifferLine(goalOfRun, readCriteria(carried)) ??
      (params.offerStartContext
        ? await openGoalCriteriaLine(goalOfRun, carried)
        : undefined);
    return line ? { goalCriteria: line } : {};
  };
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      ...roomNote,
      ...(await goalCriteriaSaid(sessionCriteria)),
      proposalId: perm.proposalId,
      proposalType: perm.proposalType,
      message: proposedMessageFor(
        perm.proposalType,
        verbChecks.length > 0
          ? `Focus session creation proposed for review: ${verbChecks.map((c) => c.key).join(", ")} ${verbChecks.length === 1 ? "is" : "are"} checked by a capability, which a person decides. A check by evidence, a person or a judge needs no review.`
          : "Focus session creation proposed for review"
      ),
      summary: perm.summary,
      reasoning: perm.reasoning,
      reviewPath: perm.reviewPath,
      reviewUrl: perm.reviewUrl,
      ...(perm.deferred
        ? { deferred: true as const, ref: perm.deferredRef }
        : {}),
    };
  }

  // PARAMS — the same pure validator the run funnel uses, so this door and
  // `instantiateSessionRow` can never disagree about what an answer is. A
  // MISTYPED value refuses (a malformed call, not an unanswered question); a
  // missing required one becomes an owed slot, for the reason stated on
  // `CreateFocusSessionParams.params`.
  const paramResolution = playbook
    ? validatePlaybookParams(
        readPlaybookParams(playbook.params),
        playbookFill?.values
      )
    : trackParamResolution;
  if (paramResolution && paramResolution.typeErrors.length > 0) {
    const [first] = paramResolution.typeErrors;
    throw Object.assign(new Error(describeParamTypeError(first!)), {
      code: "BAD_REQUEST",
    });
  }
  const paramSlots: ExpectedOutput[] = paramOwedSlots(
    paramResolution?.missingRequired ?? [],
    playbook?.name ?? trackFiling?.trackName ?? "This session",
    new Date().toISOString(),
    PARAM_SLOT_CIRCUMSTANCE.started,
    playbookFill?.inferred
  );

  // The caller's own slots first (its wording wins a label collision), then
  // the PLAYBOOK's deliverables it does not already declare. Until these were
  // merged here, a session started from a playbook only SNAPSHOTTED them on
  // its `playbook_runs` row: nobody owed them and nothing could complete
  // them. The follow door merges them the same way (`playbook-slots.ts`), so
  // following the same playbook later adds none twice. Not stamped with the
  // agent's ask provenance: the playbook declared them, not the agent.
  const declaredSlots = fileAskList(
    [],
    sanitizeDeclaredOutputs(expectedOutputs),
    {
      door: "session_start",
      provenance: { askedBy: agentUserId },
      ...(permissionRequestId
        ? {
            context: {
              now: new Date(),
              openAccessRequestId: permissionRequestId,
              keepOwnCard,
            },
          }
        : {}),
    }
  );
  // A record already further on: the run is born at the step that fits it, and
  // owes nothing of the steps behind (`fitting-start.ts`).
  const fitting =
    playbook && bornStatus === "active"
      ? await readFittingStart({ playbook, subjectEntityId, workspaceId })
      : null;
  const bornCriteria = fitting?.criteria(sessionCriteria) ?? sessionCriteria;
  const methodDeclares = playbook
    ? sanitizeDeclaredOutputs(
        playbookSlotsMissingFrom(playbook, [...declaredSlots, ...paramSlots])
      )
    : [];
  const playbookSlots: ExpectedOutput[] =
    fitting?.outputs(methodDeclares) ?? methodDeclares;

  // Session + its playbook_runs ledger row land in ONE transaction: the
  // correlationId idempotency check returns the existing session on retry, so
  // a partial state (session without its run row) could never be repaired.
  //
  // RACE: the twin check above runs outside any lock, so two concurrent starts
  // of the same work both passed it. The per-(user, scope, goal) advisory lock
  // serializes check+insert: the second waits, re-reads, and returns the
  // first's row as `deduped`. Case-insensitive, like the matcher. Skipped where
  // the matcher never dedups (a template run, or `forceCreate`).
  const lockTwins = !templateId && !params.forceCreate;
  const outcome = await db.transaction(async (tx) => {
    // Taken BEFORE the twin lock, and only by `startStageSession`, so the lock
    // order is the same for every caller that takes both.
    if (params.oneOpenPerStage && trackId && trackStage) {
      await tx.execute(
        drizzleSql`select pg_advisory_xact_lock(hashtext(${`stage-session|${userId}|${trackId}|${trackStage}`}))`
      );
      const open = await openStageSession(
        trackId,
        trackStage,
        userId,
        tx as unknown as typeof db
      );
      if (open) return { deduped: open, session: undefined };
    }
    if (params.oneOpenPerClientKey && clientKey) {
      await tx.execute(
        drizzleSql`select pg_advisory_xact_lock(hashtext(${`client-key-session|${userId}|${clientKey}`}))`
      );
      const open = await findStandingSession(
        userId,
        clientKey,
        tx as unknown as typeof db
      );
      if (open) return { deduped: open, session: undefined };
    }
    if (lockTwins) {
      // The key is shared with the approve executor (`sessionTwinLockKey`),
      // so a direct create and an approval of the same work serialize.
      await tx.execute(
        drizzleSql`select pg_advisory_xact_lock(hashtext(${sessionTwinLockKey({
          userId,
          goal,
          workspaceId,
          projectId,
          parentSessionId,
          trackId,
          trackStage,
        })}))`
      );
      const raced = await findOpenSessionTwin({
        userId,
        goal,
        workspaceId,
        projectId,
        parentSessionId,
        templateId,
        ...(trackId ? { track: { trackId, trackStage } } : {}),
        database: tx as unknown as typeof db,
      });
      if (raced.exact) return { deduped: raced.exact, session: undefined };
    }

    // No session is stored nameless (plan 9992207a, c-auto-titles): with no
    // title given, the pod derives one from the goal (or the playbook) and
    // marks it `derived`, so the background titler may still improve it and a
    // person's or agent's own title always wins.
    const derivedTitle = title ? null : derivedSessionTitle({ goal, playbook });
    // The playbook's own slots and its missing parameters: filed by the
    // playbook, never stamped with the agent's provenance.
    const methodSlots = withBirthStageSlots(
      playbook,
      [...declaredSlots, ...playbookSlots],
      fitting?.stageKey
    );
    const birthSlots = stampPlaybookAsks(
      fileAskList(
        declaredSlots,
        [
          // An agent declaring a slot the person owes from birth asked it.
          ...methodSlots,
          ...paramSlots,
        ],
        { door: "session_start_playbook" }
      ),
      // What follows the caller's own declarations is the playbook's.
      methodSlots.slice(declaredSlots.length)
    );

    const fields = {
      workspaceId,
      projectId,
      // Only ever set together with the track's own project (see above).
      ...(trackId ? { trackId, trackStage } : {}),
      subjectEntityId,
      title: title ?? derivedTitle,
      goal,
      templateId,
      // The playbook's definition, snapshotted by THE row writer's rule
      // (`insert-focus-session.ts`): playbookId, the session's own copy of
      // the stages, the first stage as `currentStage`, every slot keyed.
      //
      // `owedSince` is present IFF `owner === 'human'`, and that invariant has
      // to hold from BIRTH, so the caller's slots went through the whole
      // write-authority floor (`sanitizeDeclaredOutputs`: no forged
      // `attestedBy`, no `retiredAt`) above. The param slots are appended
      // AFTER the floor, deliberately: they are server-minted, and the floor
      // exists to strip exactly the `owner`/`owedSince` a caller must not
      // forge. The first stage's own outputs are owed from birth too
      // (`withBirthStageSlots`), the rule every later advance applies.
      ...sessionDefinitionColumns(
        playbook,
        birthSlots,
        bornCriteria,
        fitting?.stageKey
      ),
    };

    let session: typeof focusSessions.$inferSelect | undefined;
    // What the adopted receipt already asked: never announced again.
    let adopteeOutputs: ExpectedOutput[] = [];
    if (adoptId) {
      // A name a person or agent chose survives adoption; a DERIVED one does
      // not (it describes the writes that opened the row, not this goal).
      const [adoptee] = await tx
        .select({
          title: focusSessions.title,
          metadata: focusSessions.metadata,
          workspaceId: focusSessions.workspaceId,
          expectedOutputs: focusSessions.expectedOutputs,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, adoptId))
        .limit(1);
      adopteeOutputs = (adoptee?.expectedOutputs ?? []) as ExpectedOutput[];
      const adoptKeepsTitle = adoptee ? !canAutoRetitle(adoptee) : false;
      // ADOPT the client's auto-opened session. It stops being a write receipt
      // (the `kind` marker goes) and becomes this unit of work, bound to the
      // client; an explicit title is the agent's own (`titleSource: agent`),
      // which automation never overwrites.
      const [adopted] = await tx
        .update(focusSessions)
        .set({
          ...fields,
          // What the start did not say keeps what the auto-opened row had
          // (the workspace its first write landed in). Drizzle drops
          // `undefined` keys from a SET.
          //
          // The NAME is the exception: the row's derived name describes the
          // WRITES that opened it, and this start gives the row a different
          // goal — keeping it would leave the session called after something
          // else (live: a research session inherited "[dogfood] the Research
          // pack is enabled…" from the write that opened the receipt). With no
          // explicit title, the old derived name is replaced by one derived
          // from the NEW goal (still `derived`, so the titler may improve it).
          // A title a person or agent chose is never touched.
          title: title ?? (adoptKeepsTitle ? undefined : derivedTitle),
          // Its space moves through THE move below (room and outputs with it).
          workspaceId: undefined,
          projectId: projectId ?? undefined,
          subjectEntityId: subjectEntityId ?? undefined,
          ...(playbook ? { origin: "playbook" as const } : {}),
          ...(channelId ? { channelId } : {}),
          ...(directAgentIds.length > 0 ? { agentIds: directAgentIds } : {}),
          ...(correlationId ? { correlationId } : {}),
          metadata: drizzleSql`(coalesce(${focusSessions.metadata}, '{}'::jsonb) - 'kind' - 'autoOpened') || ${JSON.stringify(
            {
              clientKey,
              adoptedAt: new Date().toISOString(),
              ...originChannel,
              ...(fitting ? { [START_STANDING_META_KEY]: fitting.say } : {}),
              ...stepTimeMeta,
              ...(governance ? { governance } : {}),
              ...playbookOptOutPatch(params.templateId, params.bindOnFacts),
              ...workspacePlacementPatch(workspacePlacement),
              // The role its agents are handed in (`handedRole`).
              ...handedRolePatch(roleHandedAgentIds, handRole?.slug),
              // What this run was actually given — same key, same meaning as
              // the run funnel's (`RUN_PARAMS_METADATA_KEY`). Only when a
              // playbook resolved; an ad-hoc session has no params to store.
              ...(paramResolution
                ? { [RUN_PARAMS_METADATA_KEY]: paramResolution.declaredValues }
                : {}),
              ...(title
                ? titleSourcePatch("agent")
                : adoptKeepsTitle
                  ? {}
                  : titleSourcePatch("derived")),
              // Adopted, the receipt stops being one: born open unless a draft.
              // A playbook start is `origin: "playbook"`, never a draft.
              ...bornOpenReceipt({
                acceptedBy: userId,
                agentStarted: !!agentUserId && !playbook,
                draft: params.draft,
                existing: adoptee?.metadata,
              }),
            }
          )}::jsonb`,
          updatedAt: new Date(),
        })
        .where(
          and(eq(focusSessions.id, adoptId), eq(focusSessions.userId, userId))
        )
        .returning();
      session = adopted;
      // The start placed it elsewhere than the receipt's first write did:
      // re-home the session, its room and its outputs together.
      if (adopted && workspaceId && adoptee?.workspaceId !== workspaceId) {
        await applySessionWorkspaceMove(tx, {
          sessionId: adopted.id,
          channelId: adopted.channelId,
          workspaceId,
          rung: workspacePlacement.rung ?? "explicit",
        });
        [session] = await tx
          .select()
          .from(focusSessions)
          .where(eq(focusSessions.id, adopted.id))
          .limit(1);
      }
    }
    // Not adopting — or the auto-opened row went away since the lookup.
    const adopted = !!session;
    if (!session) {
      // THE ONE row writer (`insert-focus-session.ts`).
      session = await insertFocusSessionRow(tx as unknown as typeof db, {
        id: sessionId,
        userId,
        goal,
        // P4: a step that waits at birth is born planned (see the param).
        status: bornStatus,
        // No title ⇒ the writer derives one (the same `derivedSessionTitle`).
        title,
        correlationId: correlationId ?? null,
        workspaceId,
        projectId,
        trackId,
        trackStage,
        subjectEntityId,
        templateId,
        playbook,
        startStageKey: fitting?.stageKey,
        expectedOutputs: birthSlots,
        criteria: bornCriteria,
        // Binds the session to the calling client (write attribution); an
        // explicit title is its author's (agent or person), which automation
        // never renames.
        metadata: {
          ...(fitting ? { [START_STANDING_META_KEY]: fitting.say } : {}),
          ...(clientKey
            ? { clientKey, ...conversationCwdPatch(clientKey) }
            : {}),
          ...originChannel,
          // The agent that starts it (orient's `handedToYou` leaves it out).
          ...startedByAgentPatch(agentUserId),
          // The role the agents it starts handed to wear (`handedRole`).
          ...handedRolePatch(roleHandedAgentIds, handRole?.slug),
          ...(governance ? { governance } : {}),
          ...(params.standing ? { standing: params.standing } : {}),
          ...playbookOptOutPatch(params.templateId, params.bindOnFacts),
          ...workspacePlacementPatch(workspacePlacement),
          ...(title ? titleSourcePatch(agentUserId ? "agent" : "human") : {}),
          // The step's window and deadline (B5).
          ...stepTimeMeta,
          // @see the adopt branch above.
          ...(paramResolution
            ? { [RUN_PARAMS_METADATA_KEY]: paramResolution.declaredValues }
            : {}),
          // An agent's session is born open, unless it asked to be a draft.
          // (`born-open.ts`; a playbook start is never a draft).
          ...bornOpenReceipt({
            acceptedBy: userId,
            agentStarted: !!agentUserId && !playbook,
            draft: params.draft,
          }),
        },
        // Typed origin (migration 0240) — stamped from what this door already
        // resolved, never re-sniffed from metadata. A session created here is
        // a playbook run exactly when `templateId` resolved to a real
        // playbook; automation-origin sessions never come through here, they
        // come through `openRunSession`. Otherwise the discriminator is
        // `agentUserId` — the SAME fact the governance membrane above already
        // used to decide whether this write needs a proposal. An agent
        // identity means an agent opened the session ("agent"); its absence
        // means a person did ("human").
        origin: playbook ? "playbook" : agentUserId ? "agent" : "human",
        channelId,
        agentIds: directAgentIds,
      });
    }

    // The playbook_runs ledger row so the runs feed sees the session, with
    // THE shared snapshot (`buildDefinitionSnapshot`), minus the executor
    // dispatch: starting a session is "I'm working on this playbook". Its
    // starter holds it, working from birth (`running`); an agent's hand-off
    // leaves it `queued` until that agent claims it. A run a person handed
    // to an agent is born by the dispatch below, once the room exists.
    if (playbook && !runChoice) {
      const handedTo = handedOff[0];
      await insertPlaybookRun(tx, {
        workspaceId,
        playbookId: playbook.id,
        sessionId: session.id,
        executor: playbook.executor,
        // A planned step's run waits with it and starts when it wakes (P4).
        sessionStatus: bornStatus,
        holder: handedTo
          ? runHolder("agent", handedTo)
          : starterHolder(userId, agentUserId),
        writerUserId: userId,
        agentUserId,
        definitionSnapshot: buildDefinitionSnapshot(playbook),
      });
    }
    // A slot born owed by the person, filed by an AGENT, tells them. The
    // person starting their own session is not news.
    const needsYou = await oweSessionNeedsYou(tx as unknown as typeof db, {
      sessionId: session!.id,
      byAgent: !!agentUserId,
      agentUserId,
      reason: { kind: "slots", before: [], after: session!.expectedOutputs },
    });
    // Each ask this start CREATES, recorded with the row: all of a new row's,
    // and on an adopted receipt only those it did not already hold.
    const asked = await oweSlotsAsked(tx, {
      userId,
      sessionId: session!.id,
      before: adopted ? adopteeOutputs : [],
      after: (session!.expectedOutputs ?? []) as ExpectedOutput[],
      askerOf: askerOnSlot,
    });
    return {
      session: session!,
      adopted,
      deduped: undefined,
      needsYou,
      asked,
    };
  });
  if (outcome.deduped) {
    return {
      status: "deduped",
      session: outcome.deduped,
      candidates: [],
      ...notCarried(outcome.deduped.criteria),
    };
  }
  const created = outcome.session!;

  // Gate 2: always mint a work channel when the caller did not supply one
  // (parity with runPlaybook). Re-load so the returned row includes channelId.
  let sessionOut = created;
  if (!created.channelId) {
    const channelId = await ensureSessionChannel({
      sessionId: created.id,
      userId,
      workspaceId: created.workspaceId,
      goal: created.goal,
    });
    if (channelId) {
      const reloaded = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, created.id),
      });
      if (reloaded) sessionOut = reloaded;
    }
  }

  // BIRTH STAGE = SUBJECT STATUS (finding e100ddf6): the session was seeded
  // INTO its first stage, so that stage's `subjectStatus` is written now, by
  // the advance's own rule and writer (ungated writes, gated holds). After the
  // commit, never inside it: a subject write that fails is reported on the
  // reply, and never fails a session that already exists.
  // Born further on, its record's status already stands: there is none to write.
  const subjectMove = fitting
    ? {
        status: "skipped" as const,
        reason: "already_set" as const,
        now: fitting.now,
        say: fitting.say,
      }
    : await writeSessionBirthSubjectMove({
        session: sessionOut,
        userId,
        agentUserId: agentUserId ?? null,
      });

  // The run a person handed to an agent: dispatched to it on the session's
  // room (a dispatch agent's provider task starts it; a pull agent finds it
  // handed to it). The dispatch enters the first stage itself.
  if (playbook && runChoice) {
    if (!sessionOut.channelId) {
      throw new Error(
        `Session ${sessionOut.id} has no room, so its run could not be handed to the agent.`
      );
    }
    const { dispatchRunOnSession } =
      await import("../playbooks/run-playbook.js");
    await dispatchRunOnSession({
      playbook,
      sessionId: sessionOut.id,
      channelId: sessionOut.channelId,
      actorId: userId,
      workspaceId: sessionOut.workspaceId ?? null,
      params: paramResolution?.declaredValues ?? {},
      subjectId: sessionOut.subjectEntityId ?? null,
      agentType: null,
      handOff: runChoice.handOff,
      runOn: runChoice.runOn,
    });
  }

  // BIRTH: a session born on a playbook starts its first stage now — the
  // stage runner records who works it (`enterStage`, spec 7111934d §3.1).
  // After the commit; never throws.
  if (playbook && !runChoice && sessionOut.currentStage) {
    const { enterStage } = await import("../playbooks/stage-runner.js");
    await enterStage({
      sessionId: sessionOut.id,
      stageKey: sessionOut.currentStage,
      cause: { kind: "birth" },
    });
  }

  let gradeSlotsFailed = false;
  // GRADES DECLARED UP FRONT (W5): a criterion the person grades that names
  // its output gets its grade slot now, owed once that output is delivered.
  // After the commit, through the slot door's own lock; it never throws (a
  // failure is logged), and the reply shows the slots it filed.
  if (sessionCriteria.some((c) => c.check.kind === "human" && c.outputKey)) {
    const { fileDeclaredGradeSlots } = await import("./evaluations/record.js");
    const grades = await fileDeclaredGradeSlots(sessionOut.id, {
      handOff: { byAgent: !!agentUserId, agentUserId },
      // A grade card is an ask of its own, born after the insert.
      asked: { userId, agentUserId: null },
    });
    await dispatchOwed(grades.askedOwed);
    await dispatchNeedsYou(grades.needsYou);
    if (grades.outputs) {
      sessionOut = { ...sessionOut, expectedOutputs: grades.outputs };
    }
    // Logged by the door with the session id; the reply says it too.
    if (grades.error) gradeSlotsFailed = true;
  }

  // Parent lineage: `child --spawned_from--> parent` (+ the suspend note on the
  // parent). AFTER the session exists, and never inside the transaction — a bad
  // parent handle must not roll back a legitimate session. The producer owns the
  // owner floor and the "never inherit governance" invariant.
  // Best-effort by CONTRACT, not by luck: the session row is already committed,
  // so anything thrown here would hand the caller a 500 over a session that
  // exists. But best-effort is not SILENT: both the producer's expected misses
  // and the unexpected throws land on `parentLink`, so a caller who asked for a
  // parent is told whether it got one.
  let parentLink: CreateTimeParentLink | undefined;
  if (parentSessionId) {
    try {
      // The output this child is spawned FOR: recorded only when the spawner
      // may write the parent and the parent declares it (W7).
      const target = forOutput?.trim()
        ? await resolveSpawnTarget({
            parentSessionId,
            userId,
            agentUserId,
            forOutput,
          })
        : undefined;
      const spawn = await recordSessionSpawn({
        childSessionId: sessionOut.id,
        parentSessionId,
        userId,
        workspaceId: sessionOut.workspaceId,
        suspendedIntent,
        forOutput: target?.status === "recorded" ? target.key : null,
      });
      parentLink = spawn.linked
        ? {
            status: "linked",
            parentSessionId,
            suspendedIntentRecorded: spawn.suspendedIntentRecorded,
            ...(target ? { forOutput: target } : {}),
          }
        : { status: "failed", parentSessionId, reason: spawn.reason };
      // A detour (suspendedIntent) blocks the parent on this child. Same
      // write door as a declared blocker, and NOT a second proposal: the
      // session create already passed the gate, and `spawned_from` is written
      // the same way. A slice (parent only, no suspended intent) does not block.
      if (
        parentLink.status === "linked" &&
        typeof suspendedIntent === "string" &&
        suspendedIntent.trim()
      ) {
        try {
          const [report] = await addCreateTimeBlockers({
            sessionId: parentSessionId,
            blockerSessionIds: [sessionOut.id],
            userId,
          });
          parentLink = { ...parentLink, blocksParent: report ?? null };
        } catch (blockErr) {
          logger.warn(
            { err: blockErr, sessionId: sessionOut.id, parentSessionId },
            "detour blocked_by edge failed — session and spawned_from kept"
          );
          parentLink = {
            ...parentLink,
            blocksParent: {
              blockerSessionId: sessionOut.id,
              status: "failed",
              reason: "error",
              message:
                blockErr instanceof Error ? blockErr.message : String(blockErr),
            },
          };
        }
      }
    } catch (err) {
      logger.warn(
        { err, sessionId: sessionOut.id, parentSessionId },
        "recordSessionSpawn failed — session kept, spawned_from edge not written"
      );
      parentLink = {
        status: "failed",
        parentSessionId,
        reason: "error",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // Create-time blockers, after the row exists, each reported per id. The
  // governance judgement for an agent caller is the helper's (same as POST /links).
  const sessionBlockerLinks =
    blockedBySessionIds.length > 0
      ? await addCreateTimeBlockers({
          sessionId: sessionOut.id,
          blockerSessionIds: blockedBySessionIds,
          userId,
          agentUserId,
        })
      : [];
  // A decision or a goal it waits on: the same governed dependency door.
  const unitBlockers =
    blockedByEntityIds.length > 0 || blockedByTrackIds.length > 0
      ? await applyUnitBlockerEdits({
          from: { type: "session", id: sessionOut.id },
          add: { entity: blockedByEntityIds, track: blockedByTrackIds },
          remove: { entity: [], track: [] },
          userId,
          agentUserId,
          sessionId: sessionOut.id,
          door: "createFocusSession",
        })
      : { links: [] };
  const allBlockerLinks = [...sessionBlockerLinks, ...unitBlockers.links];
  const blockerLinks = allBlockerLinks.length > 0 ? allBlockerLinks : undefined;

  // The TARGETS, after the row exists, through THE writer a worker's batch
  // uses: the start already passed the gate, as `spawned_from` above.
  let targetsWrite: SessionTargetsWrite | undefined;
  if (targets.length > 0) {
    targetsWrite = await writeSessionTargets({
      sessionId: sessionOut.id,
      workspaceId: sessionOut.workspaceId ?? null,
      entityIds: targets,
    });
  }

  // A slot can be born blocked; the same safety net as every other block door.
  const blockGuidelines = await guidanceForBlockedSlots({
    userId,
    workspaceId: sessionOut.workspaceId ?? null,
    slots: newlyBlockedSlots(
      [],
      sessionOut.expectedOutputs as ExpectedOutput[] | null
    ),
  });

  await dispatchOwed(outcome.asked ?? []);
  await dispatchNeedsYou(outcome.needsYou);

  const warnings = droppedAskWarnings(
    (expectedOutputs ?? []) as Parameters<typeof droppedAskWarnings>[0],
    (sessionOut.expectedOutputs ?? []) as Parameters<
      typeof droppedAskWarnings
    >[1]
  );
  // A criterion whose outputKey names no output of the session as born: it
  // checks nothing yet — said back, never refused (the update door's rule).
  warnings.push(...vettedStart.notes);
  warnings.push(...outputKeyWarnings(criteria, sessionOut.expectedOutputs));
  if (gradeSlotsFailed) {
    warnings.push(
      "The grade cards this session's criteria declare could not be filed yet; they are filed on the next criteria change."
    );
  }

  // Recall: look for raw captures/notes that could help this session, in the
  // background (`session-recall.ts`; an automation's session is skipped
  // there). Never awaited on the job, never fails the start; the 2-min sweep
  // is the floor if this enqueue drops. An ADOPTED session is a start too: the
  // auto-opened receipt only now becomes a unit of work with a goal.
  void enqueueSessionRecall(sessionOut.id, "start");

  // The inputs a playbook start used that nobody gave (a declared default, a
  // value its subject holds): one plain line in the room, never a question.
  if (playbook && playbookFill) {
    await announceRunInputs({
      session: {
        id: sessionOut.id,
        userId,
        channelId: sessionOut.channelId ?? null,
      },
      declared: readPlaybookParams(playbook.params),
      supplied: params.params,
      fill: playbookFill,
    });
  }

  // BIND ON FACTS (d01–d03): the explicit bind is recorded; otherwise the
  // ladder decides from facts and binds through the follow door. A courtesy
  // of the door, never a gate: a failure is said back on the line, and the
  // session stays as it was created.
  let binding: string | undefined;
  if (params.bindOnFacts) {
    try {
      const { bindOnFacts: bindSessionOnFacts, stampBoundBy } =
        await import("./bind-on-facts.js");
      if (playbook) {
        await stampBoundBy(sessionOut.id, {
          rung: "explicit",
          reason: "you named it",
          playbookId: playbook.id,
          phase: "start",
          at: new Date().toISOString(),
        });
      } else if (!sessionOut.playbookId) {
        const bound = await bindSessionOnFacts({
          sessionId: sessionOut.id,
          userId,
          agentUserId,
          phase: "start",
          title: sessionOut.title ?? null,
          workspaceId: sessionOut.workspaceId ?? null,
          subjectEntityId: sessionOut.subjectEntityId ?? null,
          // `templateId: null` declines the parent's playbook (finding
          // 42e4af30): a lane opting out does not inherit it. Omitted = the
          // lane follows its parent. A subject or `main red:` fact still binds.
          parentSessionId: params.templateId === null ? null : parentSessionId,
        });
        binding = bound.line;
        if (bound.decision === "bind") {
          // The words were never going to bind; the fact did.
          playbookCandidates = undefined;
          const reloaded = await db.query.focusSessions.findFirst({
            where: eq(focusSessions.id, sessionOut.id),
          });
          if (reloaded) sessionOut = reloaded;
        }
      }
    } catch (err) {
      logger.warn(
        { err, sessionId: sessionOut.id },
        "bind on facts failed — the session starts unbound"
      );
      binding =
        "No playbook bound: the pod could not read the facts to decide.";
    }
  }

  // The hand-offs this start named, each through the ONE hand-off gate now
  // that the session exists to be handed. Granted ⇒ attached through the
  // roster door; proposed ⇒ approval attaches it; denied ⇒ said back. AFTER
  // the bind above: the work fit reads the session's work protocol, and a
  // session the facts bound to a playbook is a playbook run, not the ad-hoc
  // code session it was a moment before (review of #1761).
  const handOffs: AgentHandOffDecision[] = [];
  if (agentUserId) {
    for (const agentId of handedOff) {
      const decision = await gateAgentHandOff({
        userId,
        agentUserId,
        workspaceId: sessionOut.workspaceId,
        sessionId: sessionOut.id,
        goal: sessionOut.goal,
        title: sessionOut.title,
        agentId,
        ...(handRole ? { handedRole: handRole } : {}),
      });
      if (decision.status === "granted") {
        const attached = await attachSessionAgent({
          sessionId: sessionOut.id,
          agentId,
          userId,
          role: handRole?.slug ?? null,
        });
        if (attached.status === "attached") {
          sessionOut = { ...sessionOut, agentIds: attached.agentIds };
        }
      }
      handOffs.push(decision);
    }
  }

  // START OFFERS (F5/F6) — a courtesy, never a gate: each part reports its
  // own failure, and a throw past them reads `unavailable`, never "none".
  const offers: StartOffersRead | undefined = params.offerStartContext
    ? await readStartOffers({
        userId,
        sessionId: sessionOut.id,
        projectId: sessionOut.projectId ?? null,
        trackId: sessionOut.trackId ?? null,
        title: sessionOut.title ?? null,
        goal: sessionOut.goal,
        // The facts a `homes` offer reads when the start landed nowhere.
        subjectEntityId: sessionOut.subjectEntityId ?? null,
        conversationCwd: readConversationCwd(sessionOut.metadata),
        agentUserId: agentUserId ?? null,
      }).catch((err): StartOffersRead => {
        logger.warn({ err }, "start offers NOT read — unavailable");
        return {
          status: "unavailable",
          reason: "The goals and sessions near this one could not be read.",
        };
      })
    : undefined;

  return {
    status: "created",
    session: sessionOut,
    ...roomNote,
    ...(offers ? { offers } : {}),
    ...(await goalCriteriaSaid(sessionOut.criteria)),
    ...(handOffs.length > 0 ? { handOffs } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(blockGuidelines ? { blockGuidelines } : {}),
    ...(parentLink ? { parentLink } : {}),
    ...(blockerLinks ? { blockerLinks } : {}),
    ...(twinMatch.candidates.length > 0
      ? { candidates: twinMatch.candidates }
      : {}),
    ...(playbookCandidates ? { playbooks: playbookCandidates } : {}),
    ...(binding ? { binding } : {}),
    ...(outcome.adopted ? { adopted: true as const } : {}),
    ...(subjectRefResolution ? { subjectRef: subjectRefResolution } : {}),
    ...(targetsWrite ? { targets: targetsWrite } : {}),
    ...(subjectMove ? { subjectMove } : {}),
  };
}
