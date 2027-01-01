/**
 * `output` step executor — the declarative write switch (entity_create,
 * entity_update, webhook, notification, channel_message, session_update,
 * set_state, facet_attach/update/detach, relation_create). The largest single
 * step family; kept as ONE module because every branch shares the SAME
 * idempotency-id/config/attribution preamble and the governance-gate pattern.
 */
import {
  entityInRunSpace,
  inRunSpace,
  noSpaceLinkRefusal,
  noSpaceRecordReach,
  runWriteSpace,
} from "../../utils/run-space.js";
import { runReadWhere } from "../entity-query-scope.js";
import type { AutomationReadScope } from "@synap-core/types/automations";
import { createHash, randomUUID } from "crypto";
import { automationProposedSentence } from "@synap-core/types/proposals";
import {
  db,
  eq,
  and,
  or,
  isNull,
  desc,
  inArray,
  automations,
  automationRuns,
  entities,
  channels,
  focusSessions,
  playbookEnrollments,
  relations,
  drizzleSql,
  EntityRepository,
  type EntityWriteDecision,
  EntityBodyService,
  isUnfiledAskDefinitionError,
  UnfiledAskDefinitionError,
  unfiledAskDefinitionMessage,
  materializeEntity,
  eventRepository,
  insertChannelMessage,
  ChannelRepository,
  canonicalLifecycleOptionKey,
  teamRoleAllows,
  verifyPermission,
  CANONICAL_UUID_RE,
} from "@synap/database";
import { readableObjectIds } from "@synap/database/channel-visibility";
import type { SQL } from "@synap/database";
import {
  ChannelType,
  MessageRole,
  MessageAuthorType,
} from "@synap/database/schema";
import { channelVisibilityWhere } from "@synap/database/channel-visibility";
import type { ExpectedOutput } from "@synap/playbooks";
import { oweEvent } from "@synap/events";
import { causeOfAutomationChain } from "@synap-core/types/lifecycle";
import { resolveAuthoredVaultRefs } from "../../utils/authored-vault-refs.js";
import {
  AUTOMATION_WRITE_NEEDS_SPACE,
  checkAutomationWriteOrPropose,
  guardAgentOutwardEffect,
  guardAsksFirstOutboundSend,
  guardProducerEffect,
  PolicyBlockedError,
} from "../../utils/automation-governance.js";
import { writeKeepingDeclines } from "../../utils/own-write-on-declined.js";
import { advanceSessionStageViaSlot } from "../../utils/stage-advance.js";
import { refuseUndeclaredStage } from "../../utils/stage-declared.js";
import { sessionOutcomeDoor } from "../../utils/session-outcome-door.js";
import { executeMoveNamedStep } from "./move-named.js";
import {
  lifecycleSlugOf,
  moveStatusFromAutomation,
  resolveAutomationRoleTarget,
} from "../../utils/lifecycle-move.js";
import {
  observationDoor,
  triggerIsUnverifiedSource,
} from "../../utils/observation-door.js";
import { deterministicUuidV5 } from "../../utils/deterministic-uuid.js";
import {
  fieldIs,
  storedFiltersWhere,
} from "../../utils/stored-filter-words.js";
import { asDb, commitOwedWrite } from "../../utils/owed-write.js";
import {
  assertAgentWakeBudget,
  resolveWakeAgentType,
  wakeAgentAtMessage,
} from "../../utils/agent-wake.js";
import { validateExternalUrl, safePublicFetch } from "@synap/shared-utils";
import { deepResolveTemplates } from "../template-resolve.js";
import { resolveSingleReferenceParam } from "./reference-param.js";
import { dispatchOutputVerb } from "../capability-dispatch.js";
import { createNotificationViaService } from "../../utils/notification-creator.js";
import { logger } from "../automation-executor-logger.js";
import type {
  StepContext,
  RunChainContext,
} from "../automation-executor-types.js";

// CONFUSED-DEPUTY BACKSTOP: output sub-types whose confused-deputy posture has
// been consciously reviewed — either they consult the producer ladder
// (entity_create/entity_update/session_update via checkAutomationWriteOrPropose;
// facet_attach/update/detach + relation_create via dispatchOutputVerb's
// producerAgentUserId; webhook + channel_message via guardProducerEffect above),
// or they are pod-internal with no trust boundary an agent producer could exploit
// (notification = the owner's OWN attention row; set_state = run-local JSONB
// cursor). Any effect type NOT in this set fails CLOSED when an agent is in the
// causal chain — so a NEW effect node added later can never silently bypass the
// guard the way `webhook`/`channel_message` originally did (found post-hoc). To
// add a new effect type, classify it here (guard it, or justify it as internal).
// record_observation: guarded by guardProducerEffect in its branch.
const PRODUCER_REVIEWED_OUTPUT_TYPES = new Set<string>([
  "entity_create",
  "entity_update",
  "session_update",
  // Session outcome verbs (plan v5 T2): governed by checkAutomationWriteOrPropose
  // with the producer ladder, like session_update.
  "complete_outcome",
  "post_evidence",
  "reevaluate_criterion",
  // move_named: each move goes through moveStatusFromAutomation and each
  // append through writeEntityFieldsGoverned, both with the producer ladder.
  "move_named",
  "webhook",
  "channel_message",
  "notification",
  "set_state",
  "facet_attach",
  "facet_update",
  "facet_detach",
  "relation_create",
  "record_observation",
]);

/**
 * The fail-closed backstop over {@link PRODUCER_REVIEWED_OUTPUT_TYPES}: throws
 * when a distinct agent producer is in the chain and the output type was never
 * classified. Shared with the automation DRY RUN.
 */
export function assertProducerReviewedOutputType(
  outputType: string,
  producerAgentUserId: string | null | undefined,
  ownerId: string
): void {
  if (
    typeof producerAgentUserId === "string" &&
    producerAgentUserId.length > 0 &&
    producerAgentUserId !== ownerId &&
    !PRODUCER_REVIEWED_OUTPUT_TYPES.has(outputType)
  ) {
    throw new Error(
      `output type "${outputType}" has no confused-deputy classification and cannot auto-execute with an agent in the trigger chain (fail-closed backstop). Classify it in PRODUCER_REVIEWED_OUTPUT_TYPES.`
    );
  }
}

/** Is `id` a live record that `ownerId` may open? A failed read throws. */
async function opensAsRecord(
  id: string | undefined,
  ownerId: string
): Promise<boolean> {
  if (!id || !CANONICAL_UUID_RE.test(id)) return false;
  const [live] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, id), isNull(entities.deletedAt)))
    .limit(1);
  if (!live) return false;
  return (await readableObjectIds(db, "entity", ownerId, [id])).has(id);
}

/**
 * What an `entity_update` step did with the lifecycle status it carried, for
 * its output: moved, proposed (with the proposal), or unchanged. Empty when
 * the step carried no status.
 */
function statusMoveReport(
  move: { status: string; proposalId?: string } | null
): Record<string, unknown> {
  if (!move) return {};
  return move.status === "proposed"
    ? { statusMove: "proposed", statusProposalId: move.proposalId }
    : { statusMove: move.status };
}

/**
 * THE governed field write of an automation step: the governance gate
 * (`checkAutomationWriteOrPropose`, with the producer ladder), then the
 * repository write (validation, property index, workspace lens) and the
 * automation-context event. Shared by `entity_update` and `move_named`
 * (`steps/move-named.ts`), so the two never fork a write path. A denial
 * throws `PolicyBlockedError`; a proposal writes nothing.
 */
export async function writeEntityFieldsGoverned(p: {
  entityId: string;
  properties: Record<string, unknown>;
  title?: string;
  description?: string;
  ownerId: string;
  actingUserId: string;
  workspaceId: string | null;
  automationContext: RunChainContext;
  attribution?: { nodeId?: string; stepRunId?: string };
  producerAgentUserId?: string | null;
  openRunSession?: () => Promise<string | undefined>;
  /** What the step is doing, for the proposal's sentence ("updating an entity"). */
  doing: string;
  /** The step named in a denial ("entity_update"). */
  deniedLabel: string;
  /** This step's place in its run (run, node, iteration): the same on a redelivery. */
  stepKey?: string;
}): Promise<
  { status: "proposed"; proposalId: string } | { status: "updated" }
> {
  const {
    entityId,
    properties,
    title,
    description,
    ownerId,
    actingUserId,
    workspaceId,
    automationContext,
    attribution,
    producerAgentUserId,
    openRunSession,
  } = p;
  // Look up the target entity's profile slug so profile-scoped governance
  // rules (e.g. "note=auto, lead=propose") can match on UPDATE the same way
  // they already do on CREATE. `entities.type` IS the profile slug — it's
  // populated from `profile.slug` at create time (entity-repository.ts) and
  // used as the profile-slug filter elsewhere (e.g. `eq(entities.type, profileSlug)`
  // in listEntities). Entity-not-found just leaves this undefined, which the
  // gate treats as "no profile match" — never a hard failure.
  const [targetEntity] = await db
    .select({ type: entities.type })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);

  const writeSpace = runWriteSpace(workspaceId, automationContext);
  // The record's own space: an update never moves it.
  let recordSpace = workspaceId;
  let decided: EntityWriteDecision | undefined;
  let privateRecord = false;
  if (workspaceId === null && writeSpace) {
    const reach = await noSpaceRecordReach({
      entityId,
      saveWorkspaceId: writeSpace,
      ownerId,
    });
    if (!reach.ok) {
      throw new PolicyBlockedError(
        "deny",
        `${p.deniedLabel} refused: ${reach.reason}`
      );
    }
    recordSpace = reach.workspaceId;
    decided = reach.decided;
    privateRecord = reach.privateRecord;
  }

  // Governed — same gate as entity_create above.
  const gate = await checkAutomationWriteOrPropose({
    ownerId,
    actorAgentUserId: automationContext.actorAgentUserId,
    asksFirstWrites: automationContext.asksFirstWrites,
    workspaceId: writeSpace,
    privateRecord,
    subjectType: "entity",
    action: "update",
    // Carry title/description in the gate payload too — otherwise an
    // automation write that gets PROPOSED loses them at approval time
    // (the executor reads them from `data`), which is the "gate stored
    // only {id}" defect this repo has already been bitten by.
    data: {
      entityId,
      properties,
      ...(title !== undefined ? { title } : {}),
      ...(description !== undefined ? { description } : {}),
    },
    policyReason: automationProposedSentence(p.doing),
    subjectProfileSlug: targetEntity?.type,
    automationRunId: automationContext.automationRunId,
    correlationId: automationContext.rootRunId,
    sessionId: automationContext.focusSessionId,
    openSession: openRunSession,
    stepRunId: attribution?.stepRunId,
    nodeId: attribution?.nodeId,
    producerAgentUserId,
  });
  if ("denied" in gate) {
    throw new PolicyBlockedError(
      "deny",
      `${p.deniedLabel} denied by governance: ${gate.reason}`
    );
  }
  if ("proposed" in gate) {
    return { status: "proposed", proposalId: gate.proposalId };
  }

  // Route through EntityRepository so validation, entity_property_index
  // reindex, and the workspace-scoped property lens (Phase 2) all run.
  // `skipEvent: true`: the fact owed below, with the automation's cause, is
  // the write's one event.
  await writeKeepingDeclines(entityId, { properties, title }, () =>
    commitOwedWrite(async (tx) => {
      await new EntityRepository(asDb(tx), eventRepository).update(
        entityId,
        {
          properties,
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          workspaceId: recordSpace,
          skipEvent: true,
        },
        actingUserId,
        undefined,
        decided
      );
      const owed = await oweEvent(tx, {
        subjectType: "entity",
        action: "update",
        subjectId: entityId,
        userId: ownerId,
        workspaceId: recordSpace,
        data: {
          // The kind: what a rule about one kind of thing filters on.
          ...(targetEntity?.type ? { profileSlug: targetEntity.type } : {}),
          updatedProperties: Object.keys(properties),
          ...(title !== undefined ? { titleChanged: true } : {}),
        },
        cause: causeOfAutomationChain(automationContext),
        source: "automation",
        // A redelivered run writes the same values again: one fact. Other
        // values are another change.
        dedupeKey: p.stepKey
          ? `entity.update:${p.stepKey}:${deterministicUuidV5(
              JSON.stringify([entityId, properties, title, description])
            )}`
          : null,
        delivery: "full",
      });
      return { result: undefined, owed: [owed] };
    })
  );
  return { status: "updated" };
}

