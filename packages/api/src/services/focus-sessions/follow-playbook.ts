/**
 * FOLLOW A PLAYBOOK — bind a LIVE session to a playbook, or release it.
 *
 * ── What this is, and what it deliberately is not ───────────────────────────
 * A session that follows a playbook JOINS THAT PLAYBOOK'S RUNS and STAYS WORK.
 * `playbookId` is written and a `playbook_runs` row is minted, so the session
 * appears in the playbook's runs feed — the founder's reason for the 2026-09-20
 * decision, "so we can easily get every run of one playbook", still holds.
 *
 * CHANGED 2026-10-12 (work model L5, follow ≠ run): until then the follow also
 * reclassified the row from `work` to `run`, so it left its owner's work lens.
 * It no longer does. `projectSessionKind` (`session-kind.ts`) reads the
 * `followedVia` mark this door stamps and keeps the session `work`: a person
 * opened it, and attaching a method does not make it a machine run. Only the
 * kind changed; the runs-feed membership did not. `becameRun` is therefore
 * always `false` now (kept on the wire for compatibility).
 *
 * It is NOT an instantiate. `instantiateSessionRow` (`playbook-lifecycle.ts`)
 * INSERTs a row built from the definition: it rebuilds `title`/`goal` from the
 * playbook name, stamps `origin: "playbook"`, COPIES `expectedOutputs`
 * wholesale and seeds `currentStage` from the first stage. Every one of those
 * is correct at birth and wrong mid-flight, so none of them happens here:
 *
 *   - `title` / `goal` / `origin` are NEVER rewritten. `goal` is the dedup key
 *     (`findOpenSessionTwin`, the advisory lock in `create-session.ts`), so
 *     rewriting it silently changes what dedups against what; `origin` answers
 *     "what shaped this row" and a person opened it — that stays true.
 *   - `expectedOutputs` and `criteria` MERGE through the two helpers that
 *     already exist (`mergeExpectedOutputs` by label, `mergeCriteria` by key).
 *     A wholesale copy would destroy live human-owned blocked slots and their
 *     `owedSince` clocks — the deliverables a person is actually waiting on.
 *   - `currentStage` is NEVER auto-seeded. The caller NAMES the stage the work
 *     is already in (`followStageKey`) or the session stays at NULL. Seeding
 *     stage 1 onto half-done work is Jira's unmapped-status failure, shipped by
 *     someone else already: an issue whose status does not exist in the new
 *     workflow becomes hidden from most views and cannot be transitioned.
 *
 * ── The definition is PINNED ────────────────────────────────────────────────
 * The `playbook_runs` row is minted WITH a `definitionSnapshot`, because
 * `resolveStageGateForSession` (`playbooks/stage-gate.ts`) reads the snapshot
 * FIRST and falls back to the live `playbooks.stages` row when there is none.
 * Without a snapshot an edit to the playbook could add or remove a gate under a
 * session already running — Temporal's lesson (an in-flight execution keeps its
 * own definition), and the same reason `create-session.ts` snapshots.
 *
 * ── The grant widening is GOVERNED ──────────────────────────────────────────
 * A playbook's granted capabilities are read AT RUN TIME from its `grants`
 * links (`playbook-lifecycle.ts` header, `run-playbook.ts`), never copied. So
 * attaching silently widens what the session may call — no copy, no record, no
 * review. That widening goes through `checkPermissionOrPropose` with the SAME
 * `focus_session/grant_capability` subject+action the explicit
 * `focusSessions.grantCapability` door uses, and a `propose` verdict REFUSES
 * the attach rather than performing it and filing a note about it.
 */

