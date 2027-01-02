/**
 * The payload (`data`) of each catalogued event type, as the doors write it
 * today: read from the emit sites, not designed. A key a door only sometimes
 * sets is optional; a door that spreads more than it names is a loose object.
 *
 * These are DESCRIPTIONS until plan step P2b: nothing parses an emit against
 * them yet. A type whose payload could not be read precisely uses
 * `UnreadPayload` and carries a `TODO(E-wave …)` on its catalog entry, naming
 * the wave that moves its door to the outbox and owes its schema.
 */

// `zod/v4`, not `zod`: this package admits zod 3.25 or 4 (its `dependencies` range),
// and `z.looseObject` / `z.toJSONSchema` exist only in the v4 API, which 3.25
// ships under this sub-path.
import { z } from "zod/v4";

import { BLOCK_LIFT_CAUSES } from "../blocked/blocked.js";

/** An id-like string. Ids are not validated: these describe, they do not refuse. */
const id = z.string();
const lifecycleCategory = z.enum(["open", "active", "paused", "done", "lost"]);

/** The payload of a type whose doors were not read precisely yet (see header). */
export const UnreadPayload = z.looseObject({});

/** A type whose doors send no `data` today. */
export const EmptyPayload = z.object({});

// ── Entities ────────────────────────────────────────────────────────────────

/**
 * Where a connection sync's write came from (`data.sync` on every fact a sync
 * write owes): the connection, the kind it mirrors, the run, and the record as
 * its external link names it (`externalProvider` + `externalId`; absent on an
 * edge). `match` on a record merged into one already in the pod: found by its
 * own external link, or by a strong identity (an email, a phone). One chain
 * per imported item: the item's record, then what was extracted from it.
 */
export const SyncWriteSource = z.looseObject({
  connectionId: id,
  kind: z.string(),
  runId: id.nullable(),
  externalId: z.string().optional(),
  externalProvider: z.string().optional(),
  match: z.enum(["link", "identity"]).optional(),
  /**
   * Set when the entity was EXTRACTED from an item (an event's attendee, a
   * thread's correspondent): that item, as its record's link names it. Absent
   * = the write is the item's own record, whose fact's id heads the chain.
   */
  extractedFrom: z
    .looseObject({ externalProvider: z.string(), externalId: z.string() })
    .optional(),
  /**
   * The item's chain: its own record's fact id (an extraction, or an edge: its
   * source entity's chain). Null while the item has no record in the pod.
   */
  chainId: id.nullable().optional(),
});

export const EntityCreatedPayload = z.looseObject({
  profileSlug: z.string().optional(),
  title: z.string().optional(),
  /**
   * `capture` or `import` from the capture doors; a connection sync's
   * provider (`google`) on its writes; absent elsewhere.
   */
  source: z.string().optional(),
  /** The property keys an automation step wrote. */
  createdProperties: z.array(z.string()).optional(),
  /** A connection sync's write: where it came from. */
  sync: SyncWriteSource.optional(),
});

/**
 * A record a connection sync brought in matched an entity already in the pod
 * and was merged into it: its external link and identity signals, no field
 * changed (a refresh that writes is `entity.update.completed`).
 */
export const EntitySyncMatchedPayload = z.looseObject({
  profileSlug: z.string(),
  /** The connection's provider (`google`). */
  source: z.string(),
  sync: SyncWriteSource,
});

/**
 * Loose on purpose: the entity door spreads each changed property under its
 * own slug, plus `changed.<key>: true` and `previous.<key>` (the value before).
 */
export const EntityUpdatedPayload = z.looseObject({
  profileSlug: z.string().optional(),
  changedKeys: z.array(z.string()).optional(),
  homeWorkspaceId: z.string().nullable().optional(),
  /** `entity.merge` / `entity.unmerge`, or a revert's reason. */
  reason: z.string().optional(),
  loserId: id.optional(),
  /** A role changed on the entity (the facet doors refresh their entity). */
  facetChange: z.boolean().optional(),
  facetAction: z.string().optional(),
  facetId: id.optional(),
  entityTitle: z.string().optional(),
  /** The property keys an automation step wrote. */
  updatedProperties: z.array(z.string()).optional(),
  titleChanged: z.boolean().optional(),
  /** A connection sync's refresh: where it came from. */
  sync: SyncWriteSource.optional(),
});