/**
 * The `entity_create` empty-guard and idempotency read (`config.dedupeBy`):
 * the skip output when the step must not create, or null. Read-only; shared
 * with the automation DRY RUN so a preview skips exactly what a run skips.
 */
export async function entityCreateDedupeSkip(input: {
  dedupeBy: string | undefined;
  properties: Record<string, unknown>;
  profileSlug: string;
  workspaceId: string | null;
  ownerId: string;
  /** Where a run in no space saves: its earlier records are there. */
  saveWorkspaceId?: string | null;
  /** What the run reads (`runReadWhere`): a duplicate it may name. */
  readScope?: AutomationReadScope;
  /** The automation whose earlier runs' records count as made before. */
  automationId?: string;
}): Promise<Record<string, unknown> | null> {
  const { dedupeBy, properties, profileSlug, workspaceId, ownerId } = input;
  if (!dedupeBy) return null;
  const rawVal = properties[dedupeBy];
  const dedupeStr = rawVal == null ? "" : String(rawVal).trim();
  if (!dedupeStr) {
    return {
      status: "skipped",
      reason: `empty ${dedupeBy} — not creating`,
    };
  }
  // Looked in only while the owner may save there, so a space they left tells
  // them nothing. Decides skip or create; it is no read of that space.
  const saveSpace =
    workspaceId === null &&
    input.saveWorkspaceId &&
    (
      await verifyPermission({
        db,
        userId: ownerId,
        workspace: { id: input.saveWorkspaceId },
        requiredPermission: requiredPermissionFor("create"),
      })
    ).allowed &&
    (
      await teamRoleAllows({
        db,
        userId: ownerId,
        workspaceId: input.saveWorkspaceId,
        act: "record.change",
      })
    ).allowed
      ? input.saveWorkspaceId
      : null;
  const readable = await runReadWhere({
    workspaceId,
    ownerId,
    readScope: input.readScope,
  });
  // Is it made already? What the run reads is named. Besides it, what this
  // automation made before and what is kept in, or homed in, its space count
  // as made, as a yes or no: a record is created once, not again at each run.
  const same = and(
    eq(entities.type, profileSlug),
    isNull(entities.deletedAt),
    await storedFiltersWhere({
      stored: [fieldIs(dedupeBy, dedupeStr)],
      kind: profileSlug,
    })
  );
  const [named] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        saveSpace
          ? or(eq(entities.workspaceId, saveSpace), readable)
          : readable,
        same
      )
    )
    .limit(1);
  if (named) {
    return { status: "skipped", reason: "duplicate", entityId: named.id };
  }
  const madeHere = or(
    workspaceId ? eq(entities.workspaceId, workspaceId) : undefined,
    workspaceId ? eq(entities.homeWorkspaceId, workspaceId) : undefined,
    input.automationId
      ? inArray(
          entities.correlationId,
          db
            .select({ id: automationRuns.id })
            .from(automationRuns)
            .where(eq(automationRuns.automationId, input.automationId))
        )
      : undefined
  );
  if (madeHere) {
    const [made] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(madeHere, same))
      .limit(1);
    if (made) return { status: "skipped", reason: "duplicate" };
  }
  return null;
}