import type { FittingStart } from "./fitting-start.js";
import { START_STANDING_META_KEY } from "./session-metadata.js";
import { TRPCError } from "@trpc/server";
import {
  db,
  isUsableInSpace,
  notUsableInSpaceReason,
  focusSessions,
  playbooks,
  playbookRuns,
  proposals,
  ProposalStatus,
  eq,
  and,
  desc,
  drizzleSql,
  liveRunStatusWhere,
  listHolds,
  insertPlaybookRun,
  starterHolder,
  setRunStatus,
  oweSlotTransitions,
  workUnitActorOf,
} from "@synap/database";
import type { FocusSession } from "@synap/database";
import {
  collectPlaybookCriteria,
  criteriaOverflow,
  isAbsentParamValue,
  mergeCriteria,
  readCriteria,
  readPlaybookParams,
  validatePlaybookParams,
  type ExpectedOutput,
  type PlaybookParam,
  type PlaybookStage,
  type SessionCriterion,
} from "@synap/playbooks";
import {
  CHECK_GATE_METADATA_KEY,
  isTerminalSessionStatus,
} from "@synap-core/types/focus-sessions";
import {
  nameSharedKeyOutputs,
  LIVE_RUN_STATUSES,
} from "@synap-core/types/units";
import {
  askedParamNames,
  missingParamsRefusal,
  paramOwedSlots,
  PARAM_SLOT_CIRCUMSTANCE,
  retireSuppliedParamSlots,
  suppliedParamNames,
  unfilledPlaceholderRefusal,
  unfilledPlaceholders,
} from "./param-slots.js";
import { fileAskList } from "./file-ask-list.js";
import { RUN_PARAMS_METADATA_KEY } from "../playbooks/playbook-lifecycle.js";
import { fillRunParams } from "../playbooks/fill-run-params.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  createLinks,
  resolveGrantedCapabilities,
  getLinksFor,
} from "../links/links-service.js";
import { normalizeExpectedLabel } from "./satisfy-expected-output.js";
import { carrySlotKeys } from "./slot-keys.js";
import { playbookSlotsMissingFrom } from "./playbook-slots.js";
import { stageSlotsThrough } from "./stage-slots.js";
import {
  guidanceForBlockedSlots,
  newlyBlockedSlots,
  type BlockGuidance,
} from "./block-guidelines.js";
import { dispatchOwed } from "@synap/events";
import { dispatchNeedsYou, oweSessionNeedsYou } from "./needs-you-raised.js";
import {
  askerOnSlot,
  oweSlotsAsked,
  stampPlaybookAsks,
} from "./slot-asked-event.js";
import {
  mergeExpectedOutputs,
  sanitizeDeclaredOutputs,
} from "./update-session.js";
import { STAGE_GATE_TARGET_TYPE } from "../playbooks/stage-gate.js";
import { buildDefinitionSnapshot } from "../playbooks/run-playbook.js";
import { settleParentAutomationRunFromChild } from "@synap/jobs";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "follow-playbook" });

// The follow receipt's keys live in a leaf (the close door reads them).
import {
  FOLLOWED_AT_METADATA_KEY,
  FOLLOWED_VIA_ATTACH,
  FOLLOWED_VIA_METADATA_KEY,
  UNFOLLOWED_AT_METADATA_KEY,
} from "./follow-markers.js";
export {
  FOLLOWED_AT_METADATA_KEY,
  FOLLOWED_VIA_ATTACH,
  FOLLOWED_VIA_METADATA_KEY,
  UNFOLLOWED_AT_METADATA_KEY,
};

/**
 * What the door DID, as the UIs must render it.
 *
 * `mergedCriteria` / `mergedOutputs` mean two different (and both stated)
 * things depending on `action`, which is why `action` is on the wire rather
 * than inferred: on `attached` they are the numbers ADDED by the playbook; on
 * `detached` they are the numbers KEPT (the session's totals), because the
 * structure a person may already have graded is not deleted on release.
 */
export interface FollowOutcome {
  action: "attached" | "detached";
  /** Attach: the playbook now followed. Detach: always `null` — nothing is. */
  playbookId: string | null;
  /** The playbook's name — attach: the new one; detach: the one released. */
  playbookName: string | null;
  /** The stage this session is in. NULL unless the caller NAMED one. */
  stageKey: string | null;
  /**
   * Always `false` since 2026-10-12: following no longer makes the row a run
   * (see the header). Kept so older readers of the wire do not break.
   */
  becameRun: boolean;
  mergedCriteria: number;
  mergedOutputs: number;
  /** The `playbook_runs` row this attach minted, or the one detach closed. */
  runId: string | null;
  /** One sentence for the caller — present when there is something to say. */
  note?: string;
  /**
   * The work-guideline safety net, for a slot this attach handed to the HUMAN.
   *
   * A playbook may declare a deliverable `owner: "human"` with a
   * `blockedReason`, so merging its slots in CAN block work on a person — and
   * the rule this codebase pays for is that a door which does that must say
   * whether standing guidance already covers it. Absent when nothing was newly
   * blocked, or when the lookup itself could not run (see
   * `guidanceForBlockedSlots`: unavailable ≠ nothing applies).
   */
  blockGuidelines?: BlockGuidance;
}

export type FollowPlaybookResult =
  | { status: "ok"; session: FocusSession; follow: FollowOutcome }
  | { status: "not_found" }
  | { status: "refused"; reason: string }
  | {
      status: "proposed";
      proposalId: string;
      proposalType?: string;
      summary?: string;
      reviewPath?: string;
      reviewUrl?: string;
      reason: string;
    };