export const EntityDeletedPayload = z.looseObject({
  profileSlug: z.string().optional(),
  permanent: z.boolean().optional(),
  reason: z.string().optional(),
  winnerId: id.optional(),
});

export const EntityRestoredPayload = z.looseObject({
  profileSlug: z.string().optional(),
  reason: z.string().optional(),
  winnerId: id.optional(),
});

/** A role attached, updated or detached (`oweFacetFacts`). */
export const EntityFacetPayload = z.looseObject({
  entityId: id.optional(),
  facetId: id.optional(),
  profileSlug: z.string().optional(),
  status: z.string().optional(),
  changedKeys: z.array(z.string()).optional(),
  batchId: id.optional(),
  entityTitle: z.string().optional(),
  contextEntityTitle: z.string().optional(),
  reason: z.string().optional(),
});

// ── Status moves (the one transition shape, `TransitionBase`) ──────────────

const transitionBase = {
  transitionId: id,
  subjectType: z.string(),
  subjectId: id,
  property: z.string(),
  from: z.string().nullable(),
  to: z.string(),
  fromCategory: lifecycleCategory.nullable(),
  category: lifecycleCategory,
  actorKind: z.enum(["human", "agent", "system"]),
  actorClass: z.enum(["human", "agent", "app", "system"]),
  appId: id.nullable(),
  userId: id,
  agentUserId: id.nullable(),
  sessionId: id.nullable(),
  reason: z.string().nullable(),
  staleExpected: z.boolean(),
  proposalId: id.nullable(),
  approvedBy: id.nullable().optional(),
  workspaceId: id.nullable(),
  occurredAt: z.string(),
  recordedAt: z.string(),
  backdated: z.boolean(),
  /** The pause's reason when the move paused (`RecordedHold`). */
  hold: z.looseObject({}).nullable(),
  wait: z.looseObject({}).optional(),
  cause: z.looseObject({}).optional(),
};

export const EntityTransitionPayload = z.looseObject({
  ...transitionBase,
  entityId: id,
  profileSlug: z.string().nullable(),
  role: z.string().nullable(),
  facetId: id.nullable(),
  /** The kind or role whose lifecycle moved (`role ?? profileSlug`). */
  lifecycleProfile: z.string().nullable(),
});

export const WorkUnitTransitionPayload = z.looseObject({
  ...transitionBase,
  projectId: id.nullable(),
  trackId: id.nullable(),
});

export const RunTransitionPayload = z.looseObject({
  ...transitionBase,
  playbookId: id,
  projectId: id.nullable(),
  trackId: id.nullable(),
  stopReason: z.string().nullable(),
});

export const ProposalTransitionPayload = z.looseObject({
  ...transitionBase,
  proposalType: z.string(),
  targetType: z.string(),
  targetId: id,
  section: z.object({ documentId: id, sectionIds: z.array(id) }).nullable(),
});

export const SlotTransitionPayload = z.looseObject({
  ...transitionBase,
  slotKey: z.string(),
  projectId: id.nullable(),
  trackId: id.nullable(),
});

/** A link's state moved: released or voided (links plan L3). */
export const LinkTransitionPayload = z.looseObject({
  ...transitionBase,
  linkType: z.string(),
  fromType: z.string(),
  fromId: id,
  toType: z.string(),
  toId: id,
  replacedBy: id.nullable(),
});

/** The status watcher's signal (`services/status/watcher.ts` `raise`). */
export const StatusSignalPayload = z.looseObject({
  /** stuck | late | approaching | hold_review_due | quiet | a dev signal. */
  signal: z.string(),
  subjectType: z.string(),
  subjectId: id,
  facetId: id.nullable().optional(),
  role: z.string().nullable().optional(),
  lifecycleProfile: z.string().nullable().optional(),
  profileSlug: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  ownerId: id.nullable().optional(),
  projectId: id.nullable().optional(),
  trackId: id.nullable().optional(),
  beganAt: z.string().optional(),
  headline: z.string().optional(),
  detail: z.string().optional(),
});