export async function executeOutputStep(
  data: {
    outputType: string;
    config: Record<string, unknown>;
    label?: string;
  },
  context: StepContext,
  workspaceId: string | null,
  automationContext: RunChainContext,
  ownerId: string,
  actingUserId: string,
  // Workflow attribution (D3a): the executing flow node + its step-run row, so a
  // governed write becomes a proposal that traces back to the exact step. In a
  // loop body the step run is the loop node's (no per-child row), while nodeId
  // is the child node — the closest honest attribution.
  attribution?: { nodeId?: string; stepRunId?: string },
  // The run's subject entity, when the run was launched about one — lets the
  // `channel_message` node target `channelType:'subjectEntity'` (this run's
  // subject's channel) without hardcoding a channelId.
  runSubjectEntityId?: string | null,
  // CONFUSED-DEPUTY GUARD: the causal-chain producer (see ExecutionPayload /
  // automation-trigger-matcher). When an AGENT is in the chain, the governed
  // write below is resolved against that agent — so an agent-produced trigger
  // firing a HUMAN-owned automation PROPOSES the THEN-action instead of
  // auto-executing it ungoverned. Absent → owner-only governance, unchanged.
  producerAgentUserId?: string | null,
  // The run's session opener, handed to the governance gate (decision
  // d475fb8c R9). Absent → the proposal carries
  // `automationContext.focusSessionId`.
  openRunSession?: () => Promise<string | undefined>
): Promise<Record<string, unknown>> {
  // Deep-resolve all template variables in config
  const config = deepResolveTemplates(data.config, context) as Record<
    string,
    unknown
  >;
  // The facet/relation verbs' run: an automation that asks first files their
  // write for its owner's yes (`dispatchOutputVerb`), like the entity writes.
  const outputVerbRun = {
    asksFirstWrites: automationContext.asksFirstWrites === true,
  };

  // Wave 4.R idempotency: the side-effecting output steps below (notification,
  // channel_message) derive their row id deterministically from (runId, nodeId,
  // loop iteration) so a crash-redelivered run re-inserts the SAME id and
  // conflicts on the primary key (onConflictDoNothing) instead of duplicating
  // the effect — exactly-once per (run, node, iteration). `context.loop.index`
  // is the loop iteration when this step runs inside a loop body, undefined
  // otherwise (it threads through the existing per-item loop context — no new
  // plumbing). `attribution.nodeId` is always supplied by both call sites; the
  // undefined-guard just falls back to a random id rather than crashing.
  const idemNodeId = attribution?.nodeId;
  const outputIdemId = (kind: string): string | undefined =>
    idemNodeId === undefined
      ? undefined
      : deterministicUuidV5(
          `${kind}:${automationContext.automationRunId}:${idemNodeId}:${context.loop?.index ?? "-"}`
        );

  // A run in no space with a save space: a role or link step may only touch
  // what the run may write. A run in a space is unchanged.
  const assertNoSpaceLink = async (stepConfig: Record<string, unknown>) => {
    const saveWorkspaceId = automationContext.saveWorkspaceId;
    if (workspaceId !== null || !saveWorkspaceId) return;
    const reason = await noSpaceLinkRefusal(stepConfig, {
      saveWorkspaceId,
      ownerId,
    });
    if (reason) {
      throw new PolicyBlockedError(
        "deny",
        `${data.outputType} refused: ${reason}`
      );
    }
  };

  // Backstop: an agent in the causal chain may only reach effect types whose
  // confused-deputy posture has been reviewed (see PRODUCER_REVIEWED_OUTPUT_TYPES).
  // Fires only when a distinct agent producer is present, so human/system/cron
  // triggers and owner-authored automations are byte-unchanged.
  assertProducerReviewedOutputType(
    data.outputType,
    producerAgentUserId,
    ownerId
  );

  switch (data.outputType) {
    case "entity_create": {
      const profileSlug = (config.profileSlug as string) ?? "note";
      const title = config.title as string;
      const properties = (config.properties ?? {}) as Record<string, unknown>;
      // Optional SYSTEM DATA — machine state stamped on the created row's
      // `entities.system_data` column, never rendered as a user-editable
      // property. This is what lets a generator mark the entity it just
      // produced (run id, source cursor, an idempotency stamp another worker
      // reads back) without polluting the entity's schema-validated
      // `properties`. Templates inside it resolve for free: the WHOLE `config`
      // object already went through `deepResolveTemplates` at the top of this
      // function, exactly like `properties`, so `{{steps.x.output}}` works at
      // any depth here with no extra plumbing.
      // Absent → `undefined` → `EntityRepository.create` applies its `{}`
      // default, i.e. byte-for-byte the previous behavior.
      // CREATE-ONLY: `entity_update` has no counterpart and must not grow one
      // (see MaterializeEntityInput.systemData for why).
      const rawSystemData = config.systemData;
      const systemData =
        rawSystemData &&
        typeof rawSystemData === "object" &&
        !Array.isArray(rawSystemData)
          ? (rawSystemData as Record<string, unknown>)
          : undefined;
      // Optional long-form BODY (markdown), e.g. `body: "{{steps.assemble.output}}"`.
      // When present it is materialized through the canonical body door
      // (EntityBodyService) into a `documents` row linked via
      // `entities.documentId` — or folded into `properties.content` when the
      // heuristic says it is too short to be worth a document. Absent (or
      // whitespace-only) → EVERY line below behaves exactly as before.
      const rawBody = config.body;
      const bodyText =
        typeof rawBody === "string" && rawBody.trim() ? rawBody : undefined;

      // Idempotency + empty-guard. When the node declares `dedupeBy` (a property
      // key, e.g. "url" for bookmarks) we (1) SKIP when that value is empty — so a
      // message with no real link never spawns a blank entity — and (2) SKIP when
      // an entity of this profile already carries that value — so the same link in
      // many messages (or a backfill replay, or the digest re-embedding the
      // conversation) never creates duplicates. We skip BEFORE the governance gate,
      // so a duplicate isn't even proposed. Pod-scoped profiles (bookmark is one)
      // can live with workspaceId NULL, so match either.
      const duplicate = await entityCreateDedupeSkip({
        dedupeBy: config.dedupeBy as string | undefined,
        properties,
        profileSlug,
        workspaceId,
        ownerId,
        saveWorkspaceId: automationContext.saveWorkspaceId,
        readScope: context.automation?.readScope,
        automationId: automationContext.automationId,
      });
      if (duplicate) return duplicate;

      const writeSpace = runWriteSpace(workspaceId, automationContext);

      // Governed by the same policy as chat-AI writes (see automation-governance.ts):
      // auto-approve, or a PENDING proposal attributed to the owning agent.
      const gate = await checkAutomationWriteOrPropose({
        ownerId,
        actorAgentUserId: automationContext.actorAgentUserId,
        asksFirstWrites: automationContext.asksFirstWrites,
        workspaceId: writeSpace,
        subjectType: "entity",
        action: "create",
        // The body travels WITH the proposal under `content` — the key the
        // approve path reads (`materializeEntity`'s `data.content`, and
        // approve-executors "entity/create"), so it is carried alongside
        // profileSlug/title/properties rather than being dropped at propose time.
        // Materializing at propose time instead would orphan a document + storage
        // object whenever the proposal is rejected.
        //
        // `proposeAutomationWrite` (jobs/src/utils/automation-governance.ts)
        // stores this payload in the request-shaped envelope `proposal.data.data`,
        // the one the entity/create executor reads (api
        // routers/proposals/executors/entity.ts, nested first with a flat
        // fallback), and that executor reads `content`.
        data: {
          profileSlug,
          title,
          properties,
          ...(bodyText ? { content: bodyText } : {}),
          // Carried on the proposal so a force-propose workspace keeps the
          // stamp. ⚠️ The entity/create executor (api
          // routers/proposals/executors/entity.ts) does not read `systemData`
          // yet, so an approved proposal still lands without it. Omitted
          // entirely when unset, so the payload is unchanged for every
          // existing flow.
          ...(systemData ? { systemData } : {}),
        },
        policyReason: automationProposedSentence("creating an entity"),
        subjectProfileSlug: profileSlug,
        automationRunId: automationContext.automationRunId,
        correlationId: automationContext.rootRunId,
        sessionId: automationContext.focusSessionId,
        openSession: openRunSession,
        stepRunId: attribution?.stepRunId,
        nodeId: attribution?.nodeId,
        producerAgentUserId,
      });
      if ("denied" in gate) {
        throw new PolicyBlockedError(
          "deny",
          `entity_create denied by governance: ${gate.reason}`
        );
      }
      if ("proposed" in gate) {
        // SAFETY: a proposal was created — do NOT direct-write. The change
        // awaits human review, attributed to the owning agent. The body is NOT
        // materialized here (there is no entity id yet, and a document written
        // now would be an orphan if the proposal is rejected): it is carried on
        // the proposal payload as `content` (above) and materialized by the
        // approve path. `bodyDeferred` makes that visible in the step output.
        return {
          status: "proposed",
          proposalId: gate.proposalId,
          ...(bodyText ? { bodyDeferred: true } : {}),
        };
      }

      // Attribution: the owner's row, with the authoring agent (if any) as
      // its actor — also when the owner's approval let the write through
      // (0466: the agent is still the actor). Reached only after the
      // governance gate GRANTED.
      // `correlationId` is carried on the SAME provenance object the document
      // path already uses, so the entity and its body land with identical run
      // attribution — "which run produced this?" is answerable for both.
      const authorAgentUserId =
        automationContext.authorAgentUserId ??
        automationContext.actorAgentUserId;
      const provenance = authorAgentUserId
        ? {
            createdByKind: "ai_agent" as const,
            agentUserId: authorAgentUserId,
            createdByUserId: ownerId,
            correlationId: automationContext.rootRunId,
          }
        : {
            createdByKind: "system" as const,
            createdByUserId: ownerId,
            correlationId: automationContext.rootRunId,
          };

      // BODY (optional) — materialized through the canonical door BEFORE the
      // entity row is inserted, with the row id pre-minted, exactly like the
      // proposal materializer (materializer.ts:327-353). Rationale: the service
      // only needs the id to namespace the storage object (it never reads the
      // entity row), so pre-minting lets the entity be created ONCE already
      // carrying `documentId` — no post-create UPDATE, no window in which the
      // entity exists bodyless, and no second write to fail halfway.
      // FAILURE ISOLATION: setBody's text path catches its own storage/repo
      // failures and folds back to `{ inlineContent }` (entity-body-service.ts),
      // so a materialization failure degrades to inline content on the entity
      // instead of failing the step or orphaning a document. We add no second
      // layer for those — doing so would only convert a degraded-but-complete
      // write into a step failure, and pg-boss would retry it into a duplicate
      // entity. ONE refusal is not folded back: an agent's body holding an
      // unfiled question definition (`ask-definition-guard.ts`) throws before
      // anything is written. It is a FAILURE (red, never the calm
      // `blocked_by_policy`: no policy decided it), said in the step's own
      // words (what an automation can do instead), and it can never succeed on
      // a retry (`decideStepRetry` stops at the first attempt); no entity is
      // created.
      let documentId: string | undefined;
      let entityProperties = properties;
      // Only pre-mint (and pass) an id on the body path — the no-body path keeps
      // its DB-minted uuid, byte-for-byte the previous behavior.
      const preMintedEntityId = bodyText ? randomUUID() : undefined;

      if (bodyText && preMintedEntityId) {
        const body = await new EntityBodyService(db, eventRepository)
          .setBody({
            entityId: preMintedEntityId,
            userId: ownerId,
            workspaceId: writeSpace,
            title: title || undefined,
            text: bodyText,
            // Provenance travels verbatim onto the `documents` row — the same
            // agent/system attribution the entity row gets, plus the run's
            // correlation id. Never re-labelled "human".
            provenance: {
              ...provenance,
              createdByUserId: ownerId,
              correlationId: automationContext.rootRunId,
            },
          })
          .catch((err: unknown) => {
            // Re-said for the step: the body door's advice names a session
            // the automation does not have.
            if (isUnfiledAskDefinitionError(err)) {
              throw new UnfiledAskDefinitionError(
                unfiledAskDefinitionMessage("write", "step")
              );
            }
            throw err;
          });
        if (body.documentId) {
          documentId = body.documentId;
        } else if (body.inlineContent !== undefined) {
          // Short body → stays inline on the entity (no document row created).
          entityProperties = { ...properties, content: body.inlineContent };
        }
      }

      // materializeEntity wraps EntityRepository.create: profile resolution,
      // pod-wide scoping, property indexing, plus provenance. The row it logs
      // is the owed fact's own (`echo`), and the fact carries the run's chain
      // as its `cause`: rules fire on what automations make, and the
      // chain-depth guard still stops a create -> trigger -> create loop.
      const echo = {
        id: randomUUID(),
        at: new Date(),
        workspaceId: writeSpace,
      };
      const entity = await commitOwedWrite(async (tx) => {
        const { entity: made } = await materializeEntity(
          {
            ...(preMintedEntityId ? { id: preMintedEntityId } : {}),
            profileSlug,
            title,
            properties: entityProperties,
            ...(systemData ? { systemData } : {}),
            ...(documentId ? { documentId } : {}),
            workspaceId: writeSpace,
            userId: ownerId,
            skipValidation: true,
          },
          {
            db: asDb(tx),
            eventRepo: eventRepository,
            provenance,
            echo,
          }
        );
        const owed = await oweEvent(tx, {
          id: echo.id,
          at: echo.at,
          subjectType: "entity",
          action: "create",
          subjectId: made.id,
          userId: ownerId,
          workspaceId: writeSpace,
          data: { profileSlug, createdProperties: Object.keys(properties) },
          cause: causeOfAutomationChain(automationContext),
          source: "automation",
          delivery: "full",
        });
        return { result: made, owed: [owed] };
      });

      return {
        status: "created",
        entityId: entity.id,
        title: entity.title,
        ...(documentId ? { documentId } : {}),
      };
    }

    case "entity_update": {
      // REFERENCE-AWARE. Was `config.entityId as string` — a cast, not a parse,
      // so a `type:"reference"` value (`{mode:"bound",value:[{id}]}`) became the
      // string "[object Object]" and `eq(entities.id, ...)` matched nothing: the
      // rule fired and wrote nothing, silently. `resolveSingleReferenceParam`
      // leaves a bare id string byte-identical and throws on a reference it
      // cannot read (see reference-param.ts).
      const entityId = resolveSingleReferenceParam(
        config.entityId,
        "entity_update.entityId"
      );
      // A copy: the lifecycle split below removes the status key from it.
      const properties = {
        ...((config.properties ?? {}) as Record<string, unknown>),
      };
      // `title` / `description` are first-class COLUMNS, not properties, so an
      // automation that only passes `properties` can never rename an entity.
      // That gap made the whole enrichment class inert: `Bookmark Enrichment`
      // fires, its skill resolves a real page title, and the write silently
      // cannot land — the row keeps the raw URL as its name. Verified live:
      // the automation completed and the entity was unchanged.
      // The APPROVE side already accepts both (`proposals/executors/entity.ts`
      // passes `title`/`description` into `entityCaller.update`), so this is the
      // missing propose/direct half, not a new capability.
      const title =
        typeof config.title === "string" && config.title.trim()
          ? config.title.trim()
          : undefined;
      const description =
        typeof config.description === "string" ? config.description : undefined;

      if (!entityId)
        throw new Error("entity_update requires entityId in config");

      // LIFECYCLE SPLIT (work model L2): the kind's lifecycle key is MOVED
      // through the status door (`utils/lifecycle-move.ts` — governed as
      // `entity.transition`, compare-and-set, one transition event), never
      // patched with the other properties (the repository refuses that).
      let statusMove: Awaited<
        ReturnType<typeof moveStatusFromAutomation>
      > | null = null;
      const lifecycleSlug = await lifecycleSlugOf(
        entityId,
        runWriteSpace(workspaceId, automationContext)
      );
      if (
        lifecycleSlug &&
        Object.prototype.hasOwnProperty.call(properties, lifecycleSlug)
      ) {
        const to = properties[lifecycleSlug];
        delete properties[lifecycleSlug];
        if (typeof to === "string" && to !== "") {
          statusMove = await moveStatusFromAutomation({
            ownerId,
            workspaceId,
            entityId,
            to,
            automationContext,
            stepRunId: attribution?.stepRunId,
            nodeId: attribution?.nodeId,
            producerAgentUserId,
            openSession: openRunSession,
          });
          if (statusMove.status === "denied") {
            throw new PolicyBlockedError(
              "deny",
              `status move denied by governance: ${statusMove.reason}`
            );
          }
          if (
            statusMove.status === "conflict" ||
            statusMove.status === "refused"
          ) {
            throw new Error(
              `entity_update: status move not applied (${statusMove.status === "conflict" ? `moved meanwhile, now "${statusMove.actual ?? "none"}"` : statusMove.reason})`
            );
          }
        }
        if (
          Object.keys(properties).length === 0 &&
          title === undefined &&
          description === undefined
        ) {
          return statusMove?.status === "proposed"
            ? { status: "proposed", proposalId: statusMove.proposalId }
            : { status: "updated", entityId };
        }
      }

      // The ONE governed field write of an automation (shared with
      // `move_named`): gate, repository write, automation-context event.
      const write = await writeEntityFieldsGoverned({
        entityId,
        properties,
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ownerId,
        actingUserId,
        workspaceId,
        automationContext,
        attribution,
        producerAgentUserId,
        openRunSession,
        doing: "updating an entity",
        deniedLabel: "entity_update",
        stepKey: outputIdemId("entity_update"),
      });
      if (write.status === "proposed") {
        // SAFETY: a proposal was created — do NOT direct-write. The change
        // awaits human review, attributed to the owning agent. A status move
        // this step made (or proposed) is said too, never hidden.
        return {
          status: "proposed",
          proposalId: write.proposalId,
          ...statusMoveReport(statusMove),
        };
      }

      // finding d8186ad1: a status move that was PROPOSED while the other
      // properties applied is still a proposal — the step says so (and which
      // properties it wrote), never a plain "updated" that hides it.
      if (statusMove?.status === "proposed") {
        return {
          status: "proposed",
          proposalId: statusMove.proposalId,
          entityId,
          updatedProperties: Object.keys(properties),
          ...(title !== undefined ? { titleChanged: true } : {}),
          ...statusMoveReport(statusMove),
        };
      }
      return { status: "updated", entityId };
    }

    case "move_named": {
      // Decision a74280cf: the records a text names on its keyed lines
      // (`steps/move-named.ts`); every write through the governed doors.
      return executeMoveNamedStep(config, {
        ownerId,
        actingUserId,
        workspaceId,
        readScope: context.automation?.readScope,
        automationContext,
        attribution,
        producerAgentUserId,
        openRunSession,
        writeFields: ({ entityId, properties }) =>
          writeEntityFieldsGoverned({
            entityId,
            properties,
            ownerId,
            actingUserId,
            workspaceId,
            automationContext,
            attribution,
            producerAgentUserId,
            openRunSession,
            doing: "updating an entity",
            deniedLabel: "move_named",
            stepKey: outputIdemId("move_named"),
          }),
      });
    }

    case "webhook": {
      // CONFUSED-DEPUTY GUARD (M1): a webhook resolves the OWNER's vault secrets
      // into headers (`resolveAuthoredVaultRefs` below) and POSTs
      // agent-influenced data to an external URL. On the observations/governed-event
      // path a human-owned automation runs its THEN-nodes under owner-bypass, so an
      // agent-produced trigger could exfiltrate the owner's secret to an
      // agent-chosen endpoint ungoverned. This is the one effect node that reaches
      // OUTSIDE the pod, so it fails closed BEFORE any URL/SSRF/vault work.
      const webhookGuard = await guardProducerEffect({
        producerAgentUserId,
        principalUserId: ownerId,
        workspaceId,
        subjectType: "webhook",
        action: "send",
      });
      if ("block" in webhookGuard) {
        throw new PolicyBlockedError(
          webhookGuard.kind,
          webhookGuard.kind === "deny"
            ? `webhook denied by producer-agent governance (confused-deputy guard): ${webhookGuard.reason ?? "denied"}`
            : `webhook cannot auto-execute: an agent produced this trigger, so a human-owned automation may not POST to an external URL with the owner's credentials ungoverned (confused-deputy guard).`
        );
      }
      // OUTWARD STEP OF AN AGENT'S AUTOMATION (H2): a run judged under its
      // agent's rules never sends on its own (`webhook.send` is a send
      // outside, floored at rung 2.52). Before any URL or vault work.
      const webhookOutward = await guardAgentOutwardEffect({
        governedAgentUserId: automationContext.actorAgentUserId,
        workspaceId,
        subjectType: "webhook",
        action: "send",
      });
      if ("block" in webhookOutward) {
        throw new PolicyBlockedError(
          webhookOutward.kind,
          webhookOutward.kind === "deny"
            ? `webhook denied by the governance of the agent this automation runs for: ${webhookOutward.reason ?? "denied"}`
            : `webhook not sent: this automation runs under its agent's rules, and a webhook reaches outside the pod. A person approves this automation before it sends.`
        );
      }
      // ASKS FIRST: a POST is never sent without its owner's yes. Before any
      // URL or vault work.
      const webhookAsksFirst = guardAsksFirstOutboundSend({
        asksFirstWrites: automationContext.asksFirstWrites,
        subjectType: "webhook",
      });
      if ("block" in webhookAsksFirst) {
        throw new PolicyBlockedError(
          webhookAsksFirst.kind,
          `webhook not sent: ${webhookAsksFirst.reason}`
        );
      }

      const url = config.url as string;
      let headers = (config.headers ?? {}) as Record<string, string>;
      const body = config.body ?? config;

      if (!url) throw new Error("webhook output requires url in config");

      // SSRF guard: reject internal/reserved targets BEFORE resolving any
      // vault secrets into headers (never leak a secret to a private address).
      // The author names the port (a self-hosted n8n on :5678); the pinned
      // door below still refuses a name that resolves inside.
      const webhookUrlCheck = validateExternalUrl(url, {
        allowedPorts: "any",
      });
      if (!webhookUrlCheck.valid) {
        throw new Error(`webhook output blocked: ${webhookUrlCheck.reason}`);
      }

      // Resolve vault references in headers (Authorization: vault://secret-id)
      // only where the author wrote them: `config` went through
      // deepResolveTemplates, so a header templated from the trigger could
      // otherwise turn a sender's `vault://<id>` into the owner's secret, and
      // a URL templated from it could send an authored secret to the run's
      // host (finding f14cdea7). The authored URL is `data.config.url`.
      headers = await resolveAuthoredVaultRefs(
        (data.config?.headers ?? {}) as Record<string, unknown>,
        headers,
        ownerId,
        "webhook output",
        { authoredUrl: data.config?.url, resolvedUrl: url }
      );

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);

      try {
        const response = await safePublicFetch(
          url,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...headers,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          },
          0,
          { allowedPorts: "any" }
        );
        clearTimeout(timer);
        // Only the status is read: release the connection.
        await response.body?.cancel().catch(() => undefined);

        return {
          status: response.ok ? "sent" : "error",
          statusCode: response.status,
          url,
        };
      } catch (err) {
        clearTimeout(timer);
        throw new Error(
          `Webhook POST to ${url} failed: ${err instanceof Error ? err.message : "unknown"}`
        );
      }
    }

    case "notification": {
      // Accepts: config.title + config.body (or config.message as body fallback)
      // Optional: config.entityId (person/entity to link to — stored as sourceId)
      //           config.groupKey — for collapsing similar notifications in the bell panel
      //
      // Routed through the ONE notification write door (`createNotificationViaService`,
      // `utils/notification-creator.ts`) — this used to be the last of three
      // jobs-side `db.insert(notifications)` bypasses, which meant mute/quiet-hours/
      // push preferences never applied to it. `category`/`priority` used to be
      // per-call config (default 'ai'/'normal'); the "automation.notification"
      // registry entry (`packages/api/src/notifications/registry.ts`) now fixes
      // both at those same defaults — the type IS the category+priority pairing,
      // same as every other producer already migrated onto this door.
      const body = (config.body ?? config.message) as string | undefined;
      const title = (config.title ?? "Automation notification") as string;
      const entityId = config.entityId as string | undefined;
      // ALWAYS a key (W2 calm): the registry dedupes this type per
      // (user, type, target, MESSAGE) per day, and a row with no key cannot be
      // deduped at all — a step firing every run stacked one row per run.
      // The target is the linked entity, else the automation itself. The
      // message digest is part of the identity: a repeat of the SAME words is
      // noise, a DIFFERENT message from the same step is news and must land.
      const groupKey =
        (config.groupKey as string | undefined) ??
        `automation.${automationContext.automationId}.${entityId ?? "self"}.${notificationDigest(title, body ?? "")}`;

      if (config.category !== undefined || config.priority !== undefined) {
        logger.warn(
          { workspaceId, category: config.category, priority: config.priority },
          "notification output config.category/config.priority are no longer honored — " +
            "the 'automation.notification' registry type fixes both (ai/normal)"
        );
      }

      if (!body) {
        logger.warn(
          { workspaceId },
          "notification output missing body/message"
        );
        return { status: "skipped" };
      }

      const notificationId = await createNotificationViaService({
        type: "automation.notification",
        userId: ownerId,
        workspaceId,
        sourceType: "automation",
        // The record it names, so a tap opens it; when there is none its owner
        // may open (deleted, no record), the automation that speaks.
        sourceId: (await opensAsRecord(entityId, ownerId))
          ? entityId
          : automationContext.automationId,
        data: { title, body },
        ...(groupKey ? { groupKey } : {}),
      });

      // Nothing written ⇒ never report `sent`: the same message is already
      // open inside its window, the person muted the type, or the write door
      // declined. The run record must say so.
      if (!notificationId) return { status: "suppressed", title, body };
      return { status: "sent", title, body };
    }

    case "channel_message": {
      // The output channel is CONTEXT-DERIVED, resolved in this precedence:
      //   (a) explicit `config.channelId` → use it, but ONLY after re-validating
      //       it is reachable from the automation's OWN workspace at RUN time
      //       (see the scope check below).
      //   (b) `config.channelEntityRef` (a template expr deep-resolved above to an
      //       ENTITY ID) → that entity's ONE object room (`ensureObjectChannel`,
      //       a GROUP room never the external client-comms surface — "the internal
      //       conversation about this entity", never the client↔us one).
      //   (c) `config.channelType`:
      //         'personal_thread' → user's personal thread (channelType=PERSONAL)
      //         'proactive'       → user's feed channel (channelType='feed', feedScope='user')
      //         'subjectEntity'   → THIS run's subject's own channel (== channelEntityRef
      //                             of the run's subjectEntityId; per-client recap spine)
      //   (d) DEFAULT (none of the above) → the automation's own run/session channel
      //       (ensureAutomationRunChannel) — a targetless channel_message NEVER errors.
      // CONFUSED-DEPUTY GUARD (S2): posts agent-influenced content into a channel
      // under the OWNER's identity (and may mirror to an external surface e.g.
      // Discord). On the observations/governed-event path a human-owned automation
      // runs THEN-nodes under owner-bypass, so an agent-produced trigger could relay
      // prompt-injected content into a team/feed channel ungoverned. Fail closed
      // before resolving the destination or emitting.
      const channelMsgGuard = await guardProducerEffect({
        producerAgentUserId,
        principalUserId: ownerId,
        workspaceId,
        subjectType: "channel_message",
        action: "send",
      });
      if ("block" in channelMsgGuard) {
        throw new PolicyBlockedError(
          channelMsgGuard.kind,
          channelMsgGuard.kind === "deny"
            ? `channel_message denied by producer-agent governance (confused-deputy guard): ${channelMsgGuard.reason ?? "denied"}`
            : `channel_message cannot auto-execute: an agent produced this trigger, so a human-owned automation may not post to a channel under the owner's identity ungoverned (confused-deputy guard).`
        );
      }
      // ASKS FIRST: a post is never made without its owner's yes. Before the
      // destination is resolved or a room is created.
      const channelAsksFirst = guardAsksFirstOutboundSend({
        asksFirstWrites: automationContext.asksFirstWrites,
        subjectType: "channel_message",
      });
      if ("block" in channelAsksFirst) {
        throw new PolicyBlockedError(
          channelAsksFirst.kind,
          `channel_message not posted: ${channelAsksFirst.reason}`
        );
      }

      // REFERENCE-AWARE (same fix as `entity_update.entityId` above). Absent
      // still means absent — the destination falls through to (b)/(c)/(d) and
      // the "targetless channel_message NEVER errors" contract is untouched —
      // but a PRESENT reference that cannot be read throws rather than casting
      // to "[object Object]", which the scope check below would have reported as
      // an unreachable channel uuid.
      let channelId = resolveSingleReferenceParam(
        config.channelId,
        "channel_message.channelId"
      );
      const content = config.content as string;
      const metadata = (config.metadata ?? {}) as Record<string, unknown>;

      if (!content) {
        throw new Error("channel_message requires content");
      }

      // AGENT HANDOFF (opt-in, default OFF). `wakeAgent: true` on the node makes
      // this post WAKE an agent in the destination channel, so an automation can
      // hand work to an agent in a shared channel. Strictly opt-in: absent (or
      // anything other than boolean `true`) leaves every line below byte-identical
      // to the previous terminal-leaf behaviour — no stamp, no budget read, no
      // wake, and the same ASSISTANT/BOT authorship.
      //
      // NOT routed through `postChannelMessage`, deliberately: that door takes no
      // `metadata` (the `proactiveType`/`proactiveAi` keys the feed reads would be
      // silently dropped), does not call `mirrorMessageToBoundExternal` (every
      // Discord-bound channel would stop delivering externally), and gates its
      // `triggerAI` on `role === "user"` — a bot-authored automation post would be
      // a silent no-op. The shape used instead is `IsAgentExecutor`'s:
      // `insertChannelMessage` + the `triggerAutoRespond` ONE door, reached
      // through the `registerAgentWaker` IoC slot (jobs cannot import api).
      const wakeAgent = config.wakeAgent === true;
      /** The resolved agent slug, proven to exist in the pre-flight below. */
      let resolvedAgentType: string | null = null;

      // BUDGET FIRST — before any effect. An exhausted causal chain must post
      // NOTHING, so the step's only outcome is the distinct `blocked_by_policy`
      // failure naming budget exhaustion (see AgentWakeBudgetExhaustedError).
      // Posting and then refusing to wake would be a false receipt: a message
      // sitting in a channel that nobody will ever answer, reported as sent.
      if (wakeAgent) {
        await assertAgentWakeBudget(
          {
            chainDepth: automationContext.chainDepth,
            rootRunId: automationContext.rootRunId,
            automationRunId: automationContext.automationRunId,
            automationId: automationContext.automationId,
            chainAutomationIds: automationContext.chainAutomationIds,
          },
          // Passed here, not read inside the wake: a run with no session cannot
          // carry the chain, and refusing AFTER the post would leave a handoff
          // message nobody will ever answer.
          automationContext.focusSessionId
        );
        // Also pre-flight: an unknown agent selector is knowable before the
        // post, and posting a handoff that a DIFFERENT agent would answer is
        // the same false receipt as posting one nobody answers.
        resolvedAgentType = await resolveWakeAgentType(
          typeof config.agentType === "string" ? config.agentType : null
        );
      }

      // (a) SCOPE RE-VALIDATION — the security boundary for the ONLY branch that
      // takes a caller-supplied destination verbatim. Every other branch derives
      // the channel from run context through a ChannelRepository resolver, and
      // `channelEntityRef` already proves its entity is in scope before
      // resolving; an explicit `config.channelId` skipped ALL of that and the
      // sink (`insertChannelMessage`) is a bare insert with no visibility check,
      // so a definition naming an arbitrary channel uuid posted into it at run
      // time under the owner's identity — surviving lens changes, workspace
      // moves and membership revocation, because nothing re-checked.
      //
      // The predicate is the WRITE twin of the `messages_query` READ check
      // (`executeMessagesQueryStep`): the channel must live in the automation's
      // own workspace or be pod-wide, and be one the owner may read. A RUN IN NO
      // SPACE (`workspaceId` null) names no workspace, so NULL must NOT mean
      // "anything goes": it is restricted to pod-wide channels only. Such a flow
      // reaches a workspace channel via the
      // context-derived paths (`channelEntityRef` / `channelType`), which
      // resolve against the run's own scope.
      //
      // FAIL LOUD rather than falling through to the run channel: a destination
      // the author cannot legitimately reach is a wiring fault, not a transient,
      // and silently redirecting the content to a different channel would hide
      // the misconfiguration while still delivering the payload somewhere the
      // author did not name. This matches the two sibling cross-workspace
      // guards in this file (`messages_query`, `session_update`), which both
      // throw. The "targetless channel_message NEVER errors" contract is
      // untouched — it is about the absence of a target, not an out-of-scope one.
      if (channelId) {
        const inScopeChannel = await db.query.channels.findFirst({
          where: and(
            eq(channels.id, channelId),
            workspaceId
              ? or(
                  eq(channels.workspaceId, workspaceId),
                  isNull(channels.workspaceId)
                )
              : isNull(channels.workspaceId),
            // And one the owner may read, as every channel write door asks.
            channelVisibilityWhere(ownerId)
          ),
          columns: { id: true },
        });
        if (!inScopeChannel) {
          throw new Error(
            `channel_message: channel ${channelId} is not reachable from ${
              workspaceId
                ? `workspace ${workspaceId}`
                : "this pod-wide automation (pod-wide automations may only target pod-wide channels; use channelEntityRef or channelType instead)"
            } — refusing to post. Re-select the destination channel on this automation.`
          );
        }
      }

      // (b) CONTEXT-DERIVED override: an entity ref (deep-resolved above to a
      // native id — so an exact `{{...}}` placeholder resolved to an entity id
      // works) routes into that entity's INTERNAL channel. Same resolver the
      // 'subjectEntity' channelType uses below — reuse-first, THREAD-on-create,
      // never client-comms.
      if (!channelId && config.channelEntityRef != null) {
        const entityId =
          typeof config.channelEntityRef === "string"
            ? config.channelEntityRef.trim()
            : "";
        // A channelEntityRef that did NOT resolve to a real entity id — empty, an
        // unresolved `{{...}}` placeholder, or a stale/wrong id — must not dangle a
        // channel bound to a nonexistent entity, nor throw the whole run. It falls
        // through to the DEFAULT run channel (d) below, consistent with the
        // "targetless channel_message never errors" contract. We route to the
        // entity's channel ONLY when the entity actually exists in this scope.
        if (entityId) {
          const [entityRow] = await db
            .select({ id: entities.id })
            .from(entities)
            .where(
              and(
                eq(entities.id, entityId),
                entityInRunSpace(workspaceId, ownerId),
                isNull(entities.deletedAt)
              )
            )
            .limit(1);
          if (entityRow) {
            // The entity's ONE object room (its read floor decides who sees it).
            channelId = (
              await new ChannelRepository(db).ensureObjectChannel({
                type: "entity",
                id: entityId,
                // A workspace run → that workspace's recap room for the
                // entity; a pod-wide run → the entity's shared room.
                workspaceId,
              })
            )?.channel.id;
          }
          // else: unknown/unresolved ref → leave channelId unset so the default
          // run channel (d) receives the message rather than a dangling void.
        }
      }

      // Resolve personal thread / proactive feed via the canonical race-safe
      // ChannelRepository resolvers (dedup against the 0182 unique indexes) — not
      // hand-rolled findFirst+insert, which duped and diverged from the api side.
      if (!channelId && config.channelType === "personal_thread") {
        channelId = (
          await new ChannelRepository(db).ensureUserPersonalChannel(ownerId)
        ).id;
      }

      if (!channelId && config.channelType === "proactive") {
        channelId = (
          await new ChannelRepository(db).ensureProactiveFeedChannel(ownerId)
        ).id;
      }

      // Post into THIS run's subject's own channel — the write-twin of the
      // entity-bound read, via the same ChannelRepository door the executor's
      // per_entity routing uses (the entity's object room, never client-comms).
      if (!channelId && config.channelType === "subjectEntity") {
        if (!runSubjectEntityId) {
          throw new Error(
            "channel_message channelType:'subjectEntity' requires the run to have a subjectEntityId"
          );
        }
        channelId = (
          await new ChannelRepository(db).ensureObjectChannel({
            type: "entity",
            id: runSubjectEntityId,
            workspaceId,
          })
        )?.channel.id;
      }

      // (d) DEFAULT — no explicit target resolved: post to the automation's own
      // run/session channel (the auto-given per-automation feed — the SAME channel
      // post-run-summary routes to via ensureAutomationRunChannel). A targetless
      // channel_message lands here rather than throwing.
      if (!channelId) {
        channelId = (
          await new ChannelRepository(db).ensureAutomationRunChannel(
            automationContext.automationId,
            ownerId,
            workspaceId
          )
        ).id;
      }

      if (!channelId) {
        // Unreachable for a real run — ensureAutomationRunChannel always resolves
        // or creates. Keep a clear error rather than posting to nowhere.
        throw new Error(
          "channel_message could not resolve a target channel (no channelId/channelEntityRef/channelType, and no automation run channel)"
        );
      }

      // OUTWARD STEP OF AN AGENT'S AUTOMATION (H2): a post into an EXTERNAL
      // channel leaves the pod (the bound platform delivers it), so a run
      // judged under its agent's rules never posts there on its own
      // (`channel_message.send` is a send outside, floored at rung 2.52). A
      // post into a pod channel is internal and unchanged. Read only for such
      // a run.
      if (automationContext.actorAgentUserId) {
        const dest = await db.query.channels.findFirst({
          where: eq(channels.id, channelId),
          columns: { channelType: true },
        });
        // An unreadable destination is not "internal": fail closed.
        if (!dest || dest.channelType === ChannelType.EXTERNAL) {
          const channelOutward = await guardAgentOutwardEffect({
            governedAgentUserId: automationContext.actorAgentUserId,
            workspaceId,
            subjectType: "channel_message",
            action: "send",
          });
          if ("block" in channelOutward) {
            throw new PolicyBlockedError(
              channelOutward.kind,
              channelOutward.kind === "deny"
                ? `channel_message denied by the governance of the agent this automation runs for: ${channelOutward.reason ?? "denied"}`
                : `channel_message not posted: this automation runs under its agent's rules, and its channel is an outside one. A person approves this automation before it posts there.`
            );
          }
        }
      }

      // Tag proactive channel messages so the feed can identify their type
      // without needing to know which channel they came from.
      const proactiveType =
        config.channelType === "proactive"
          ? (metadata.proactiveType ?? config.proactiveType ?? "insight")
          : undefined;

      // ONE door (Wave 4.R): insertChannelMessage owns the canonical tamper-hash
      // (computeMessageHash(id, content)) AND the Discord mirror + firewall — no
      // hand-rolled insert. Pass a DETERMINISTIC id so a crash-redelivered run
      // re-inserts the same id and no-ops on the PK (the door's
      // onConflictDoNothing) instead of double-posting. The mirror is
      // BOT-authored (authorType default) so the firewall blocks it from any
      // client-comms channel (team/feed only) and no-ops on internal channels —
      // same behavior the previous explicit mirror had.
      const messageId = outputIdemId("channel_message") ?? randomUUID();
      const result = await insertChannelMessage({
        id: messageId,
        channelId,
        content,
        // AUTHORSHIP on the wake path only. The default (ASSISTANT/BOT) would
        // hand the agent a message attributed to the assistant itself — it would
        // read its own voice as the prompt. `role: USER` makes it a prompt to
        // answer; `authorType: BOT` keeps it honestly machine-authored (never
        // HUMAN, which is what IsAgentExecutor can claim and an automation
        // cannot) AND preserves the existing mirror behaviour exactly, since the
        // Discord firewall keys on BOT authorship. `userId: ownerId` attributes
        // it to the automation's owning principal. Default path: all three
        // omitted, so `insertChannelMessage` applies its unchanged defaults.
        ...(wakeAgent
          ? {
              userId: ownerId,
              role: MessageRole.USER,
              authorType: MessageAuthorType.BOT,
            }
          : {}),
        metadata: {
          ...(wakeAgent ? { agentHandoff: true } : {}),
          automationMessage: true,
          ...(proactiveType ? { proactiveType, proactiveAi: true } : {}),
          ...metadata,
          ...automationContext,
        },
      });
      if (result.mirrored) {
        logger.info(
          { channelId },
          "automation channel_message mirrored to Discord"
        );
      }

      // AGENT HANDOFF — stamp the causal chain onto the run's session (so the
      // matcher's EXISTING depth + self-cycle guards survive the agent boundary)
      // and dispatch through the ONE door. Throws rather than degrading: a
      // handoff nobody will answer must not be reported as sent.
      //
      // Skipped when the insert CONFLICTED (`result.messageId === undefined`), a
      // crash-redelivered run re-posting the same deterministic id: the prior
      // delivery already woke an agent at that message, and `triggerAutoRespond`
      // singleton-keys on `userMessageId` anyway, so a second wake would be a
      // duplicate turn at best.
      if (wakeAgent && result.messageId) {
        await wakeAgentAtMessage({
          channelId,
          messageId,
          content,
          ownerId,
          focusSessionId: automationContext.focusSessionId,
          agentType: resolvedAgentType,
          chain: {
            chainDepth: automationContext.chainDepth,
            rootRunId: automationContext.rootRunId,
            automationRunId: automationContext.automationRunId,
            automationId: automationContext.automationId,
            chainAutomationIds: automationContext.chainAutomationIds,
          },
        });
      }

      // Return the deterministic id we inserted (not the door's result, which is
      // undefined when the insert conflicted on a retry) so downstream steps get
      // a stable reference either way.
      return {
        status: "sent",
        messageId,
        channelId,
        ...(wakeAgent ? { agentWoken: Boolean(result.messageId) } : {}),
      };
    }

    case "session_update": {
      // Drive a focus session from inside a flow: advance its stage, maintain a
      // grantStatus bag in metadata, or append an expected output. Resolve the
      // session by explicit id, else the active focus_session bound to the
      // subject entity. Governed by the SAME agent policy as entity_update.
      const sessionId = config.sessionId as string | undefined;
      const subjectEntityId = config.subjectEntityId as string | undefined;
      const currentStage = config.currentStage as string | undefined;
      const grantStatus = config.grantStatus as unknown;
      const addOutput = config.addOutput as
        Pick<ExpectedOutput, "kind" | "label" | "icon"> | undefined;

      const session = await resolveFlowSession(
        { sessionId, subjectEntityId },
        ownerId
      );

      if (!session) {
        return { status: "skipped", reason: "no matching session" };
      }

      // ONE PLAYBOOK'S SESSIONS (finding 8c08b138): `whenPlaybookId` scopes
      // the step to sessions FOLLOWING that playbook, so "a PR of a Fix a
      // finding session merged → its stage is merged" is stored config that
      // leaves every other session alone. Any other session is a REPORTED
      // no-op, decided before governance (nothing is proposed for it).
      const whenPlaybookId =
        typeof config.whenPlaybookId === "string" && config.whenPlaybookId
          ? config.whenPlaybookId
          : undefined;
      if (whenPlaybookId && session.playbookId !== whenPlaybookId) {
        return {
          status: "skipped",
          reason: "session does not follow the playbook this step is for",
          sessionId: session.id,
          whenPlaybookId,
        };
      }

      // Cross-workspace guard: only mutate a session in the automation's
      // workspace (or a pod-wide NULL-workspace session). Mirrors the
      // playbook_run subject IDOR guard — the column has no FK.
      const writeSpace = runWriteSpace(workspaceId, automationContext);
      if (session.workspaceId && session.workspaceId !== writeSpace) {
        throw new Error(
          `session_update: session ${session.id} not visible in workspace ${writeSpace}`
        );
      }
      // In no space, only the owner's own session (as with records).
      if (
        workspaceId === null &&
        writeSpace &&
        session.workspaceId === null &&
        session.userId !== ownerId
      ) {
        throw new Error(
          `session_update: session ${session.id} is not the automation owner's`
        );
      }

      // DECLARED STAGES ONLY — the advance door's rule (`stage-declared.ts`),
      // asked BEFORE governance: a proposed advance is applied later by the
      // executor, outside the door, so it must never carry a key the
      // session's process does not declare. Refused whole (nothing of the
      // patch is written) and reported on the step.
      if (currentStage !== undefined) {
        const undeclared = await refuseUndeclaredStage(session, currentStage);
        if (undeclared) {
          return {
            status: "refused",
            code: undeclared.code,
            reason: undeclared.reason,
            sessionId: session.id,
            stages: undeclared.stages,
          };
        }
      }

      // Governed — same gate as entity_create / entity_update above.
      const gate = await checkAutomationWriteOrPropose({
        ownerId,
        actorAgentUserId: automationContext.actorAgentUserId,
        asksFirstWrites: automationContext.asksFirstWrites,
        workspaceId: writeSpace,
        privateRecord: workspaceId === null && session.workspaceId === null,
        subjectType: "focus_session",
        action: "update",
        data: { id: session.id, currentStage, grantStatus, addOutput },
        policyReason: automationProposedSentence("updating a focus session"),
        automationRunId: automationContext.automationRunId,
        correlationId: automationContext.rootRunId,
        sessionId: automationContext.focusSessionId,
        stepRunId: attribution?.stepRunId,
        nodeId: attribution?.nodeId,
        producerAgentUserId,
      });
      if ("denied" in gate) {
        throw new PolicyBlockedError(
          "deny",
          `session_update denied by governance: ${gate.reason}`
        );
      }
      if ("proposed" in gate) {
        // SAFETY: a proposal was created — do NOT direct-write.
        return { status: "proposed", proposalId: gate.proposalId };
      }

      const set: Partial<typeof focusSessions.$inferInsert> = {
        updatedAt: new Date(),
      };

      // The stage is NOT written here. `focus_sessions.current_stage` advances
      // through the ONE door (api's `advanceSessionStage`) reached via the
      // fail-closed IoC slot below — it owns the `stage_changed` fan-out AND the
      // human stage gate this door used to walk straight through.
      const stageChanged =
        currentStage !== undefined && currentStage !== session.currentStage;

      // grantStatus → shallow-merge into session.metadata under `grantStatus`.
      if (grantStatus !== undefined) {
        const existingMeta =
          (session.metadata as Record<string, unknown> | null) ?? {};
        set.metadata = { ...existingMeta, grantStatus };
      }

      // addOutput → append to expectedOutputs (status 'pending'); read-modify-write.
      // Typed as ExpectedOutput (@synap/playbooks) — the shape's SSOT. `pending`
      // is the only status any writer but `satisfyExpectedOutputs` may set.
      if (addOutput) {
        const existingOutputs: ExpectedOutput[] = Array.isArray(
          session.expectedOutputs
        )
          ? (session.expectedOutputs as ExpectedOutput[])
          : [];
        const appended: ExpectedOutput = {
          kind: addOutput.kind,
          label: addOutput.label,
          ...(addOutput.icon ? { icon: addOutput.icon } : {}),
          status: "pending",
        };
        set.expectedOutputs = [...existingOutputs, appended];
      }

      await db
        .update(focusSessions)
        .set(set)
        .where(eq(focusSessions.id, session.id));

      // ── STAGE ADVANCE through the ONE door ──────────────────────────────
      // The column write, the `stage_changed` fan-out and the human gate all
      // happen here, in api's `advanceSessionStage`. `stageWrite: "door"`
      // because the UPDATE above deliberately no longer carries the stage.
      //
      // ACTOR: `ownerId` reviews the gate (the automation's owner is the human
      // this run acts for, and is already the actor every proposal this door
      // files is attributed to), with `producerAgentUserId` carried as agent
      // provenance. That keeps the gate proposal's governance identical to the
      // `checkAutomationWriteOrPropose` decision taken a few lines above.
      //
      // NOT wrapped in a try/catch: an unreachable door (unfilled slot) must
      // fail the step, not advance the run past an approval it could not resolve.
      let stageGated = false;
      if (stageChanged && currentStage !== undefined) {
        const advance = await advanceSessionStageViaSlot({
          session: {
            id: session.id,
            currentStage: session.currentStage,
            workspaceId: session.workspaceId,
            projectId: session.projectId,
            channelId: session.channelId,
            playbookId: session.playbookId,
            subjectEntityId: session.subjectEntityId,
          },
          toStage: currentStage,
          userId: ownerId,
          agentUserId: producerAgentUserId,
          stageWrite: "door",
        });
        // The door's own refusal (a stage that stopped being declared between
        // the check above and here): reported, never a silent "updated".
        if (advance.refused) {
          return {
            status: "refused",
            code: advance.refused.code,
            reason: advance.refused.reason,
            sessionId: session.id,
            stages: advance.refused.stages,
          };
        }
        stageGated = advance.gated;
      }

      // MIRROR: when the stage-advance actually APPLIED (direct write, not a
      // proposal) and this session drives a playbook for a subject entity, keep
      // that entity's enrollment step truthful so the funnel reflects the new
      // stage. Rides the already-authorized stage-advance — same actor, same
      // run — so it introduces no new governed-write surface. `currentStep` is
      // the string shape deriveStepKey() reads. Merge into existing step_state
      // via the jsonb `||` operator (drizzleSql, per backend rule). Best-effort:
      // a mirror failure must never fail the underlying stage-advance.
      if (stageChanged && session.playbookId && session.subjectEntityId) {
        try {
          await db
            .update(playbookEnrollments)
            .set({
              stepState: drizzleSql`${
                playbookEnrollments.stepState
              } || ${JSON.stringify({ currentStep: currentStage })}::jsonb`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(playbookEnrollments.playbookId, session.playbookId),
                eq(playbookEnrollments.entityId, session.subjectEntityId)
              )
            );
        } catch (err) {
          logger.warn(
            {
              err,
              playbookId: session.playbookId,
              entityId: session.subjectEntityId,
            },
            "session_update: enrollment step mirror failed (non-fatal)"
          );
        }
      }

      return {
        status: "updated",
        sessionId: session.id,
        ...(stageChanged ? { stageChanged: true, toStage: currentStage } : {}),
        // The advance landed but the run is now waiting on a human. A step that
        // reported only "updated" would read as "carry on" to every downstream
        // node and to the run feed.
        ...(stageGated ? { stageGated: true } : {}),
      };
    }

    case "complete_outcome":
    case "post_evidence":
    case "reevaluate_criterion": {
      // The session OUTCOME verbs (plan v5 T2, decision V4): an automation may
      // mark an outcome met, post evidence for criteria, or re-grade criteria —
      // "PR merged → the step is done" as stored config. Governed like
      // session_update (same gate, same producer ladder); a GRANT reaches the
      // api doors through the fail-closed slot, a PROPOSAL carries the same
      // patch to the `focus_session/update` executor, which applies it through
      // the SAME doors on approval.
      const target = await resolveFlowSession(config, ownerId);
      if (!target) return { status: "skipped", reason: "no matching session" };
      const writeSpace = runWriteSpace(workspaceId, automationContext);
      if (target.workspaceId && target.workspaceId !== writeSpace) {
        throw new Error(
          `${data.outputType}: session ${target.id} not visible in workspace ${writeSpace}`
        );
      }
      // An automation acts for its OWNER: it moves the owner's sessions only.
      if (target.userId !== ownerId) {
        throw new Error(
          `${data.outputType}: session ${target.id} is not the automation owner's`
        );
      }

      // One shape per verb: the same patch is the gate's proposal payload and
      // the door call's input.
      let patch:
        | { completeOutput: string }
        | { evidence: Record<string, { passed: boolean; detail?: string }> }
        | { reevaluateCriteria: string[] };
      if (data.outputType === "complete_outcome") {
        const outcomeKey = config.outcomeKey;
        if (typeof outcomeKey !== "string" || outcomeKey.trim() === "") {
          throw new Error("complete_outcome: config.outcomeKey is required");
        }
        patch = { completeOutput: outcomeKey.trim() };
      } else if (data.outputType === "post_evidence") {
        const evidence = readPostedEvidence(config.evidence);
        if (!evidence) {
          throw new Error(
            "post_evidence: config.evidence must be { <evidenceKey>: { passed: boolean, detail?: string } }"
          );
        }
        patch = { evidence };
      } else {
        const keys = Array.isArray(config.criterionKeys)
          ? config.criterionKeys.filter(
              (k): k is string => typeof k === "string" && k.trim() !== ""
            )
          : [];
        if (keys.length === 0) {
          throw new Error(
            "reevaluate_criterion: config.criterionKeys must name at least one criterion"
          );
        }
        patch = { reevaluateCriteria: keys };
      }

      const gate = await checkAutomationWriteOrPropose({
        ownerId,
        actorAgentUserId: automationContext.actorAgentUserId,
        asksFirstWrites: automationContext.asksFirstWrites,
        workspaceId: writeSpace,
        privateRecord: workspaceId === null && target.workspaceId === null,
        subjectType: "focus_session",
        action: "update",
        data: { id: target.id, ...patch },
        policyReason: automationProposedSentence("updating a focus session"),
        automationRunId: automationContext.automationRunId,
        correlationId: automationContext.rootRunId,
        sessionId: automationContext.focusSessionId,
        stepRunId: attribution?.stepRunId,
        nodeId: attribution?.nodeId,
        producerAgentUserId,
      });
      if ("denied" in gate) {
        throw new PolicyBlockedError(
          "deny",
          `${data.outputType} denied by governance: ${gate.reason}`
        );
      }
      if ("proposed" in gate) {
        // SAFETY: a proposal was created — do NOT direct-write.
        return { status: "proposed", proposalId: gate.proposalId };
      }

      const door = sessionOutcomeDoor();
      if ("completeOutput" in patch) {
        const r = await door.completeOutcome({
          sessionId: target.id,
          userId: target.userId,
          outcomeKey: patch.completeOutput,
        });
        return {
          status: r.result,
          sessionId: target.id,
          ...(r.message ? { message: r.message } : {}),
        };
      }
      const r =
        "evidence" in patch
          ? await door.postEvidence({
              sessionId: target.id,
              userId: target.userId,
              agentUserId: producerAgentUserId ?? null,
              evidence: patch.evidence,
            })
          : await door.reevaluateCriteria({
              sessionId: target.id,
              userId: target.userId,
              agentUserId: producerAgentUserId ?? null,
              criterionKeys: patch.reevaluateCriteria,
            });
      return {
        status: r.status,
        sessionId: target.id,
        recorded: r.recorded,
        skipped: r.skipped,
      };
    }

    case "set_state": {
      // Persist per-automation state (watermark/cursor). `config` is a merge
      // object (after template resolution) that is shallow-merged onto the
      // automations.state jsonb via `||`. Author-controlled (explicit node) —
      // NOT automatic. Templates in the config (e.g. {{steps.x.output.max}})
      // are already resolved above.
      //
      // CONCURRENCY: two overlapping runs of the same automation both do
      // `state || <their patch>`. The DB serializes the two UPDATEs, so the
      // second overwrites keys the first set to a different value (last-writer
      // wins per key). Keys the two runs don't share are both preserved. There
      // is no read-modify-write in app code — the merge is a single atomic SQL
      // statement — so no lost-update beyond that last-writer-per-key semantics.
      // Acceptable for watermark/cursor use (monotonic advance): design the
      // patch so the newest run carries the highest watermark.
      const automationId = context.automation.id;
      const patch = (config ?? {}) as Record<string, unknown>;

      const [updated] = await db
        .update(automations)
        .set({
          state: drizzleSql`${automations.state} || ${JSON.stringify(
            patch
          )}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(automations.id, automationId))
        .returning({ state: automations.state });

      // Reflect the merge into the live run context so later nodes in THIS run
      // see the new value via {{automation.state.<key>}}.
      if (updated?.state) {
        context.automation.state = updated.state as Record<string, unknown>;
      }

      return { status: "state_set", keys: Object.keys(patch) };
    }

    case "record_observation": {
      // An OUTSIDE FACT read off this run's trigger (a GitHub webhook body →
      // `dev.pr_merged`), recorded through the ONE observation writer with
      // the observation door's own checks (api `recordObservationFromAutomation`
      // via the fail-closed slot). Not a governed write — an observation
      // reports what already happened and never files a proposal — so the
      // only gate is the confused-deputy guard: a fact an agent's event caused
      // is not recorded in a human owner's name (fails closed, like `webhook`).
      const observationGuard = await guardProducerEffect({
        producerAgentUserId,
        principalUserId: ownerId,
        workspaceId,
        subjectType: "event",
        action: "create",
      });
      if ("block" in observationGuard) {
        throw new PolicyBlockedError(
          observationGuard.kind,
          observationGuard.kind === "deny"
            ? `record_observation denied by producer-agent governance (confused-deputy guard): ${observationGuard.reason ?? "denied"}`
            : "record_observation cannot auto-execute: an agent produced this trigger, so a human-owned automation may not record a fact in its owner's name ungoverned (confused-deputy guard)."
        );
      }

      const type = config.type;
      if (typeof type !== "string" || type.trim() === "") {
        throw new Error("record_observation: config.type is required");
      }
      // A whole-string `{{…}}` keeps its native type: a PR number arrives as
      // a number, and names the subject as text.
      const subjectId =
        typeof config.subjectId === "number"
          ? String(config.subjectId)
          : config.subjectId;
      if (typeof subjectId !== "string" || subjectId.trim() === "") {
        throw new Error("record_observation: config.subjectId is required");
      }
      const rawData = config.data ?? {};
      if (typeof rawData !== "object" || Array.isArray(rawData)) {
        throw new Error("record_observation: config.data must be an object");
      }
      // A field that resolved to nothing is LEFT OUT: the contract reads an
      // optional field as absent, never null (a PR with no body sends
      // `"body": null`, which `{{trigger.payload.body.pull_request.body}}`
      // carries as-is).
      const factData = Object.fromEntries(
        Object.entries(rawData as Record<string, unknown>).filter(
          ([, v]) => v !== null && v !== undefined
        )
      );
      const recorded = await observationDoor()({
        type: type.trim(),
        subjectId: subjectId.trim(),
        ...(typeof config.subjectType === "string" && config.subjectType
          ? { subjectType: config.subjectType }
          : {}),
        data: factData,
        ...(typeof config.occurredAt === "string" && config.occurredAt
          ? { occurredAt: config.occurredAt }
          : {}),
        ownerId,
        workspaceId,
        // A trigger from a source with only a shared secret makes the fact
        // `asserted`, whoever owns the automation (an agent's own flow too),
        // and so does a chain that passed through one (an earlier hop that
        // was not an observation carried the mark on).
        ...(triggerIsUnverifiedSource(context.trigger?.payload) ||
        automationContext.unverified
          ? { unverifiedSource: true as const }
          : {}),
        automationContext: {
          automationRunId: automationContext.automationRunId,
          automationId: automationContext.automationId,
          chainDepth: automationContext.chainDepth,
          rootRunId: automationContext.rootRunId,
          chainAutomationIds: automationContext.chainAutomationIds,
          ...(automationContext.unverified
            ? { unverified: true as const }
            : {}),
          // The author names the fact's actor and its hop's producer
          // (attribution: unchanged by the owner's approval, 0466).
          actorAgentUserId:
            automationContext.authorAgentUserId ??
            automationContext.actorAgentUserId ??
            null,
        },
      });
      return { status: "recorded", eventId: recorded.id, type: type.trim() };
    }

    // ── Kind + Facets / graph (Wave 4.V2) ─────────────────────────────────────
    // Declarative wrappers over the governed builtin verbs — the config becomes
    // the verb's params. Idempotency (safe under at-least-once redelivery):
    //   facet_attach   → entity_facet.attach → FacetRepository.attach conflicts on
    //     the (entity, profile, contextEntityId, workspace) unique index and
    //     returns the existing row — a re-run re-attaches nothing.
    //   facet_update   → entity_facet.update → property MERGE + status set; a
    //     re-run writes the same values (naturally idempotent).
    //   facet_detach   → entity_facet.detach → soft-delete; a re-run after the
    //     facet is gone is a no-op (slug-resolution returns none → noop).
    //   relation_create→ graph.link → relations.create → createLinks
    //     (onConflictDoNothing) — a re-run inserts no duplicate edge.
    case "facet_attach":
      // config: { entityId, facetSlug, properties?, workspaceId?, contextEntityId? }
      await assertNoSpaceLink(config);
      return dispatchOutputVerb(
        "entity_facet.attach",
        config,
        runWriteSpace(workspaceId, automationContext),
        actingUserId,
        producerAgentUserId,
        outputVerbRun
      );

    case "facet_update": {
      // config: { facetId | (entityId + facetSlug), status?, properties?,
      //   workspaceId?, expectedStatus?, viaRelation? }
      //
      // LIFECYCLE SPLIT (work model L2), as `entity_update` does for a kind:
      // the role's status (`status`, or its lifecycle property) MOVES through
      // the status door (`moveStatusFromAutomation`: governed as
      // `entity.transition`, compare-and-set, one transition event); the
      // other properties go through the facet verb (the repository refuses a
      // status there). `expectedStatus` makes the whole step CONDITIONAL: a
      // role that is not there, or not at that status, is skipped (a reply
      // never pulls a qualified lead back). `viaRelation` reaches the role on
      // the thing the entity points to (a person `works_at` their company).
      const { expectedStatus, viaRelation, ...verbConfig } = config;
      const str = (v: unknown): string | undefined =>
        typeof v === "string" && v !== "" ? v : undefined;
      const conditional = str(expectedStatus);
      const facetIdIn = str(verbConfig.facetId);
      const entityIdIn = resolveSingleReferenceParam(
        verbConfig.entityId,
        "facet_update.entityId"
      );
      const resolved = await resolveAutomationRoleTarget({
        facetId: facetIdIn,
        entityId: entityIdIn,
        role: str(verbConfig.facetSlug),
        viaRelation: str(viaRelation),
        workspaceId,
      });
      if (!resolved.ok) {
        if (conditional !== undefined) {
          return {
            status: "skipped",
            reason:
              resolved.code === "NO_LIFECYCLE" ? "no_lifecycle" : "no_role",
            detail: resolved.reason,
          };
        }
        // No role to move (or a role with no lifecycle): the facet verb
        // answers exactly as before.
        await assertNoSpaceLink(verbConfig);
        return dispatchOutputVerb(
          "entity_facet.update",
          verbConfig,
          runWriteSpace(workspaceId, automationContext),
          actingUserId,
          producerAgentUserId,
          outputVerbRun
        );
      }
      const { target } = resolved;
      await assertNoSpaceLink({
        ...verbConfig,
        entityId: target.entityId,
        facetId: target.facetId,
      });
      const slug = target.lifecycle.propertySlug;
      const properties = {
        ...((verbConfig.properties ?? {}) as Record<string, unknown>),
      };
      const fromProperty = Object.prototype.hasOwnProperty.call(
        properties,
        slug
      )
        ? properties[slug]
        : undefined;
      delete properties[slug];
      const fromStatus = verbConfig.status;
      if (
        fromStatus !== undefined &&
        fromProperty !== undefined &&
        fromStatus !== fromProperty
      ) {
        throw new Error(
          `facet_update: status "${String(fromStatus)}" and ${slug} "${String(fromProperty)}" disagree`
        );
      }
      const to = str(fromStatus ?? fromProperty);

      let statusMove: Awaited<
        ReturnType<typeof moveStatusFromAutomation>
      > | null = null;
      if (to !== undefined) {
        statusMove = await moveStatusFromAutomation({
          ownerId,
          workspaceId,
          entityId: target.entityId,
          facetId: target.facetId,
          to,
          ...(conditional !== undefined ? { expectedFrom: conditional } : {}),
          automationContext,
          stepRunId: attribution?.stepRunId,
          nodeId: attribution?.nodeId,
          producerAgentUserId,
        });
        if (statusMove.status === "denied") {
          throw new PolicyBlockedError(
            "deny",
            `status move denied by governance: ${statusMove.reason}`
          );
        }
        if (statusMove.status === "conflict" && conditional !== undefined) {
          return {
            status: "skipped",
            reason: "not_at_expected_status",
            facetId: target.facetId,
            expectedStatus: statusMove.expectedFrom,
            actual: statusMove.actual,
          };
        }
        if (
          statusMove.status === "conflict" ||
          statusMove.status === "refused"
        ) {
          throw new Error(
            `facet_update: status move not applied (${statusMove.status === "conflict" ? `moved meanwhile, now "${statusMove.actual ?? "none"}"` : statusMove.reason})`
          );
        }
      } else if (conditional !== undefined) {
        // A condition with no move: checked on the column, like the move's.
        const expected = canonicalLifecycleOptionKey(
          target.lifecycle,
          conditional
        );
        if (expected !== target.current) {
          return {
            status: "skipped",
            reason: "not_at_expected_status",
            facetId: target.facetId,
            expectedStatus: expected,
            actual: target.current,
          };
        }
      }

      if (Object.keys(properties).length === 0) {
        if (statusMove === null) {
          return { status: "unchanged", facetId: target.facetId };
        }
        return statusMove.status === "proposed"
          ? {
              status: "proposed",
              proposalId: statusMove.proposalId,
              facetId: target.facetId,
            }
          : statusMove.status === "moved"
            ? {
                status: "moved",
                facetId: target.facetId,
                from: statusMove.transition.from,
                to: statusMove.transition.to,
              }
            : { status: "unchanged", facetId: target.facetId };
      }
      // The rest of the write: the facet verb, on the resolved facet.
      const rest: Record<string, unknown> = { ...verbConfig };
      delete rest.status;
      delete rest.entityId;
      delete rest.facetSlug;
      return writeKeepingDeclines(
        target.entityId,
        { facetId: target.facetId, properties },
        () =>
          dispatchOutputVerb(
            "entity_facet.update",
            { ...rest, facetId: target.facetId, properties },
            runWriteSpace(workspaceId, automationContext),
            actingUserId,
            producerAgentUserId,
            outputVerbRun
          )
      );
    }

    case "facet_detach":
      // config: { facetId | (entityId + facetSlug) }
      await assertNoSpaceLink(config);
      return dispatchOutputVerb(
        "entity_facet.detach",
        config,
        runWriteSpace(workspaceId, automationContext),
        actingUserId,
        producerAgentUserId,
        outputVerbRun
      );

    case "relation_create":
      // config: { fromEntityId, toEntityId, relationType }
      if (!runWriteSpace(workspaceId, automationContext)) {
        throw new PolicyBlockedError("deny", AUTOMATION_WRITE_NEEDS_SPACE);
      }
      await assertNoSpaceLink(config);
      if (config.dedupe !== false) {
        const [existing] = await db
          .select({ id: relations.id })
          .from(relations)
          .where(
            and(
              eq(relations.sourceEntityId, config.fromEntityId as string),
              eq(relations.targetEntityId, config.toEntityId as string),
              eq(relations.type, config.relationType as string),
              inRunSpace(relations.workspaceId, workspaceId)
            )
          )
          .limit(1);
        if (existing)
          return {
            status: "skipped",
            reason: "duplicate",
            relationId: existing.id,
          };
      }
      return dispatchOutputVerb(
        "graph.link",
        config,
        runWriteSpace(workspaceId, automationContext),
        actingUserId,
        producerAgentUserId,
        outputVerbRun
      );

    default:
      logger.warn({ outputType: data.outputType }, "Unknown output type");
      return { status: "unknown_output_type", outputType: data.outputType };
  }
}

/**
 * Short, stable digest of a notification's words — the MESSAGE half of the
 * automation.notification dedupe key. Not a security hash; 12 hex chars keep
 * the key readable in the bell's group column.
 */
export function notificationDigest(title: string, body: string): string {
  return createHash("sha256")
    .update(`${title}\u0000${body}`)
    .digest("hex")
    .slice(0, 12);
}

/**
 * WHERE a session-scoped output finds its session — the ONE resolution
 * `session_update` and the outcome verbs share: `config.sessionId`, else the
 * ACTIVE session whose subject is `config.subjectEntityId`, newest first,
 * among the automation OWNER's sessions (on a multi-member pod the newest
 * session on a subject may be someone else's, and the owner's own must still
 * be found). An explicit id is not floored here: the callers refuse another
 * person's session by name, so that refusal says why. `null` = no lookup.
 */
export function flowSessionLookup(
  config: Record<string, unknown>,
  ownerId: string
): { where: SQL; newestFirst: boolean } | null {
  const sessionId =
    typeof config.sessionId === "string" && config.sessionId
      ? config.sessionId
      : undefined;
  const subjectEntityId =
    typeof config.subjectEntityId === "string" && config.subjectEntityId
      ? config.subjectEntityId
      : undefined;
  if (sessionId) {
    return { where: eq(focusSessions.id, sessionId), newestFirst: false };
  }
  if (subjectEntityId) {
    return {
      where: and(
        eq(focusSessions.subjectEntityId, subjectEntityId),
        eq(focusSessions.status, "active"),
        eq(focusSessions.userId, ownerId)
      )!,
      newestFirst: true,
    };
  }
  return null;
}

async function resolveFlowSession(
  config: Record<string, unknown>,
  ownerId: string
): Promise<typeof focusSessions.$inferSelect | undefined> {
  const lookup = flowSessionLookup(config, ownerId);
  if (!lookup) return undefined;
  return db.query.focusSessions.findFirst({
    where: lookup.where,
    ...(lookup.newestFirst ? { orderBy: [desc(focusSessions.startedAt)] } : {}),
  });
}

/**
 * `post_evidence`'s `config.evidence` after templating: `{ key: { passed,
 * detail? } }`. A templated `"true"` / `"false"` reads as the boolean it
 * names (a flow's `{{trigger.data.status == 'success'}}` arrives as text);
 * anything else is refused — never read as "passed".
 */
export function readPostedEvidence(
  raw: unknown
): Record<string, { passed: boolean; detail?: string }> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, { passed: boolean; detail?: string }> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.trim() || !value || typeof value !== "object") return null;
    const v = value as { passed?: unknown; detail?: unknown };
    const passed =
      v.passed === true || v.passed === "true"
        ? true
        : v.passed === false || v.passed === "false"
          ? false
          : null;
    if (passed === null) return null;
    out[key] = {
      passed,
      ...(typeof v.detail === "string" && v.detail ? { detail: v.detail } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}