export interface FollowPlaybookParams {
  sessionId: string;
  /** Owner floor — the same scoping every session door applies. */
  userId: string;
  agentUserId?: string;
  /** The playbook to follow; `null` RELEASES the current one. */
  followPlaybookId: string | null;
  /**
   * Which stage this work is ALREADY in. Absent (or `null`) ⇒ `currentStage`
   * stays as it is. A key the playbook does not declare is REFUSED with the
   * valid keys listed — never silently ignored, never mapped to stage 1.
   */
  followStageKey?: string | null;
  /**
   * SERVER ONLY (a bind on facts at the start): `followStageKey` is the step
   * the record has reached, and nothing of the steps behind is owed
   * (`fitting-start.ts`). No request input reaches it.
   */
  fitting?: FittingStart | null;
  /**
   * Answers to the playbook's declared params. Until this existed the door
   * could not accept them AT ALL — a live session could be made a run of a
   * parameterised playbook while remembering nothing about what it was for.
   *
   * They are validated with the SAME pure function the run funnel uses
   * (`validatePlaybookParams`), stored on `metadata.params` under the same key
   * (`RUN_PARAMS_METADATA_KEY`) and MERGED over whatever the session already
   * carried, so following twice (or following after a `start` that supplied
   * some) accumulates rather than replaces.
   *
   * An unanswered REQUIRED param of a PERSON's follow becomes an owed slot, for
   * the same reason it does on the start door: this session's instruction is
   * its own `goal`, not the playbook's rendered template, so nothing is
   * mutilated by the gap. An AGENT's follow is REFUSED instead (E3, held on
   * this door by decision a93a7086 Q4): the agent was given the job of
   * supplying it. A value the session already carries counts as answered. A
   * MISTYPED value IS refused — that is a malformed call.
   *
   * A value given here retires the owed slot still asking for it
   * (`retireSuppliedParamSlots`, finding 08c8dd19).
   */
  params?: Record<string, unknown>;
  /**
   * The agent that ASKED for this follow when it is not the caller: the
   * approval executor replays an agent's proposed follow as the session's
   * owner (no `agentUserId`, so no second membrane), and E3 still holds for
   * it (decision a93a7086 Q4).
   */
  requestedByAgentUserId?: string | null;
}

function stageKeysOf(playbook: { stages: unknown }): string[] {
  const stages = Array.isArray(playbook.stages)
    ? (playbook.stages as PlaybookStage[])
    : [];
  return stages.map((s) => s?.key).filter((k): k is string => !!k);
}

/**
 * Is a stage gate waiting on a person for this session?
 *
 * TWO shapes, both checked, because the two gate kinds record themselves
 * differently and a caller told "no gate" by a check that only knows one of
 * them is the calm-confident-wrong answer this codebase keeps paying for:
 *   - a HUMAN gate is a PENDING proposal targeting the session
 *     (`openStageGate` → `STAGE_GATE_TARGET_TYPE` + `action: "stage_gate"`);
 *   - a CHECK gate is `metadata.checkGate` on the row (`applyCheckGate`),
 *     cleared by `resumeCheckGateIfMet` — and holding only while it is the
 *     gate's OWN hold ({@link checkGateRecordHolds}).
 */
export async function pendingStageGate(session: {
  id: string;
  metadata: unknown;
  currentStage: string | null;
}): Promise<"human" | "check" | null> {
  const bag = (session.metadata ?? {}) as Record<string, unknown>;
  const record = bag[CHECK_GATE_METADATA_KEY];
  if (record != null && (await checkGateRecordHolds(session, record))) {
    return "check";
  }
  const [open] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.targetType, STAGE_GATE_TARGET_TYPE),
        eq(proposals.targetId, session.id),
        eq(proposals.status, ProposalStatus.PENDING),
        // `changeType`, not `proposalType`: a stage may OVERRIDE its gate's
        // proposal type (`stageGateProposalType(gate)` returns
        // `gate.proposalType` when the author set one), so matching the
        // DEFAULT type would be blind to exactly the custom-gated playbook a
        // person is most likely to have configured. `changeType: "stage_gate"`
        // is written unconditionally by `openStageGate`.
        drizzleSql`${proposals.data} ->> 'changeType' = 'stage_gate'`
      )
    )
    .limit(1);
  return open ? "human" : null;
}

/**
 * Does a `metadata.checkGate` record still HOLD the session? The record
 * outlives its hold: an `onFail` return leaves it (it says why the run went
 * back) and nothing clears it but `resumeCheckGateIfMet`. Read as a hold
 * forever, it froze a session its check had sent back (finding 881e0b61,
 * session 6f5410fa): paused later for a reason of its own, no agent could
 * resume or advance it. A record is STALE, and holds nothing, when
 *   - the run no longer stands on the gated stage (sent back, or moved on), or
 *   - the session's current hold is another one (paused for its own reason).
 * Otherwise it holds, fail-closed: no hold recorded (a pause from before
 * holds) is still the gate's.
 */