/** A record's declared date came (`services/date-reached/run-date-reached.ts`). */
export const DateReachedPayload = z.looseObject({
  profileSlug: z.string(),
  /** The date property's slug. */
  field: z.string(),
  /** Its declared temporal role: at | start | end. */
  role: z.string(),
  /** The value as the record holds it (a day, or an instant). */
  date: z.string(),
});

// ── Focus sessions and goals ────────────────────────────────────────────────

export const StageChangedPayload = z.looseObject({
  sessionId: id.optional(),
  trackId: id.optional(),
  projectId: id.optional(),
  subjectId: id.nullable().optional(),
  playbookId: id.nullable().optional(),
  fromStage: z.string().nullable().optional(),
  toStage: z.string().nullable().optional(),
  workspaceId: id.nullable().optional(),
  userId: id.optional(),
});

export const SessionClosedPayload = z.looseObject({
  sessionId: id,
  workspaceId: id.nullable(),
  projectId: id.nullable(),
  userId: id,
  subjectId: id.nullable(),
  playbookId: id.nullable(),
  origin: z.string().nullable(),
  goal: z.string().nullable(),
  status: z.string(),
  summary: z.string().optional(),
  verdict: z.unknown(),
  closedNotDone: z.unknown().optional(),
  /** How it ended, in the people's words (`sessionClosedAs`). */
  closedAs: z.string(),
  /** It followed a playbook it was attached to after its start. */
  attached: z.boolean(),
});

export const SlotAnsweredPayload = z.looseObject({
  sessionId: id,
  expectedLabel: z.string(),
  kind: z.string().nullable().optional(),
  handedBack: z.boolean(),
  messageId: id.nullable().optional(),
  answeredBy: id.nullable().optional(),
  answeredAt: z.string().nullable().optional(),
  /** The typed answer (already redacted), null for free text. */
  value: z.unknown(),
  askSnapshot: z.unknown(),
  via: z.string().optional(),
  relayedBy: id.optional(),
  confirmedAt: z.string().optional(),
  decisionId: id.optional(),
  unblocksTarget: z.unknown().optional(),
});

export const SlotAttestedPayload = z.looseObject({
  sessionId: id,
  expectedLabel: z.string(),
  kind: z.string().nullable().optional(),
  blockedReason: z.string().nullable(),
  askMode: z.string().nullable(),
  attestedBy: id,
  attestedAt: z.string(),
  unblocksTarget: z.unknown().optional(),
});

/**
 * `focus_session.update.completed`: a session's fields edited. An undo of an
 * edit OWES it (`changedKeys`, `reason`, `proposalId`); the two doors of an
 * ordinary edit only log it, through `auditLog`: the person's own edit
 * (`recordSessionEdited`, `session-edited-event.ts`) and an agent's
 * own-session bookkeeping receipt (`recordSessionBookkeepingReceipt`,
 * `utils/session-bookkeeping-receipt.ts`, with the verdict that let it
 * through). Field NAMES only, never values: the row holds them.
 */
export const SessionUpdatedPayload = z.looseObject({
  fields: z.array(z.string()).optional(),
  autoApproved: z.looseObject({}).optional(),
  changedKeys: z.array(z.string()).optional(),
  reason: z.string().optional(),
  proposalId: id.optional(),
});

/** An act outside the pod: a message sent, a provider called (`recordExternalAction`). */
export const ExternalActPayload = z.looseObject({
  /** What it targeted: a thread, a provider and path, a tool. */
  target: z.string(),
  status: z.enum(["sent", "failed"]),
  userId: z.string(),
  workspaceId: id.optional(),
});

/** `focus_session.slot_asked`: an ask posed on a slot (`slotAskedEventData`). */
export const SlotAskedPayload = z.looseObject({
  sessionId: id,
  expectedLabel: z.string(),
  slotKey: z.string().optional(),
  kind: z.string().nullable().optional(),
  blockedReason: z.string().nullable(),
  why: z.string().nullable(),
  ask: z.unknown(),
  askFingerprint: z.string().nullable(),
  askedByAgentUserId: id.nullable(),
  /** The key the agent asked through (an agent can hold several). */
  askedByApiKeyId: id.optional(),
  decisionId: id.optional(),
  /** New words on a question already open: not a new question (day cap). */
  repose: z.literal(true).optional(),
});

/** `focus_session.question_withdrawn`: an agent took its question back. */
export const QuestionWithdrawnPayload = z.looseObject({
  sessionId: id,
  expectedLabel: z.string().nullable(),
  questionId: id.nullable(),
  withdrawnBy: id,
  note: z.string(),
  handedBack: z.boolean(),
  withdrawnAt: z.string(),
});

/** `focus_session.slot_handed_back`: the person said "Not mine". */
export const SlotHandedBackPayload = z.looseObject({
  sessionId: id,
  expectedLabel: z.string(),
  kind: z.string().nullable().optional(),
  blockedReason: z.string().nullable(),
  askMode: z.string().nullable(),
  askedBy: z.string().nullable(),
  handedBackBy: id,
  handedBackAt: z.string(),
  /** Rows logged before W-a only: the fact is owed before its room line. */
  messageId: id.nullable().optional(),
});

/**
 * `focus_session.agent_handed`: the session was handed to an agent, through
 * the one append door of its agent list (`attachSessionAgent`): put on it,
 * or handed again in another role (`rehanded`).
 */
export const AgentHandedPayload = z.looseObject({
  sessionId: id,
  agentUserId: id,
  /** The role it was handed in, when the hand named one. */
  role: z.string().nullable(),
  rehanded: z.boolean(),
  /** The hand-off proposal being applied, when one is. */
  viaProposalId: id.nullable(),
  handedAt: z.string(),
});

/**
 * `focus_session.run_ended`: a worker's run on the session said how it ended
 * (`reportRunnerState`, `X-Synap-Run-Verdict` / `X-Synap-Run-Exit`). The
 * reason is the run's own words, bounded and redacted; never a header, a
 * key or a token.
 */
export const RunEndedPayload = z.looseObject({
  sessionId: id,
  agentUserId: id.nullable(),
  verdict: z.string().nullable(),
  reason: z.string().nullable(),
  exitCode: z.string().nullable(),
  launchedBy: z.string().nullable(),
  /** The session still owes its person a slot (an open ask), as it ended. */
  personAskOpen: z.boolean(),
  endedAt: z.string(),
});

/**
 * `focus_session.needs_you_raised`: an agent handed the session's person
 * something. The slots named by `labels` are re-read when the push is made.
 */
export const NeedsYouRaisedPayload = z.looseObject({
  sessionId: id,
  reason: z.enum(["slots", "question", "relay", "back"]),
  labels: z.array(z.string()),
  byAgent: z.boolean(),
  agentUserId: id.nullable(),
  recipientUserId: id,
  /** A room question: its room and its words, clipped. */
  channelId: id.optional(),
  text: z.string().optional(),
});

/**
 * `focus_session.blocked`: something stopped the session (THE blocked fact,
 * `session-blocks.ts`): what, why, the fix and who can lift it. A reason
 * written as words is redacted; never a token.
 */
export const SessionBlockedPayload = z.looseObject({
  sessionId: id,
  blockId: id,
  /** A `BLOCKED_WHATS` word. */
  what: z.string(),
  why: z.union([
    z.object({ code: z.string() }),
    z.object({ reason: z.string() }),
  ]),
  fix: z
    .object({
      door: z.string(),
      label: z.string(),
      ref: z.string().optional(),
    })
    .nullable(),
  /** A `BLOCK_LIFTERS` word. */
  liftedBy: z.string(),
  agentUserId: id.nullable(),
  openedAt: z.string(),
});

/** `focus_session.block_lifted`: a block stopped holding, and how. */
export const SessionBlockLiftedPayload = z.looseObject({
  sessionId: id,
  blockId: id,
  cause: z.enum(BLOCK_LIFT_CAUSES),
  liftedAt: z.string(),
});