async function checkGateRecordHolds(
  session: { id: string; currentStage: string | null },
  record: unknown
): Promise<boolean> {
  const stageKey = (record as { stageKey?: unknown } | null)?.stageKey;
  if (typeof stageKey !== "string") return true;
  if (session.currentStage !== stageKey) return false;
  const [current] = await listHolds(db, {
    subjects: [{ subjectType: "focus_session", subjectId: session.id }],
  });
  return !current || current.hold.ref === `check:${stageKey}`;
}

/** Thrown inside the follow's transaction to roll it back as a refusal. */
class CriteriaOverflowError extends Error {}

/** The run params a session row already carries (`metadata.params`). Pure. */
function storedRunParams(metadata: unknown): Record<string, unknown> {
  const stored = (metadata as Record<string, unknown> | null | undefined)?.[
    RUN_PARAMS_METADATA_KEY
  ];
  return stored && typeof stored === "object" && !Array.isArray(stored)
    ? (stored as Record<string, unknown>)
    : {};
}

/** The required params neither this call nor the row answers. Pure. */
function missingAfterStored(
  missing: readonly PlaybookParam[],
  metadata: unknown
): PlaybookParam[] {
  const stored = storedRunParams(metadata);
  return missing.filter((p) => isAbsentParamValue(stored[p.name]));
}

/**
 * ATTACH or RELEASE. The ONE implementation behind all three doors (tRPC
 * `focusSessions.update`, Hub REST PATCH, MCP `synap_update_session`) and the
 * `focus_session/update` proposal executor — never a fourth copy.
 *
 * Runs AFTER the door's own field write, and takes its own row lock: the merge
 * must read the criteria and deliverables the SAME call may just have changed,
 * so the caller's explicit list lands first and the playbook's merges on top
 * (`mergeCriteria(own, template)` — the caller's wording wins).
 */