/** `access_request.decided`: a person allowed or dismissed an access request. */
export const AccessRequestDecidedPayload = z.looseObject({
  requestId: id,
  status: z.enum(["allowed", "dismissed"]),
  decidedByUserId: id,
});

/**
 * `automation.conversation_left_out`: it read less, a message did not start it,
 * the message named no conversation, it read fewer records because not
 * everybody who reads the run may read them, or a record did not start it
 * because it reads the whole pod and not everybody there reads that record. Its person's own event, in no
 * space.
 */
export const AutomationConversationLeftOutPayload = z.looseObject({
  what: z.enum(["read", "start", "unnamed", "records", "record_start"]),
  inSpace: z.boolean(),
});

/** `automation.turned_off`: the pod moved it to `error`; why, as its author reads it. */
export const AutomationTurnedOffPayload = z.looseObject({
  errorMessage: z.string(),
});

/** `automation_run.subject_refused`: a run was skipped, its thing cannot be used in its space. */
export const AutomationRunSubjectRefusedPayload = z.looseObject({
  automationId: id,
  reason: z.string(),
});

export const RelayCorrectedPayload = z.looseObject({
  sessionId: id,
  expectedLabel: z.string().nullable().optional(),
  questionId: id.nullable().optional(),
  dropped: z.unknown(),
  relayedBy: id.nullable().optional(),
  correctedAt: z.string(),
});

export const PlaybookPromotedPayload = z.looseObject({
  sessionId: id,
  workspaceId: id.nullable(),
  userId: id,
  playbookId: id,
  playbookName: z.string(),
  reused: z.boolean(),
  renamedFrom: z.string().nullable().optional(),
  goal: z.string().nullable().optional(),
});

export const GrantCapabilityPayload = z.object({
  capabilityKind: z.string(),
  capabilityId: id,
});

export const TrackCreatedPayload = z.object({
  trackId: id,
  projectId: id,
  playbookId: id.nullable(),
  methodVersion: z.unknown(),
});

/**
 * What an undo of a goal's move puts back (`track.move.recorded`): its one
 * reader is the undo (`services/tracks/goal-move-apply.ts`).
 */
export const TrackMoveRecordedPayload = z.object({
  id,
  fromId: id,
  goals: z.array(z.object({ id, name: z.string() })),
  sessions: z.number().int(),
  cuts: z.array(z.looseObject({})),
  mainGoalId: id.nullable(),
});

/**
 * A skill opened to every space, or put back (`skill.reach.recorded`): what
 * moved to the whole pod and the space each came from. Its one reader is
 * `services/capabilities/skill-opened-record.ts`.
 */
const movedRow = z.object({ id, home: id.nullable() });
export const SkillReachRecordedPayload = z.object({
  did: z.enum(["opened", "undone"]),
  skill: movedRow.extend({ scope: z.string().nullable() }),
  /** The spaces that had the skill before. */
  spaces: z.array(id),
  containers: z.array(movedRow),
  tools: z.array(movedRow),
  servers: z.array(movedRow),
  keys: z.array(movedRow),
  /** Everything the capability held then, moved or not. */
  parts: z.array(id),
  siblings: z.array(
    z.object({
      id,
      home: id,
      scope: z.string().nullable(),
      shared: z.boolean(),
    })
  ),
});

export const TrackUpdatedPayload = z.looseObject({
  trackId: id,
  projectId: id.nullable(),
  fromStatus: z.string().optional(),
  toStatus: z.string().optional(),
  verdict: z.unknown().optional(),
  /** `on` when the goal loop was switched on. */
  loop: z.string().optional(),
  /** What a count changed for its owner (`goal-measured.ts`, `markAndTell`). */
  recounted: z.enum(["open", "reached", "turned"]).optional(),
});

/**
 * A playbook's status moved (`playbook.status_changed.completed`): the
 * playbook and the two statuses, nothing of its title or content. Its reader is
 * `builtin:left-playbook-retires-its-starts`.
 */