export async function followPlaybook(
  params: FollowPlaybookParams
): Promise<FollowPlaybookResult> {
  const { sessionId, userId, agentUserId, followPlaybookId } = params;

  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, sessionId),
      eq(focusSessions.userId, userId)
    ),
  });
  if (!session) return { status: "not_found" };

  if (followPlaybookId === null) {
    return releasePlaybook(session);
  }

  if (params.followStageKey != null && params.followStageKey.trim() === "") {
    return {
      status: "refused",
      reason:
        "followStageKey must name a stage — pass the stage `key`, or omit it to leave the session in no stage.",
    };
  }

  // VISIBILITY FLOOR. Load by id AND the user's workspace lens in one query, so
  // an invisible playbook is indistinguishable from a missing one.
  const [playbook] = await db
    .select()
    .from(playbooks)
    .where(
      and(
        eq(playbooks.id, followPlaybookId),
        scopedDb(AccessContext.from({ userId })).predicate(playbooks)
      )
    )
    .limit(1);
  if (!playbook) {
    return {
      status: "refused",
      reason: `No playbook ${followPlaybookId} you can access.`,
    };
  }
  // The run door's rule: a session in a space follows only a playbook usable
  // there. A session in no space is not checked (it runs nowhere yet).
  if (
    session.workspaceId &&
    !(await isUsableInSpace(db, "playbook", playbook, session.workspaceId))
  ) {
    return {
      status: "refused",
      reason: notUsableInSpaceReason("Playbook", playbook, session.workspaceId),
    };
  }

  if (session.playbookId && session.playbookId !== playbook.id) {
    return {
      status: "refused",
      reason: `This session already follows playbook ${session.playbookId}. Release it first (followPlaybookId: null), then follow the new one — a session is a run of ONE playbook.`,
    };
  }

  // STAGE: named or NULL. Never guessed, never stage 1.
  const validKeys = stageKeysOf(playbook);
  const stageKey = params.followStageKey ?? null;
  if (stageKey !== null && !validKeys.includes(stageKey)) {
    return {
      status: "refused",
      reason:
        validKeys.length > 0
          ? `"${stageKey}" is not a stage of "${playbook.name}". Valid stage keys: ${validKeys
              .map((k) => `"${k}"`)
              .join(
                ", "
              )}. Omit followStageKey to leave the session in no stage.`
          : `"${playbook.name}" declares no stages, so no stage key is valid. Omit followStageKey.`,
    };
  }

  // CRITERIA ROOM — the playbook's criteria merge onto the session's own
  // below: a list past what a session stores is refused before anything is
  // written, never stored long and cut by a reader.
  const criteriaTooMany = criteriaOverflow(
    readCriteria(session.criteria),
    collectPlaybookCriteria(playbook)
  );
  if (criteriaTooMany) return { status: "refused", reason: criteriaTooMany };

  // PARAMS — validated before anything is written, with the one pure
  // validator. A mistyped value is a malformed call and refuses here; an
  // unanswered required one is refused for an agent and owed by a person
  // (see `FollowPlaybookParams.params`).
  // The session's own stored answers win over what its subject answers.
  const declaredParams = readPlaybookParams(playbook.params);
  const fill = await fillRunParams({
    declared: declaredParams,
    supplied: { ...storedRunParams(session.metadata), ...params.params },
    subjectId: session.subjectEntityId,
    userId,
    workspaceId: session.workspaceId ?? null,
    database: db,
  });
  const inferredValues = Object.fromEntries(
    fill.filledNames.map((name) => [name, fill.values[name]])
  );
  const paramResolution = validatePlaybookParams(declaredParams, {
    ...inferredValues,
    ...params.params,
  });
  if (paramResolution.typeErrors.length > 0) {
    const [first] = paramResolution.typeErrors;
    return {
      status: "refused",
      reason: first!.options
        ? `"${first!.name}" must be one of ${first!.options.map((o) => `"${o}"`).join(", ")} — got "${first!.received}". Nothing was changed.`
        : `"${first!.name}" must be a ${first!.type} — got "${first!.received}". Nothing was changed.`,
    };
  }

  // E3 (decision a93a7086 Q4): see `FollowPlaybookParams.params`.
  const stillMissing = missingAfterStored(
    paramResolution.missingRequired,
    session.metadata
  );
  if (
    (agentUserId || params.requestedByAgentUserId) &&
    stillMissing.length > 0
  ) {
    return {
      status: "refused",
      reason: missingParamsRefusal(stillMissing, playbook.name, "follow"),
    };
  }
  // A goal or title still reading `{input}` of this playbook: refused to an
  // agent, naming the input, like the missing value above.
  if (agentUserId || params.requestedByAgentUserId) {
    const unfilled = unfilledPlaceholders(
      [session.goal, session.title],
      declaredParams
    );
    if (unfilled.length > 0) {
      return {
        status: "refused",
        reason: unfilledPlaceholderRefusal(unfilled, playbook.name, "follow"),
      };
    }
  }

  // GRANT WIDENING — governed, never silent. The playbook's capabilities are
  // read at run time from its `grants` links, so binding this session to it
  // widens what the session may call the moment the row is written.
  const grantEdges = await getLinksFor(userId, "playbook", playbook.id);
  const granted = await resolveGrantedCapabilities(grantEdges, {
    linkType: "grants",
    fromType: "playbook",
  });
  if (granted.length > 0) {
    const { checkPermissionOrPropose } =
      await import("../../utils/permission-check.js");
    const perm = await checkPermissionOrPropose({
      userId,
      agentUserId,
      workspaceId: session.workspaceId ?? undefined,
      subjectType: "focus_session",
      action: "grant_capability",
      source: "intelligence",
      data: {
        sessionId,
        followPlaybookId: playbook.id,
        playbookName: playbook.name,
        capabilities: granted.map((g) => ({ kind: g.kind, id: g.id })),
      },
    });
    if ("denied" in perm && perm.denied) {
      return { status: "refused", reason: perm.reason };
    }
    if ("proposalId" in perm) {
      return {
        status: "proposed",
        proposalId: perm.proposalId,
        proposalType: perm.proposalType,
        summary: perm.summary,
        reviewPath: perm.reviewPath,
        reviewUrl: perm.reviewUrl,
        reason: `Following "${playbook.name}" would widen this session's capabilities by ${granted.length} (${granted
          .map((g) => `${g.kind}:${g.id}`)
          .join(
            ", "
          )}). Nothing was changed — the widening is waiting for review.`,
      };
    }
  }

  const followedAt = new Date().toISOString();
  // Diffed against the LOCKED base inside the transaction, so only slots THIS
  // attach blocked count — a slot already owed stays the block that filed it.
  let blockedByThisAttach: ReturnType<typeof newlyBlockedSlots> = [];
  const followTx = db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        criteria: focusSessions.criteria,
        expectedOutputs: focusSessions.expectedOutputs,
        metadata: focusSessions.metadata,
        currentStage: focusSessions.currentStage,
        status: focusSessions.status,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");

    const currentCriteria = readCriteria(locked?.criteria);
    // Again under the row lock: a criteria write that landed since the
    // check above must not push the merged list past the cap.
    const overflowLocked = criteriaOverflow(
      currentCriteria,
      collectPlaybookCriteria(playbook)
    );
    if (overflowLocked) throw new CriteriaOverflowError(overflowLocked);
    const methodCriteria = collectPlaybookCriteria(playbook);
    const nextCriteria: SessionCriterion[] = mergeCriteria(
      currentCriteria,
      params.fitting?.criteria(methodCriteria) ?? methodCriteria
    );

    const currentOutputs: ExpectedOutput[] = Array.isArray(
      locked?.expectedOutputs
    )
      ? (locked.expectedOutputs as ExpectedOutput[])
      : [];
    // Read again from the LOCKED row: an answer that landed since the check
    // above is an answer, never a second card.
    // What an open question already asks is not asked twice, and an ended
    // session asks nothing.
    const alreadyAsked = new Set(currentOutputs.flatMap(askedParamNames));
    const paramSlots: ExpectedOutput[] = isTerminalSessionStatus(locked?.status)
      ? []
      : paramOwedSlots(
          missingAfterStored(
            paramResolution.missingRequired,
            locked?.metadata
          ).filter((p) => !alreadyAsked.has(p.name)),
          playbook.name,
          followedAt,
          PARAM_SLOT_CIRCUMSTANCE.followed,
          fill.inferred
        );
    const owed = (list: ExpectedOutput[]) =>
      params.fitting?.outputs(list) ?? list;
    const playbookAdded = owed(
      sanitizeDeclaredOutputs(
        playbookSlotsMissingFrom(playbook, currentOutputs)
      )
    );
    // STAGE SLOTS (db6a5e17): the work is IN a stage (named now, or one of
    // this playbook's it already held), so it owes what every stage up to it
    // declares, as a session that advanced there would (`stage-slots.ts`).
    // `playbook.stages` IS the run's frozen definition: this call pins the
    // same row as the new run's snapshot below, the newest live run that
    // `loadSessionProcess` reads from now on.
    const inStage =
      stageKey ??
      (locked?.currentStage && validKeys.includes(locked.currentStage)
        ? locked.currentStage
        : null);
    const stageAdded = owed(
      stageSlotsThrough(playbook.stages, inStage, [
        ...currentOutputs,
        ...playbookAdded,
      ])
    );
    // Deduped by label like the playbook's own slots, so following twice does
    // not file the same question again.
    const newParamSlots = paramSlots.filter(
      (slot) =>
        !currentOutputs.some(
          (o) =>
            normalizeExpectedLabel(o?.label) ===
            normalizeExpectedLabel(slot.label)
        )
    );
    const added = [...playbookAdded, ...stageAdded, ...newParamSlots];
    // Through the ONE merge, with the stored array echoed verbatim: every
    // receipt on a live slot (a delegation, an `owedSince` clock, an
    // approval's lineage) is carried forward, and the playbook's slots land
    // as the new, pending declarations they are.
    //
    // The PARAM slots are this door's own filing, so they are appended AFTER
    // the merge, keyed by `carrySlotKeys`: the merge strips the server-stamped
    // `paramName` from a slot it reads as new, and a param card without it
    // could neither write its answer into the params nor be retired when the
    // value arrives (finding 08c8dd19). The other filing doors
    // (`createFocusSession`, the run funnel) stamp it at birth the same way.
    const merged = carrySlotKeys(currentOutputs, [
      ...mergeExpectedOutputs(currentOutputs, [
        ...currentOutputs,
        ...playbookAdded,
        ...stageAdded,
      ]),
      ...newParamSlots,
    ]);
    // A value this follow gives (or the row already holds) retires the owed
    // slot still asking for it: a re-follow with the answer leaves no card
    // open (decision a93a7086 Q4, finding 08c8dd19).
    const nextOutputs = stampPlaybookAsks(
      fileAskList(
        currentOutputs,
        retireSuppliedParamSlots(
          merged,
          suppliedParamNames({
            ...storedRunParams(locked?.metadata),
            ...paramResolution.declaredValues,
          }),
          new Date(followedAt)
        ) ?? merged,
        { door: "follow_playbook" }
      ),
      [...playbookAdded, ...stageAdded]
    );
    blockedByThisAttach = newlyBlockedSlots(currentOutputs, nextOutputs);
    // A slot whose derived status moved (a param slot retired above) owes its
    // transition in this same transaction; slots that only appear owe none.
    await oweSlotTransitions(tx, {
      sessionId,
      before: currentOutputs,
      after: nextOutputs,
      actor: workUnitActorOf(userId, agentUserId ?? null),
      reason: "Its value was given.",
    });

    const [row] = await tx
      .update(focusSessions)
      .set({
        playbookId: playbook.id,
        // A criterion sharing a slot's key names it (`outputKey`, W4).
        criteria: [...nameSharedKeyOutputs(nextCriteria, nextOutputs)],
        expectedOutputs: nextOutputs,
        // Only when NAMED. Absent leaves the column exactly as it was.
        ...(stageKey !== null ? { currentStage: stageKey } : {}),
        // MERGED in SQL, never assigned over the bag: this row's metadata
        // carries the title provenance, the run prompt and the probe marker.
        metadata: drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(
          {
            [FOLLOWED_AT_METADATA_KEY]: followedAt,
            [FOLLOWED_VIA_METADATA_KEY]: FOLLOWED_VIA_ATTACH,
            ...(params.fitting
              ? { [START_STANDING_META_KEY]: params.fitting.say }
              : {}),
            // MERGED over what the row already carried, never replacing it:
            // a session that was started with some answers and later follows
            // the playbook keeps them. Read out of the LOCKED row inside the
            // transaction for the same reason the criteria merge is.
            [RUN_PARAMS_METADATA_KEY]: {
              ...((locked?.metadata as Record<string, unknown> | null)?.[
                RUN_PARAMS_METADATA_KEY
              ] as Record<string, unknown> | undefined),
              ...paramResolution.declaredValues,
            },
          }
        )}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(focusSessions.id, sessionId))
      .returning();

    // The ledger row, WITH the definition pinned: a run executes what it
    // started with. The live session's worker holds it, working already.
    const run = await insertPlaybookRun(tx, {
      workspaceId: session.workspaceId,
      playbookId: playbook.id,
      sessionId,
      executor: playbook.executor,
      holder: starterHolder(userId, agentUserId),
      // A planned step's run waits with it and starts when it wakes (P4).
      sessionStatus: locked?.status,
      writerUserId: userId,
      agentUserId,
      // THE helper, not a hand-written field list (`run-playbook.ts`).
      definitionSnapshot: buildDefinitionSnapshot(playbook),
    });

    // An AGENT's follow that landed person-owned slots (a playbook step
    // declared `owner: "human"`, an unanswered required param) tells the
    // person. The person following a playbook themselves is not news.
    const needsYou = await oweSessionNeedsYou(tx, {
      sessionId,
      byAgent: !!agentUserId,
      agentUserId,
      reason: { kind: "slots", before: currentOutputs, after: nextOutputs },
    });
    const asked = await oweSlotsAsked(tx, {
      userId,
      sessionId,
      before: currentOutputs,
      after: nextOutputs,
      askerOf: askerOnSlot,
    });

    return {
      asked,
      needsYou,
      updated: row,
      addedCriteria: nextCriteria.length - currentCriteria.length,
      addedOutputs: added.length,
      runId: run?.id ?? null,
    };
  });
  let txResult: Awaited<typeof followTx>;
  try {
    txResult = await followTx;
  } catch (err) {
    if (err instanceof CriteriaOverflowError) {
      return { status: "refused", reason: err.message };
    }
    throw err;
  }
  const { updated, addedCriteria, addedOutputs, runId } = txResult;

  // The safety net every slot-ownership door carries: a playbook slot declared
  // `owner: "human"` lands a blocker on a person, and the guideline that covers
  // it must ride back on the response rather than sitting unread in config.
  const blockGuidelines = await guidanceForBlockedSlots({
    userId,
    workspaceId: session.workspaceId ?? null,
    slots: blockedByThisAttach,
  });

  await dispatchOwed(txResult.asked);
  await dispatchNeedsYou(txResult.needsYou);

  // GRADES DECLARED UP FRONT (W5): the playbook's criteria merged above may
  // declare grades the person gives on an output; their slots are filed now,
  // owed once that output is delivered. After the commit, through the slot
  // door's own lock; idempotent; never throws.
  if (addedCriteria > 0) {
    const { fileDeclaredGradeSlots } = await import("./evaluations/record.js");
    const grades = await fileDeclaredGradeSlots(sessionId, {
      asked: { userId, agentUserId: null },
    });
    await dispatchOwed(grades.askedOwed);
  }

  // The stage the work is ALREADY in starts its run row's first step: the
  // stage runner records who works it (`enterStage`, spec 7111934d §3.1).
  // A follow that names no stage sits in none, so nothing is entered.
  if (stageKey !== null) {
    const { enterStage } = await import("../playbooks/stage-runner.js");
    await enterStage({
      sessionId,
      stageKey,
      cause: { kind: "birth" },
    });
  }

  // Provenance edge — the same `instantiated_from` an instantiate writes, so
  // "every run of this playbook" is one graph query however the run began.
  // Idempotent on the unique edge.
  await createLinks([
    {
      workspaceId: session.workspaceId,
      fromType: "session",
      fromId: sessionId,
      toType: "playbook",
      toId: playbook.id,
      linkType: "instantiated_from",
      metadata: { followedAt, followedVia: FOLLOWED_VIA_ATTACH },
    },
  ]);

  return {
    status: "ok",
    session: updated as FocusSession,
    follow: {
      action: "attached",
      playbookId: playbook.id,
      playbookName: playbook.name,
      stageKey,
      becameRun: false,
      mergedCriteria: addedCriteria,
      mergedOutputs: addedOutputs,
      runId,
      ...(blockGuidelines ? { blockGuidelines } : {}),
      note:
        `This session now follows "${playbook.name}" — it appears in that playbook's runs and stays in the work list.` +
        (stageKey === null && validKeys.length > 0
          ? ` It is in no stage yet; name one with followStageKey (${validKeys.map((k) => `"${k}"`).join(", ")}).`
          : ""),
    },
  };
}

/** `followPlaybookId: null` — release the playbook, keep the structure. */
async function releasePlaybook(
  session: FocusSession
): Promise<FollowPlaybookResult> {
  if (!session.playbookId) {
    return {
      status: "refused",
      reason:
        "This session does not follow a playbook, so there is nothing to release.",
    };
  }

  // REFUSED under an open gate. The gate pauses the session and asks a person
  // about a stage of THIS playbook; releasing it mid-question would leave a
  // pending approval whose subject the session no longer has.
  const gate = await pendingStageGate(session);
  if (gate) {
    return {
      status: "refused",
      reason:
        gate === "human"
          ? "A stage gate on this session is waiting for approval — answer it first, then release the playbook. Nothing was changed."
          : "A stage check on this session has not passed yet — resolve it first, then release the playbook. Nothing was changed.",
    };
  }

  const [playbook] = await db
    .select({ name: playbooks.name })
    .from(playbooks)
    .where(eq(playbooks.id, session.playbookId))
    .limit(1);

  const [run] = await db
    .select({ id: playbookRuns.id })
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, session.id),
        // LIVE (running | waiting_on_you) — a parked run is still this session's run.
        liveRunStatusWhere(playbookRuns.status)
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);

  const [updated] = await db
    .update(focusSessions)
    .set({
      playbookId: null,
      metadata: drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(
        { [UNFOLLOWED_AT_METADATA_KEY]: new Date().toISOString() }
      )}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(focusSessions.id, session.id))
    .returning();

  if (run) {
    // `cancelled`, not `failed` or `completed`: the run did not fail and it did
    // not finish. A `failed` row would grade the playbook for a person's change
    // of mind, and the scorecard feeds governance widening.
    // COMPARE-AND-SET: only a run still LIVE is released; one that ended
    // between the read above and here (a turn completed it, the reaper failed
    // it) keeps its verdict.
    const { rows: released } = await setRunStatus(db, {
      runId: run.id,
      from: LIVE_RUN_STATUSES,
      to: "cancelled",
      // The session's owner let the playbook go.
      actor: { kind: "human" },
      reason: "The session stopped following its playbook.",
      set: { completedAt: new Date() },
    });
    // `cancelled` is not a failure, so the parent keeps its verdict — routed
    // through the one helper anyway, so every terminal writer is uniform.
    if (released.length > 0) {
      await settleParentAutomationRunFromChild({ playbookRunId: run.id });
    } else {
      logger.info(
        { sessionId: session.id, runId: run.id },
        "unfollow: the run had already ended; its verdict stands"
      );
    }
  }

  const keptCriteria = readCriteria(updated?.criteria).length;
  const keptOutputs = Array.isArray(updated?.expectedOutputs)
    ? (updated.expectedOutputs as ExpectedOutput[]).length
    : 0;

  return {
    status: "ok",
    session: updated as FocusSession,
    follow: {
      action: "detached",
      playbookId: null,
      playbookName: playbook?.name ?? null,
      stageKey: updated?.currentStage ?? null,
      becameRun: false,
      mergedCriteria: keptCriteria,
      mergedOutputs: keptOutputs,
      runId: run?.id ?? null,
      note: `This session no longer follows${
        playbook?.name ? ` "${playbook.name}"` : " its playbook"
      }. Its ${keptCriteria} acceptance criteria and ${keptOutputs} deliverables STAY — they are the session's own now; delete any you do not want.`,
    },
  };
}

/** The refusal as a `BAD_REQUEST`, for the doors that speak in throws. */
export function followRefusalError(reason: string): TRPCError {
  return new TRPCError({ code: "BAD_REQUEST", message: reason });
}