export const PlaybookStatusChangedPayload = z.object({
  playbookId: id,
  fromStatus: z.string(),
  toStatus: z.string(),
});

// ── Proposals ───────────────────────────────────────────────────────────────

export const ProposalCreatedPayload = z.looseObject({
  proposalStatus: z.literal("created").optional(),
  targetType: z.string().optional(),
  changeType: z.string().optional(),
  correlationId: id.optional(),
});

export const ProposalReviewedPayload = z.object({
  proposalStatus: z.enum(["approved", "rejected"]),
});

// ── Relations and links ─────────────────────────────────────────────────────

export const RelationPayload = z.looseObject({
  relationType: z.string().optional(),
  fromEntityId: id.optional(),
  toEntityId: id.optional(),
  reason: z.string().optional(),
  /** A connection sync's edge: where it came from. */
  sync: SyncWriteSource.optional(),
});

export const LinkPayload = z.object({
  linkType: z.string(),
  fromType: z.string(),
  fromId: id,
  toType: z.string(),
  toId: id,
  /** On a delete: why (`LINK_DELETE_REASONS`, the link door). */
  reason: z.string().optional(),
});

/** A link let go (released) or found never true (voided): who and why. */
export const LinkEndedPayload = LinkPayload.extend({
  reason: z.string(),
  releasedBy: z.string(),
  /** The link that takes its place, when one does. */
  replacedBy: id.optional(),
});

// ── Documents, views, workspaces ────────────────────────────────────────────

export const DocumentChangedPayload = z.looseObject({
  id: id.optional(),
  title: z.string().optional(),
});

/**
 * `document.release.completed`: the version row a person marked as a release
 * (or moved the document's release pointer back to). `newRelease` is false
 * when the row was already a release and only the pointer moved.
 */
export const DocumentReleasedPayload = z.looseObject({
  id: id,
  title: z.string().optional(),
  versionId: id,
  releaseNumber: z.number().int().positive(),
  label: z.string().nullable(),
  releasedBy: z.string(),
  newRelease: z.boolean(),
});

export const ViewPayload = z.looseObject({
  id: id,
  type: z.string().optional(),
  name: z.string().optional(),
});

export const WorkspaceCreatedPayload = z.looseObject({
  id: id.optional(),
  packageSlug: z.string().optional(),
  createdBy: z.string().optional(),
});

// ── Capture, import, feeds ──────────────────────────────────────────────────

export const CaptureCompletePayload = z.object({
  workspaceId: id.optional(),
  entityIds: z.array(id),
  profileSlugs: z.array(z.string()),
  entityCount: z.number(),
  linkedCount: z.number(),
});

export const HydrationImportedPayload = z.object({
  entitiesByProfile: z.record(z.string(), z.unknown()),
  sourcesSummary: z.unknown(),
  propertiesCreated: z.unknown(),
  totalCreated: z.number(),
  totalMatched: z.number(),
});

export const FeedExtractPayload = z.object({
  subscriptionId: id,
  feedId: id,
  itemsReceived: z.number(),
  itemsDeduped: z.number(),
  itemsClassified: z.number(),
  itemsCreated: z.number(),
  itemsFiltered: z.number(),
  durationMs: z.number(),
});

export const FeedNewItemPayload = z.object({
  entityId: id,
  feedId: id,
  subscriptionId: id,
  feedArchetype: z.string().optional(),
  feedType: z.string().optional(),
  relevanceScore: z.number(),
  title: z.string(),
  url: z.string().optional(),
  topics: z.array(z.string()),
});

// ── Connectors and messaging ────────────────────────────────────────────────

const syncCounts = z.looseObject({
  fetched: z.number().optional(),
  created: z.number().optional(),
  merged: z.number().optional(),
  skipped: z.number().optional(),
});

export const ConnectorSyncCompletePayload = z.looseObject({
  provider: z.string(),
  connectionId: id.optional(),
  syncStatus: z.enum(["success", "error"]),
  /** The phase each kind ended in. */
  kinds: z.record(z.string(), z.string()).optional(),
  failures: z.record(z.string(), z.unknown()).optional(),
  counts: syncCounts.optional(),
  proposalIds: z.array(id).optional(),
});

export const ConnectionSyncProgressPayload = z.object({
  provider: z.string(),
  kind: z.string(),
  phase: z.string().optional(),
  counts: syncCounts.optional(),
  proposalId: id.optional(),
  error: z.unknown().optional(),
  failure: z.unknown().optional(),
});

export const ExternalMessageReceivedPayload = z.object({
  entityId: id.nullable().optional(),
  channelId: id,
  provider: z.string(),
  threadId: z.string().optional(),
  messageId: id,
  participantName: z.string().optional(),
  isReply: z.boolean().optional(),
  repliesToMessageId: id.optional(),
  lastOutboundAt: z.string().optional(),
  messagePreview: z.string().optional(),
  /** The text, cut at 4000 characters. */
  content: z.string().optional(),
  attachments: z
    .array(z.object({ type: z.string(), url: z.string().optional() }))
    .optional(),
});

export const ExternalMessageSentPayload = z.object({
  entityId: id.nullable().optional(),
  channelId: id,
  provider: z.string(),
  messageId: id,
  externalMessageId: z.string().nullable().optional(),
  threadId: z.string().optional(),
  proposalId: id.nullable().optional(),
  /** The first message of a conversation. */
  first: z.boolean(),
  /** `pod`: sent through the pod; `provider`: seen on the provider's side. */
  source: z.enum(["pod", "provider"]),
  messagePreview: z.string().optional(),
  content: z.string().optional(),
});

export const ChannelMessageCreatedPayload = z.object({
  channelId: id,
  messageRole: z.string(),
  // In a record's shared room only: the record, by id and kind, never words.
  entityId: id.optional(),
  profileSlug: z.string().optional(),
  entityWorkspaceId: id.nullable().optional(),
  sessionInCharge: z.boolean().optional(),
  /** Sent through the line door (⌘K). */
  fromLine: z.boolean().optional(),
  /** A line only: it was sent as the answer to the open question. */
  answersQuestion: z.boolean().optional(),
});

export const ChannelMessageChangedPayload = z.object({
  channelId: id,
});

/** `message.received` / `message.sent` (`oweMessageEvent`, delivery "log"). */
export const MessageFactPayload = z.looseObject({
  channelId: id,
  messageId: id,
  entityId: id.optional(),
});

export const MessagingAccountPayload = z.object({
  provider: z.string(),
  externalId: z.string().optional(),
  displayName: z.string().nullable().optional(),
  status: z.string().optional(),
});

/**
 * `external_webhook.received`: a stored inbound delivery fanned out by the
 * outbox (`events/inbound-delivery.ts`, a payload BUILDER, not a literal emit).
 * The matcher's webhook branch reads it.
 */
export const ExternalWebhookReceivedPayload = z.object({
  /** The source subscription; null for a delivery stored with none. */
  subscriptionId: id.nullable(),
  /** What the outside service sent, as received. */
  payload: z.unknown(),
  event: z.string().optional(),
  deliveryId: z.string().optional(),
  /** The stored delivery (`inbound_deliveries.id`). */
  inboundDeliveryId: id,
});

/** An agent's standing rules were sent to it (`delivery-record.ts`). */
export const StandingSentPayload = z.looseObject({
  agentUserId: id,
  channel: z.string(),
  /** The version of the whole block sent. */
  version: z.string(),
  sessionId: id.nullable(),
  rules: z.array(
    z.looseObject({ skillId: id, revision: z.number().nullable() })
  ),
});

/** An MCP server was turned on or off (`mcpServers.setApproved`). */
export const McpServerSwitchedPayload = z.looseObject({
  approved: z.boolean(),
  /** The host whoever turned it on stands behind for its key. */
  standsBehind: z.string().optional(),
});

/** A public link was handed back to be copied again (`public-link.ts`). */
export const SharingLinkCopiedPayload = z.looseObject({
  shareId: id,
  resourceType: z.string(),
  resourceId: id,
});

/** A stored skill's body was loaded (`delivery-record.ts`). */
export const SkillLoadedPayload = z.looseObject({
  skillId: id,
  revision: z.number(),
  agentUserId: id.nullable(),
  channel: z.string(),
  sessionId: id.nullable(),
});

/**
 * The history row of a Wait change (`wait.created` ... `wait.superseded`),
 * owed by the Wait door in the same transaction as the row
 * (`database/src/services/waits/waits-service.ts`, `WAIT_FACT_DOOR`).
 */
export const WaitChangedPayload = z.looseObject({
  waitId: id,
  /** What waits (a status subject) and the part of it, when one. */
  subjectType: z.string(),
  subjectId: id,
  subjectPart: z.string().nullable(),
  untilRef: z.string(),
  untilTo: z.string().nullable(),
  state: z.enum(["waiting", "fired", "lapsed", "cancelled", "superseded"]),
  outcomeCode: z.string().nullable(),
  /** The recorded fact that ended it, when one did. */
  settledEventId: id.nullable(),
  /** The door that made it (`hold`, `ask`, `link`...). */
  origin: z.string(),
  /** The move or run that made it. */
  cause: z.unknown().optional(),
});

/**
 * A run's code pass (`code.pass_minted`, `subjectType: "focus_session"`;
 * `services/github/github-pass.ts`, design 2763e190 G2b): which run got a
 * token, for which repositories and permissions, until when. Never the token.
 */
export const CodePassMintedPayload = z.looseObject({
  agentUserId: id.nullable(),
  /** The run's process (`<host>:<pid>:<launchedAtMs>`). */
  process: z.string(),
  epoch: z.number().int(),
  /** The code host the token is for (`github.com`). */
  host: z.string(),
  /** The repositories on that host, as the Control Plane scoped the token. */
  repos: z.array(z.string()),
  permissions: z.record(z.string(), z.string()),
  expiresAt: z.string(),
});

/**
 * An app's lifecycle line (`app.request.completed`, `app.approve.completed`,
 * `subjectType: "app"`, `appId` = its public id; `services/app-access-ask.ts`,
 * `routers/proposals/executors/app.ts`).
 */
export const AppLifecyclePayload = z.looseObject({
  name: z.string().optional(),
  publicId: z.string().optional(),
  proposalId: id.optional(),
  /** What the app asked for, per grant. */
  requests: z.unknown().optional(),
  /** What the person approved (an approval). */
  access: z.unknown().optional(),
  /** `add` when the request adds to an app that is already connected. */
  mode: z.string().optional(),
  /** What raised the request (an access ask). */
  via: z.string().optional(),
  rederivedKeys: z.unknown().optional(),
});

export const InboxItemAnalyzedPayload = z.object({
  requestId: id,
  analysis: z.unknown(),
});

// ── Commands, notifications, intelligence ───────────────────────────────────

export const CommandExecutedPayload = z.object({
  command: z.string(),
  workingDir: z.string().optional(),
  exitCode: z.number().nullable().optional(),
  reason: z.string().optional(),
  /** The first 500 characters of the output, secrets redacted. */
  stdoutPreview: z.string().optional(),
  approvedExecution: z.boolean().optional(),
});

export const NotificationCreatedPayload = z.object({
  notificationId: id,
  notificationType: z.string(),
  category: z.string(),
});

export const ProactivePostPayload = z.object({
  proactiveType: z.string(),
  workspaceId: id.nullable().optional(),
  messageId: id.nullable().optional(),
});

// ── Observations (the observation door: `dev.*`, `ci.*`) ────────────────────

/**
 * What every observation's `data` carries beside its producer's own keys (an
 * open family: each type its own payload, e.g. the dev-loop contract of
 * `events/dev-loop.ts`): the subject as the producer named it, when the pod
 * heard it (only when the producer said when it happened), the space it was
 * recorded in, and the session(s) the pod resolved it to.
 */
export const ObservationPayload = z.looseObject({
  subjectRef: z.string(),
  ingestedAt: z.string().optional(),
  workspaceId: id.optional(),
  sessionId: id.optional(),
  sessionIds: z.array(id).optional(),
});
