/**
 * Event Types — the FACT CATALOG: every event type the pod emits or logs.
 *
 * OperationalEventTypes defines every event string that:
 *   1. an owed fact's delivery fans out (to webhooks, rules and the "automation-trigger-match" queue)
 *   2. Automation trigger configs can reference in their eventPattern field
 *   3. IS agents can query via GET /api/hub/events?types[]=...
 *   4. the doors only LOG (`auditLog`, `recordLogOnly`, a repository append): those
 *      entries carry `reach: "log"` and live in `logged-event-types.ts`.
 *
 * Each entry says what it is about (`subject`), what it carries (`payload`, a
 * zod schema in `@synap-core/types/fact-catalog`), who produces it
 * (`source`), whether it is a fact or a refresh hint (`class`), where it goes
 * today (`reach`) and whether a Wait may key on it (`waitable`) — durable
 * events plan, lane E3 (decision 04c6d6df). TYPES ONLY: no door validates
 * against them yet (plan step P2b, after the outbox).
 *
 * COMPLETE BY CONSTRUCTION: the tripwire
 * `packages/api/src/__tripwires__/emitted-types-catalogued.test.ts` scans every emit and log
 * door for the type it writes and fails on one missing here.
 *
 * Pattern: {singular-domain}.{action}.{modifier}
 *   entity.create.completed   ← entity created (`oweEvent`: subjectType "entity", action "create")
 *   capture.complete.completed ← quick capture pipeline finished
 *
 * Note: GeneratedEventTypes (in generator.ts) uses a different pattern
 * ({plural-table}.{action}.{validated}) for schema-level documentation and
 * admin introspection. Those strings are NOT what automation triggers match.
 */

import * as P from "@synap-core/types/fact-catalog";
import {
  factPayloadJsonSchema,
  filterKeysOf,
  type FactClass,
  type FactPayloadSchema,
  type FactReach,
  type FactSource,
  type FactSubject,
} from "@synap-core/types/fact-catalog";
import { LoggedEventTypes } from "./logged-event-types.js";

// ============================================================================
// SYSTEM EVENTS (cross-cutting operations)
// ============================================================================

/**
 * System Event Types
 *
 * Events for system-wide operations that don't map to specific tables.
 * Following pattern: {domain}.{action}.{modifier}
 */
export const SystemEventTypes = {
  // Webhook delivery - triggered after any event
  WEBHOOK_DELIVERY: "webhooks.deliver.requested",
} as const;

export type SystemEventType =
  (typeof SystemEventTypes)[keyof typeof SystemEventTypes];

// ============================================================================
// OPERATIONAL EVENTS (cross-domain pipeline events)
// ============================================================================

/**
 * Metadata carried by every event catalog entry.
 * Used by automation trigger pickers in the frontend, the AI's catalog read
 * and the reference docs.
 */
export interface EventDefinition {
  type: string; // the dot-separated event type used in automation triggers
  /**
   * Alias of `type`, injected by getEventCatalog(). The trigger pickers key off
   * `value` (not `type`) — serving both keeps ONE consistent field across the
   * frontend consumers. Kept optional so the const literals below still satisfy
   * this interface without repeating the string.
   */
  value?: string;
  label: string; // human-readable name for pickers
  domain: string; // grouping in the UI picker
  description: string; // one-line description for picker tooltips
  /**
   * Data keys callers may pass for trigger filtering. Declared by hand on the
   * entries that predate the payload schemas (some name a key the matcher
   * handles itself, e.g. `feedMinRelevanceScore`); absent, it is DERIVED from
   * `payload` when served (`filterKeysOf`).
   */
  filterKeys?: string[];
  /** What the event is about: `subjectType`, and what `subjectId` names. */
  subject: FactSubject;
  /** The zod schema of its `data` (`@synap-core/types/fact-catalog`). */
  payload: FactPayloadSchema;
  /** Who produces it: `pod`, `connector:<provider>`, `observation:<ns>`, `satellite:<repo>`. */
  source: FactSource;
  /** A fact, or a projection signal (a refresh hint, never a Wait's condition). */
  class: FactClass;
  /** `fan-out` = reactions and automations receive it today; `log` = logged only. */
  reach: FactReach;
  /**
   * `false` = a `fan-out` type that NEVER reaches the automation matcher:
   * every door emits it with no `workspaceId`, and `automation-trigger-match`
   * (`side-effects.ts`) takes only workspace-scoped events (plus
   * `external_message` and a pod-wide `entity_facet.attach`), or it is an act
   * outside the pod, which no trigger may name. Reactions and
   * webhooks still receive it; a trigger on it would never fire, so no
   * picker offers it. Absent = reaches the matcher. The tripwire
   * `emitted-types-catalogued` derives the set from the emit sites.
   */
  reachesMatcher?: false;
  /**
   * `true` = an outbound webhook receives it ONLY when its subscription
   * LISTS the type: a catch-all subscription (an empty `eventTypes`, legacy
   * rows only) never does (`WEBHOOK_OPT_IN_ONLY_TYPES`, the match rule in
   * `jobs/workers/webhook-worker.ts`). For a type that carries what a person
   * was asked or said, or a Wait's internals (plan decision W7): sending it
   * to an outside URL takes someone opting in to that type. Absent = a
   * catch-all receives it.
   */
  webhookOptIn?: true;
  /**
   * Reserved for event-keyed Waits (Waits plan): the type is a `fact` that
   * reaches the `fan-out`, so a Wait MAY key on it once the event-keyed form
   * exists. Today a Wait keys on a status move, a dev fact, an answer or a
   * proposal (`@synap-core/types/waits`), not on a catalogued event.
   */
  waitable: boolean;
}

/**
 * An entry as the catalog SERVES it (tRPC, the AI read, the docs): the zod
 * payload replaced by its JSON Schema, `value` and `filterKeys` filled in.
 */
export interface ServedEventDefinition extends Omit<
  EventDefinition,
  "payload" | "value" | "filterKeys" | "reachesMatcher"
> {
  value: string;
  filterKeys: string[];
  /** `true` when an automation trigger on it can fire (see `EventDefinition.reachesMatcher`). */
  reachesMatcher: boolean;
  /** JSON Schema of the event's `data`. */
  payloadSchema: Record<string, unknown>;
}

/**
 * The EMITTED half of the catalog: every entry that reaches the fan-out
 * (`reach: "fan-out"`), plus the logged-only entries that predate the split
 * and stay authorable (`feed.new_item`). Every type here must be authorable
 * as a trigger: `catalog-parity.tripwire.test.ts` reads this file.
 *
 * Pattern: {domain}.{action}.{modifier}
 */
const EmittedEventTypes = {
  // ── Entity lifecycle ─────────────────────────────────────────────────────
  ENTITY_CREATED: {
    type: "entity.create.completed",
    label: "Entity created",
    domain: "Entity",
    description: "Fires after any entity is successfully created.",
    filterKeys: ["profileSlug"],
    subject: { type: "entity", id: "the entity" },
    payload: P.EntityCreatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  ENTITY_UPDATED: {
    type: "entity.update.completed",
    label: "Entity updated",
    domain: "Entity",
    description: "Fires after any entity field or property is updated.",
    filterKeys: [
      "profileSlug",
      "changedKeys",
      "changed.<fieldName>",
      // The value BEFORE the update (null when the key was absent) — lets a
      // rule say "status changed FROM x". Emitted flat by entities/mutate.ts.
      "previous.<fieldName>",
      "<fieldName>",
    ],
    subject: { type: "entity", id: "the entity" },
    payload: P.EntityUpdatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  ENTITY_TRANSITIONED: {
    type: "entity.transition.completed",
    label: "Status changed",
    domain: "Entity",
    description:
      "Fires when a thing's lifecycle status moves (the kind's own, or a role's), through the one moveStatus door.",
    filterKeys: [
      // The kind or role whose lifecycle moved (`role ?? profileSlug`) — what
      // a rule's subject filters on; `profileSlug` is the entity's kind even
      // for a role's move.
      "lifecycleProfile",
      "profileSlug",
      "role",
      "property",
      "from",
      "to",
      "fromCategory",
      "category",
      "actorKind",
    ],
    subject: {
      type: "entity",
      id: "the entity (a role's move: the entity that holds the role)",
    },
    payload: P.EntityTransitionPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // The status watcher noticed something about a thing that stands still,
  // ONCE per episode (raised again only after it clears and recurs). Stored
  // only because a rule triggers on it; goal and project resolved when raised.
  ENTITY_SIGNALED: {
    type: "entity.signal.completed",
    label: "Needs a look",
    domain: "Entity",
    description:
      "Runs once when something is late or nearly due, stuck in one status, gone quiet (no contact), or its pause is due a review.",
    filterKeys: [
      // stuck | late | approaching | hold_review_due | quiet
      "signal",
      "lifecycleProfile",
      "profileSlug",
      "role",
      "status",
      "category",
      "ownerId",
      "projectId",
      "trackId",
    ],
    subject: { type: "entity", id: "the entity" },
    payload: P.StatusSignalPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // A record's declared date (at | start | end) came, ONCE per record, field
  // and value. A due date is `entity.signal` (late, approaching). A date already more than a day past stays quiet.
  ENTITY_DATE_REACHED: {
    type: "entity.date_reached.completed",
    label: "Date arrived",
    domain: "Entity",
    description:
      "Runs once when a record's own date arrives, such as an event's start or end.",
    filterKeys: ["profileSlug", "field", "role", "date"],
    subject: { type: "entity", id: "the entity" },
    payload: P.DateReachedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  ENTITY_DELETED: {
    type: "entity.delete.completed",
    label: "Entity deleted",
    domain: "Entity",
    description: "Fires after an entity is permanently deleted.",
    filterKeys: ["profileSlug"],
    subject: { type: "entity", id: "the entity" },
    payload: P.EntityDeletedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Focus sessions ─────────────────────────────────────────────────────────
  // Emitted as `focus_session.stage_changed` (action="stage_changed") — the
  // automation-trigger matcher receives the `.completed` wire form, so triggers
  // match the trailing-wildcard pattern `focus_session.stage_changed.*`.
  FOCUS_SESSION_STAGE_CHANGED: {
    type: "focus_session.stage_changed.completed",
    label: "Playbook stage changed",
    domain: "Focus sessions",
    description:
      "Fires when a focus session advances to a different playbook stage.",
    filterKeys: ["toStage", "fromStage", "playbookId"],
    subject: { type: "focus_session", id: "the session" },
    payload: P.StageChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // A session's status moved — every writer goes through `setSessionStatus`
  // (@synap/database), which owes this in the same transaction (status-flow
  // W2). The same shape as the entity transition, subject = the session.
  FOCUS_SESSION_TRANSITIONED: {
    type: "focus_session.transition.completed",
    label: "Session status changed",
    domain: "Focus sessions",
    description:
      "Fires when a focus session's status moves (active, paused, stale, closed…).",
    filterKeys: [
      "from",
      "to",
      "fromCategory",
      "category",
      "actorKind",
      "projectId",
      "trackId",
    ],
    subject: { type: "focus_session", id: "the session" },
    payload: P.WorkUnitTransitionPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // The status watcher: a session paused past its hold's review date.
  FOCUS_SESSION_SIGNALED: {
    type: "focus_session.signal.completed",
    label: "Needs a look",
    domain: "Focus sessions",
    description: "Runs once when a paused session is ready to be reviewed.",
    filterKeys: [
      // hold_review_due | pr_green_unmerged | pr_red_idle | main_red_unowned
      "signal",
      "status",
      "category",
      "ownerId",
      "projectId",
      "trackId",
    ],
    subject: { type: "focus_session", id: "the session" },
    payload: P.StatusSignalPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Tracks (a method running inside a project, 0272) ──────────────────────
  // Emitted as `track.stage_changed` (action="stage_changed") by the track's
  // single stage writer (`applyTrackStageAdvance`, services/tracks) — the same
  // shape as the session event above. Narrow "when a track enters stage X"
  // with `triggerConfig.filters` on `toStage` (the matcher's top-level
  // `toStage` field is session-only).
  TRACK_STAGE_CHANGED: {
    type: "track.stage_changed.completed",
    label: "Track stage changed",
    domain: "Tracks",
    description:
      "Fires when a project's track (a method it runs) moves to a different stage.",
    filterKeys: ["toStage", "fromStage", "playbookId", "projectId", "trackId"],
    subject: { type: "track", id: "the goal (track)" },
    payload: P.StageChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // A goal's status moved — `TrackRepository.transitionStatus`, its one
  // compare-and-set, owes this in the same transaction (status-flow W1),
  // beside the `track.update.completed` receipt every track write keeps.
  TRACK_TRANSITIONED: {
    type: "track.transition.completed",
    label: "Goal status changed",
    domain: "Tracks",
    description:
      "Fires when a project's goal (a track) moves status (active, paused, completed…).",
    filterKeys: [
      "from",
      "to",
      "fromCategory",
      "category",
      "actorKind",
      "projectId",
      "trackId",
    ],
    subject: { type: "track", id: "the goal (track)" },
    payload: P.WorkUnitTransitionPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // The status watcher: a goal paused past its hold's review date.
  TRACK_SIGNALED: {
    type: "track.signal.completed",
    label: "Needs a look",
    domain: "Tracks",
    description: "Runs once when a paused goal is ready to be reviewed.",
    filterKeys: [
      "signal",
      "status",
      "category",
      "ownerId",
      "projectId",
      "trackId",
    ],
    subject: { type: "track", id: "the goal (track)" },
    payload: P.StatusSignalPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Playbook runs ────────────────────────────────────────────────────────
  // A run's status moved — every writer goes through `setRunStatus`
  // (@synap/database), which owes this in the same transaction. The one
  // transition shape, subject = the run; `stopReason` says why
  // a run that stopped early stopped.
  PLAYBOOK_RUN_TRANSITIONED: {
    type: "playbook_run.transition.completed",
    label: "Run status changed",
    domain: "Playbook runs",
    description:
      "Fires when a playbook run's status moves (running, waiting on you, completed, failed…).",
    filterKeys: [
      "from",
      "to",
      "fromCategory",
      "category",
      "actorKind",
      "playbookId",
      "stopReason",
      "projectId",
      "trackId",
    ],
    subject: { type: "playbook_run", id: "the run" },
    payload: P.RunTransitionPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Owed slots (a session's declared outputs and asks) ────────────────── A
  // slot's DERIVED status moved (owed, pending, answered, done, retired): the
  // slot doors owe this when it changes. Subject id `<session id>/<slot key>`.
  // The wake of an answered slot stays `focus_session.slot_answered`.
  SLOT_TRANSITIONED: {
    type: "slot.transition.completed",
    label: "Ask or output changed",
    domain: "Focus sessions",
    description:
      "Fires when a session's ask or declared output changes state (owed by you, answered, done, retired).",
    filterKeys: [
      "from",
      "to",
      "fromCategory",
      "category",
      "actorKind",
      "slotKey",
      "projectId",
      "trackId",
    ],
    subject: { type: "slot", id: "`<session id>/<slot key>`" },
    payload: P.SlotTransitionPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // A LINK's state moved (links plan L3, the seventh subject): the link door
  // owes this when it releases or voids a link of a type reactions use
  // (`blocked_by`, `replaces`, `assigned_to`, `serves`). Subject: the row.
  LINK_TRANSITIONED: {
    type: "link.transition.completed",
    label: "Link released or voided",
    domain: "Links",
    description:
      "Fires when a dependency, a replacement, an assignment or a goal link stops holding (released, or voided as a mistake).",
    filterKeys: [
      "from",
      "to",
      "fromCategory",
      "category",
      "actorKind",
      "linkType",
      "fromType",
      "toType",
    ],
    subject: { type: "link", id: "the `links` row (the edge)" },
    payload: P.LinkTransitionPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Proposal governance ──────────────────────────────────────────────────
  PROPOSAL_CREATED: {
    type: "proposal.created.completed",
    label: "Proposal created",
    domain: "Proposals",
    description: "A new AI proposal is pending review.",
    filterKeys: ["proposalStatus", "targetType", "changeType"],
    subject: { type: "proposal", id: "the proposal" },
    payload: P.ProposalCreatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  PROPOSAL_APPROVED: {
    type: "proposal.approved.completed",
    label: "Proposal approved",
    domain: "Proposals",
    description: "An AI proposal was approved and applied.",
    filterKeys: ["proposalStatus"],
    subject: { type: "proposal", id: "the proposal" },
    payload: P.ProposalReviewedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  PROPOSAL_REJECTED: {
    type: "proposal.rejected.completed",
    label: "Proposal rejected",
    domain: "Proposals",
    description: "An AI proposal was rejected.",
    filterKeys: ["proposalStatus"],
    subject: { type: "proposal", id: "the proposal" },
    payload: P.ProposalReviewedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // A proposal's status moved — `transitionProposal`, its one door, owes this
  // in the same transaction: every move, expiries, withdrawals, failed
  // approvals and revisions included, pod-wide ones too. `proposal.approved` /
  // `.rejected` stay beside it, owed by the same statement for a proposal in
  // a space (E-β2).
  PROPOSAL_TRANSITIONED: {
    type: "proposal.transition.completed",
    label: "Proposal status changed",
    domain: "Proposals",
    description:
      "Fires when a proposal's status moves (approved, rejected, expired, withdrawn, failed…).",
    filterKeys: [
      "from",
      "to",
      "fromCategory",
      "category",
      "actorKind",
      "proposalType",
      "targetType",
    ],
    subject: { type: "proposal", id: "the proposal" },
    payload: P.ProposalTransitionPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Relations ────────────────────────────────────────────────────────────
  RELATION_CREATED: {
    type: "relation.create.completed",
    label: "Relation created",
    domain: "Relations",
    description: "Two entities were linked.",
    filterKeys: ["relationType"],
    subject: { type: "relation", id: "the relation" },
    payload: P.RelationPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  RELATION_DELETED: {
    type: "relation.delete.completed",
    label: "Relation deleted",
    domain: "Relations",
    description: "A relation between entities was removed.",
    filterKeys: ["relationType"],
    subject: { type: "relation", id: "the relation" },
    payload: P.RelationPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Links (THE link write door) ──────────────────────────────────────────
  // Owed by THE link write door (`api/services/links/links-service.ts`, plan
  // "Links keep their history" L2) in the write's transaction, for every link
  // type it writes (`blocked_by`, `replaces`, `serves`, `uses`, `advances`,
  // `attaches`, `produced`, …: filter on `linkType`).
  // data: { linkType, fromType, fromId, toType, toId } (+ `reason` on a
  // release, a void or a delete).
  LINK_CREATED: {
    type: "link.create.completed",
    label: "Link added",
    domain: "Links",
    description:
      "Two things were linked: a unit of work blocked by (or replacing) another, a goal served, a space used, a surface attached.",
    filterKeys: ["linkType", "fromType", "toType"],
    subject: { type: "link", id: "the `links` row (the edge)" },
    payload: P.LinkPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  LINK_DELETED: {
    type: "link.delete.completed",
    label: "Link removed",
    domain: "Links",
    description:
      "A link was deleted, with its reason (a mistake, an undo, a revert, a merge, an uninstall).",
    filterKeys: ["linkType", "fromType", "toType"],
    subject: { type: "link", id: "the `links` row (the edge)" },
    payload: P.LinkPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  LINK_RELEASED: {
    type: "link.release.completed",
    label: "Link released",
    domain: "Links",
    description:
      "A link held and was let go (a dependency dropped, an assignment ended); the link is kept with who, when and why.",
    filterKeys: ["linkType", "fromType", "toType"],
    subject: { type: "link", id: "the `links` row (the edge)" },
    payload: P.LinkEndedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  LINK_VOIDED: {
    type: "link.void.completed",
    label: "Link voided",
    domain: "Links",
    description:
      "A link was made by mistake: kept on record, counted by no reader.",
    filterKeys: ["linkType", "fromType", "toType"],
    subject: { type: "link", id: "the `links` row (the edge)" },
    payload: P.LinkEndedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Documents ────────────────────────────────────────────────────────────
  DOCUMENT_CREATED: {
    type: "document.create.completed",
    label: "Document created",
    domain: "Documents",
    description: "Fires after a document is created.",
    subject: { type: "document", id: "the document" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  DOCUMENT_UPDATED: {
    type: "document.update.completed",
    label: "Document updated",
    domain: "Documents",
    description: "Fires after a document is updated.",
    subject: { type: "document", id: "the document" },
    payload: P.DocumentChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  DOCUMENT_RELEASED: {
    type: "document.release.completed",
    label: "Document version released",
    domain: "Documents",
    description:
      "A person marked a version of a document as a release (release 1, 2, 3…), or moved the document back to an earlier release. The version itself is not changed.",
    subject: { type: "document", id: "the document" },
    payload: P.DocumentReleasedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Quick capture ────────────────────────────────────────────────────────
  CAPTURE_COMPLETE: {
    type: "capture.complete.completed",
    label: "Capture completed",
    domain: "Capture",
    description: "A capture finished processing.",
    filterKeys: ["profileSlugs"],
    subject: { type: "capture", id: "the capture run's own id" },
    payload: P.CaptureCompletePayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Commands ─────────────────────────────────────────────────────────────
  COMMAND_EXECUTED: {
    type: "command.execute.completed",
    label: "Command executed",
    domain: "Commands",
    description: "Fires after a command finishes execution.",
    filterKeys: ["command"],
    subject: {
      type: "command",
      id: "the command run (a fresh id, a UUID, per execution)",
    },
    payload: P.CommandExecutedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Connector sync ───────────────────────────────────────────────────────
  CONNECTOR_SYNC_COMPLETE: {
    type: "connector_sync.complete.completed",
    label: "Connector synced",
    domain: "Connectors",
    description:
      "A connection finished a sync run — once per connection per run. Data: provider, connectionId, syncStatus ('success' | 'error'), kinds (phase per kind), counts {fetched, created, merged, skipped}, proposalIds when the run filed an import for review.",
    filterKeys: ["provider", "syncStatus"],
    subject: {
      type: "connector_sync",
      id: "the connection (a bulk import: its sync run)",
    },
    payload: P.ConnectorSyncCompletePayload,
    source: "connector:*",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Proactive intelligence ───────────────────────────────────────────────
  PROACTIVE_POST: {
    type: "proactive.post.completed",
    label: "Proactive post",
    domain: "Intelligence",
    description: "The proactive AI posted a message into your channel.",
    filterKeys: ["proactiveType"],
    subject: { type: "proactive", id: "the posted message" },
    payload: P.ProactivePostPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },

  // ── Notifications ────────────────────────────────────────────────────────
  NOTIFICATION_CREATED: {
    type: "notification.created.completed",
    label: "Notification created",
    domain: "Notifications",
    description: "A notification was raised.",
    filterKeys: ["notificationType", "category"],
    subject: { type: "notification", id: "the notification" },
    payload: P.NotificationCreatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },

  // ── Channel messages ─────────────────────────────────────────────────────
  CHANNEL_MESSAGE_CREATED: {
    type: "channel_message.created.completed",
    label: "Channel message created",
    domain: "Messaging",
    description: "A new message was posted into a Synap channel.",
    filterKeys: [
      "channelId",
      "messageRole",
      "entityId",
      "profileSlug",
      "entityWorkspaceId",
      "sessionInCharge",
      "fromLine",
      "answersQuestion",
    ],
    subject: { type: "channel_message", id: "the message" },
    payload: P.ChannelMessageCreatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // What someone wrote in a channel: listed subscriptions only (decision
    // 712468b1: a catch-all no longer receives it, deliberately).
    webhookOptIn: true,
    waitable: true,
  },

  // ── Feed items ───────────────────────────────────────────────────────────
  // `reach: "log"`: its one producer (`entity-extract-worker.ts`) owes it
  // with the record, logged only, so no automation receives it (the rule sentence dropped
  // `feed_item` for the same reason, `types/automations/sentence.ts`). Served
  // to no picker until a producer fans it out; `feed.entity_extract` fires.
  FEED_NEW_ITEM: {
    type: "feed.new_item.completed",
    label: "Feed new item",
    domain: "Feed",
    description: "A new item appeared in the intelligence feed.",
    filterKeys: ["feedArchetype", "feedMinRelevanceScore"],
    subject: { type: "feed", id: "the entity made from the item" },
    payload: P.FeedNewItemPayload,
    source: "pod",
    class: "fact",
    reach: "log",
    waitable: false,
  },

  // ── External messaging ───────────────────────────────────────────────────
  // ACTS OUTSIDE THE POD (`recordExternalAction`, api connectors). Families: the
  // first word is the provider, an open set. Webhooks hear them by listing the
  // type; no trigger can name one (`validateEventPattern`), or a rule that sends
  // could answer its own send.
  EXTERNAL_MESSAGE_SEND_RECORDED: {
    type: "*.send.completed",
    label: "Message sent outside",
    domain: "Messaging",
    description:
      "A message left the pod through a connected account: one type per provider, the row's subject type names it.",
    subject: { type: "external_message", id: "the send's correlation id" },
    payload: P.ExternalActPayload,
    source: "connector:*",
    class: "fact",
    reach: "fan-out",
    reachesMatcher: false,
    waitable: false,
  },
  EXTERNAL_CALL_RECORDED: {
    type: "*.action.completed",
    label: "Outside call made",
    domain: "Connectors",
    description:
      "A provider call reached an outside service: one type per way of calling (nango, vault, mcp).",
    subject: { type: "connector", id: "the call's correlation id" },
    payload: P.ExternalActPayload,
    source: "connector:*",
    class: "fact",
    reach: "fan-out",
    reachesMatcher: false,
    waitable: false,
  },
  EXTERNAL_MESSAGE_RECEIVED: {
    type: "external_message.received.completed",
    label: "External message received",
    domain: "Messaging",
    description: "An inbound message arrived on a connected external channel.",
    filterKeys: ["provider", "channelId"],
    subject: {
      type: "external_message",
      id: "the conversation's context object, else the channel",
    },
    payload: P.ExternalMessageReceivedPayload,
    source: "connector:*",
    class: "fact",
    reach: "fan-out",
    // What someone outside wrote to the person: listed subscriptions only
    // (decision 712468b1).
    webhookOptIn: true,
    waitable: true,
  },
  // REMOVED 2026-09-08 — `external_channel.created.completed` had ZERO
  // producers: nothing owes `subjectType: "external_channel"`
  // anywhere in any repo (the channel auto-create in inbound-recorder.ts emits
  // `external_message.received.completed` only). This catalog is what the
  // trigger pickers render, so the entry offered users a trigger that could
  // never fire — an automation built on it installs `active` and stays inert
  // forever, the same silent-never-matches class as an unevaluable filter.
  // Re-add it the moment a producer exists, not before.
  MESSAGING_ACCOUNT_CREATED: {
    type: "messaging_account.created.completed",
    label: "Messaging account connected",
    domain: "Messaging",
    description: "A messaging account was connected.",
    filterKeys: ["provider"],
    subject: { type: "messaging_account", id: "the messaging account" },
    payload: P.MessagingAccountPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  MESSAGING_ACCOUNT_RECONNECTION_REQUIRED: {
    type: "messaging_account.reconnection_required.completed",
    label: "Messaging account needs reconnection",
    domain: "Messaging",
    description: "A messaging account requires reconnection.",
    filterKeys: ["provider"],
    subject: { type: "messaging_account", id: "the messaging account" },
    payload: P.MessagingAccountPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  MESSAGING_ACCOUNT_DISCONNECTED: {
    type: "messaging_account.disconnected.completed",
    label: "Messaging account disconnected",
    domain: "Messaging",
    description: "A messaging account was disconnected.",
    filterKeys: ["provider"],
    subject: { type: "messaging_account", id: "the messaging account" },
    payload: P.MessagingAccountPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Inbox items ──────────────────────────────────────────────────────────
  INBOX_ITEM_ANALYZED: {
    type: "inbox_item.analyzed.completed",
    label: "Inbox item analyzed",
    domain: "Inbox",
    description: "An inbox item was analyzed by the intelligence service.",
    subject: { type: "inbox_item", id: "the inbox item" },
    payload: P.InboxItemAnalyzedPayload,
    source: "satellite:intelligence-service",
    class: "fact",
    reach: "fan-out",
    // Never reaches the matcher: `apps/api/src/webhooks/intelligence.ts` emits it with no workspace.
    reachesMatcher: false,
    waitable: true,
  },

  // ── User / identity ──────────────────────────────────────────────────────
  // KEPT — this one DOES have a producer, contrary to a `packages/`-only grep:
  // it lives in `apps/api/src/webhooks/kratos.ts` (the Kratos `identity.updated`
  // webhook owes `subjectType: "user", action: "updated"`).
  USER_UPDATED: {
    type: "user.updated.completed",
    label: "User updated",
    domain: "Identity",
    description: "A user identity was updated.",
    filterKeys: [],
    subject: { type: "user", id: "the person's identity (Kratos id)" },
    payload: P.EmptyPayload,
    source: "connector:kratos",
    class: "fact",
    reach: "fan-out",
    // Never reaches the matcher: `apps/api/src/webhooks/kratos.ts` emits it with no workspace.
    reachesMatcher: false,
    waitable: false,
  },
  // ════════════════════════════════════════════════════════════════════════
  // Catalogued by lane E3 (fact catalog): types the emit doors already
  // produced with no entry here. Each one reaches the fan-out today.
  // ════════════════════════════════════════════════════════════════════════

  // ── Entities and roles ───────────────────────────────────────────────────
  ENTITY_RESTORED: {
    type: "entity.restore.completed",
    label: "Entity restored",
    domain: "Entity",
    description:
      "Fires when a deleted entity comes back (restored from the bin, or an unmerge).",
    subject: { type: "entity", id: "the entity" },
    payload: P.EntityRestoredPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // A ROLE on an entity (Kind + Facets): `oweFacetFacts`, and the attach announcement.
  ENTITY_FACET_ATTACHED: {
    type: "entity_facet.attach.completed",
    label: "Role attached",
    domain: "Entity",
    description: "A role was attached to a thing (a person became a lead…).",
    subject: { type: "entity_facet", id: "the role (facet row)" },
    payload: P.EntityFacetPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  ENTITY_FACET_UPDATED: {
    type: "entity_facet.update.completed",
    label: "Role updated",
    domain: "Entity",
    description: "A role's fields changed on a thing.",
    subject: { type: "entity_facet", id: "the role (facet row)" },
    payload: P.EntityFacetPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  ENTITY_FACET_DETACHED: {
    type: "entity_facet.detach.completed",
    label: "Role detached",
    domain: "Entity",
    description: "A role was taken off a thing.",
    subject: { type: "entity_facet", id: "the role (facet row)" },
    payload: P.EntityFacetPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Focus sessions (`services/focus-sessions/close-event.ts`,
  //    `lifecycle-events.ts`: one constant per verb) ─────────────────────────
  // An undo owes it (`revert-creations.ts`). An ordinary edit writes the same
  // type through `auditLog`: a log row nobody hears.
  FOCUS_SESSION_UPDATED: {
    type: "focus_session.update.completed",
    label: "Session updated",
    domain: "Focus sessions",
    description:
      "A session's fields changed (title, goal, outputs…). Only an undo of an edit is heard; an ordinary edit is logged.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.SessionUpdatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  FOCUS_SESSION_CLOSED: {
    type: "focus_session.closed.completed",
    label: "Session closed",
    domain: "Focus sessions",
    description:
      "A work session was closed (done, not done, cancelled), through its one close door.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.SessionClosedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  FOCUS_SESSION_SLOT_ANSWERED: {
    type: "focus_session.slot_answered.completed",
    label: "Question answered",
    domain: "Focus sessions",
    description:
      "The person answered what an agent asked about one of a session's slots.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.SlotAnsweredPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // The person's answer and words: listed subscriptions only (decision
    // 1539f6d5: a catch-all no longer receives it, deliberately).
    webhookOptIn: true,
    waitable: true,
  },
  // Owed FULL since E-wave W-a (it was logged only before).
  FOCUS_SESSION_SLOT_ASKED: {
    type: "focus_session.slot_asked.completed",
    label: "Question asked",
    domain: "Focus sessions",
    description:
      "An agent asked the person something about one of a session's slots.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.SlotAskedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // The person's question and words: listed subscriptions only.
    webhookOptIn: true,
    waitable: false,
  },
  // Owed FULL since E-wave W-a (it was logged only before).
  FOCUS_SESSION_QUESTION_WITHDRAWN: {
    type: "focus_session.question_withdrawn.completed",
    label: "Question withdrawn",
    domain: "Focus sessions",
    description: "An agent withdrew a question it had asked the person.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.QuestionWithdrawnPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // The person's question and words: listed subscriptions only.
    webhookOptIn: true,
    waitable: false,
  },
  // Owed FULL since E-wave W-a (it was logged only before).
  FOCUS_SESSION_SLOT_HANDED_BACK: {
    type: "focus_session.slot_handed_back.completed",
    label: "Handed back",
    domain: "Focus sessions",
    description:
      'The person said "Not mine" about a slot an agent handed them.',
    subject: { type: "focus_session", id: "the session" },
    payload: P.SlotHandedBackPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // The person's question and words: listed subscriptions only.
    webhookOptIn: true,
    waitable: false,
  },
  FOCUS_SESSION_SLOT_ATTESTED: {
    type: "focus_session.slot_attested.completed",
    label: "Marked as done by you",
    domain: "Focus sessions",
    description:
      'The person said they did a slot they owed ("I did this"): the slot is done.',
    subject: { type: "focus_session", id: "the session" },
    payload: P.SlotAttestedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  FOCUS_SESSION_RELAY_CORRECTED: {
    type: "focus_session.relay_corrected.completed",
    label: "Relayed answer corrected",
    domain: "Focus sessions",
    description:
      'The person said "Not what I said" about an answer an agent relayed: the question is theirs again.',
    subject: { type: "focus_session", id: "the session" },
    payload: P.RelayCorrectedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // The person's answer and words: listed subscriptions only (decision
    // 1539f6d5: a catch-all no longer receives it, deliberately).
    webhookOptIn: true,
    waitable: true,
  },
  FOCUS_SESSION_TRIAGE_ACCEPTED: {
    type: "focus_session.triage_accepted.completed",
    label: "Session accepted",
    domain: "Focus sessions",
    description:
      "The person took a session an agent or automation started out of triage.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  FOCUS_SESSION_TRIAGE_DISCARDED: {
    type: "focus_session.triage_discarded.completed",
    label: "Session discarded",
    domain: "Focus sessions",
    description:
      "The person threw away a session from triage (it is cancelled, not deleted).",
    subject: { type: "focus_session", id: "the session" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  FOCUS_SESSION_SPAWNED_PROJECT: {
    type: "focus_session.spawned_project.completed",
    label: "Session became a project",
    domain: "Focus sessions",
    description: "A session was turned into a project.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  FOCUS_SESSION_PROMOTED_PLAYBOOK: {
    type: "focus_session.promoted_playbook.completed",
    label: "Session became a playbook",
    domain: "Focus sessions",
    description: "A session was turned into a playbook.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.PlaybookPromotedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  FOCUS_SESSION_CONVERSION_REVERTED: {
    type: "focus_session.conversion_reverted.completed",
    label: "Conversion undone",
    domain: "Focus sessions",
    description:
      "A session's conversion into a project or a playbook was undone inside its window.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  FOCUS_SESSION_CAPABILITY_GRANTED: {
    type: "focus_session.grant_capability.completed",
    label: "Capability granted to a session",
    domain: "Focus sessions",
    description: "A capability was granted to a session.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.GrantCapabilityPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  // Owed FULL by the one append door of a session's agents
  // (`attach-session-agent.ts`), in its locked transaction.
  FOCUS_SESSION_AGENT_HANDED: {
    type: "focus_session.agent_handed.completed",
    label: "Handed to an agent",
    domain: "Focus sessions",
    description:
      "A session was handed to an agent: put on its agents, or handed again in another role.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.AgentHandedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // Owed FULL with the runner rows' end write (`session-runners.ts`
  // `reportRunnerState`), once per run end (its dedupe key).
  FOCUS_SESSION_RUN_ENDED: {
    type: "focus_session.run_ended.completed",
    label: "Run ended",
    domain: "Focus sessions",
    description:
      "A worker's run on a session ended and said how: its verdict, its reason and its exit.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.RunEndedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // Owed FULL in the hand-over's own write (`needs-you-raised.ts`); the push
  // is the rule `builtin:handed-to-you-is-pushed`.
  FOCUS_SESSION_NEEDS_YOU_RAISED: {
    type: "focus_session.needs_you_raised.completed",
    label: "Needs you",
    domain: "Focus sessions",
    description:
      "An agent handed a session's person something: slots, a question, a relayed answer or an ask back from Later.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.NeedsYouRaisedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // THE blocked fact and its lift: owed FULL by ONE door (`session-blocks.ts`).
  FOCUS_SESSION_BLOCKED: {
    type: "focus_session.blocked.completed",
    label: "Session blocked",
    domain: "Focus sessions",
    description:
      "Something stopped a session: what, why, the fix and who can lift it.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.SessionBlockedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  FOCUS_SESSION_BLOCK_LIFTED: {
    type: "focus_session.block_lifted.completed",
    label: "Block lifted",
    domain: "Focus sessions",
    description: "What stopped a session no longer holds, and how it ended.",
    subject: { type: "focus_session", id: "the session" },
    payload: P.SessionBlockLiftedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // Owed in the decision's own write (`access-requests/requests.ts`); its
  // reactor (`access-block.ts`) lifts the sessions that wait on the request.
  ACCESS_REQUEST_DECIDED: {
    type: "access_request.decided.completed",
    label: "Access request decided",
    domain: "Access",
    description: "A person allowed or dismissed an access request.",
    subject: { type: "access_request", id: "the request" },
    payload: P.AccessRequestDecidedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    reachesMatcher: false,
    waitable: true,
  },

  // Owed at most once in a while per automation, for its person only
  // (`utils/left-out-conversations.ts`, @synap/jobs); the built-in rule
  // `builtin:left-out-conversation-told` tells them.
  AUTOMATION_CONVERSATION_LEFT_OUT: {
    type: "automation.conversation_left_out.completed",
    label: "Conversation left out",
    domain: "Automations",
    description:
      "An automation left out a conversation of its person that not everybody who reads its work may read.",
    subject: { type: "automation", id: "the automation" },
    payload: P.AutomationConversationLeftOutPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    reachesMatcher: false,
    waitable: false,
  },

  // Owed in the move to `error` (`turnAutomationOff`, jobs). The built-in rule
  // `builtin:turned-off-automation-told` tells its space, or its owner.
  AUTOMATION_TURNED_OFF: {
    type: "automation.turned_off.completed",
    label: "Automation turned off by the pod",
    domain: "Automations",
    description:
      "The pod turned an automation off: it kept failing, or its schedule cannot be read.",
    subject: { type: "automation", id: "the automation" },
    payload: P.AutomationTurnedOffPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // Owed in the write that records the run as skipped (`automation-executor`).
  // The built-in rule `builtin:run-without-its-subject-told` tells the owner.
  AUTOMATION_RUN_SUBJECT_REFUSED: {
    type: "automation_run.subject_refused.completed",
    label: "Run not started for its record",
    domain: "Automations",
    description:
      "An automation's run started nothing: the record it was about cannot be used in its space.",
    subject: { type: "automation_run", id: "the automation's run" },
    payload: P.AutomationRunSubjectRefusedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Tracks (goals) ───────────────────────────────────────────────────────
  TRACK_CREATED: {
    type: "track.create.completed",
    label: "Goal created",
    domain: "Tracks",
    description: "A goal (track) was started in a project.",
    subject: { type: "track", id: "the goal (track)" },
    payload: P.TrackCreatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  // The receipt every track write keeps, beside `track.transition.completed`.
  TRACK_UPDATED: {
    type: "track.update.completed",
    label: "Goal updated",
    domain: "Tracks",
    description: "A goal (track) changed: its status, its verdict or its loop.",
    subject: { type: "track", id: "the goal (track)" },
    payload: P.TrackUpdatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Playbooks ────────────────────────────────────────────────────────────
  // Owed in the write of `playbooks.status`, only when it really moved (every
  // writer: `services/playbooks/playbook-status-fact.ts`).
  PLAYBOOK_STATUS_CHANGED: {
    type: "playbook.status_changed.completed",
    label: "Playbook status changed",
    domain: "Playbooks",
    description: "A playbook moved between active, paused, draft and archived.",
    subject: { type: "playbook", id: "the playbook" },
    payload: P.PlaybookStatusChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },

  // ── Relations ────────────────────────────────────────────────────────────
  RELATION_UPDATED: {
    type: "relation.update.completed",
    label: "Relation updated",
    domain: "Relations",
    description: "A relation between entities changed.",
    subject: { type: "relation", id: "the relation" },
    payload: P.RelationPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Documents ────────────────────────────────────────────────────────────
  DOCUMENT_DELETED: {
    type: "document.delete.completed",
    label: "Document deleted",
    domain: "Documents",
    description: "Fires after a document is deleted.",
    subject: { type: "document", id: "the document" },
    payload: P.DocumentChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  DOCUMENT_RESTORED: {
    type: "document.restore.completed",
    label: "Document restored",
    domain: "Documents",
    description: "Fires when a deleted document comes back.",
    subject: { type: "document", id: "the document" },
    payload: P.DocumentChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },

  // ── Messaging ────────────────────────────────────────────────────────────
  CHANNEL_MESSAGE_UPDATED: {
    type: "channel_message.update.completed",
    label: "Channel message edited",
    domain: "Messaging",
    description: "A message in a Synap channel was edited.",
    subject: { type: "channel_message", id: "the message" },
    payload: P.ChannelMessageChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // Never reaches the matcher: `routers/channels/messaging.ts` emits it with no workspace.
    reachesMatcher: false,
    // Listed subscriptions only, like the message itself (decision 712468b1,
    // extended by default: the family stays uniform, so `channel_message.*`
    // names an opt-in-only family). The payload carries no text.
    webhookOptIn: true,
    waitable: false,
  },
  CHANNEL_MESSAGE_DELETED: {
    type: "channel_message.delete.completed",
    label: "Channel message deleted",
    domain: "Messaging",
    description: "A message in a Synap channel was deleted.",
    subject: { type: "channel_message", id: "the message" },
    payload: P.ChannelMessageChangedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // Never reaches the matcher: `routers/channels/messaging.ts` emits it with no workspace.
    reachesMatcher: false,
    // Listed subscriptions only, like the message itself (decision 712468b1,
    // extended by default: the family stays uniform, so `channel_message.*`
    // names an opt-in-only family). The payload carries no text.
    webhookOptIn: true,
    waitable: false,
  },
  EXTERNAL_WEBHOOK_RECEIVED: {
    type: "external_webhook.received.completed",
    label: "Webhook received",
    domain: "Webhooks",
    description:
      "An outside service called one of the pod's inbound webhook sources: a stored delivery, fanned out once.",
    filterKeys: ["event"],
    subject: {
      type: "external_webhook",
      id: "the source subscription, else the stored delivery",
    },
    payload: P.ExternalWebhookReceivedPayload,
    source: "connector:*",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  EXTERNAL_MESSAGE_SENT: {
    type: "external_message.sent.completed",
    label: "External message sent",
    domain: "Messaging",
    description:
      "A message went out on a connected external channel: sent through the pod, or seen on the provider's side.",
    subject: {
      type: "external_message",
      id: "the conversation's context object (or the person), else the channel",
    },
    payload: P.ExternalMessageSentPayload,
    source: "connector:*",
    class: "fact",
    reach: "fan-out",
    // What the person wrote to someone outside: listed subscriptions only
    // (decision 712468b1).
    webhookOptIn: true,
    waitable: true,
  },
  // A device's push registration (`notifications/push-devices.ts`).
  MESSAGING_ACCOUNT_UPDATED: {
    type: "messaging_account.updated.completed",
    label: "Messaging account updated",
    domain: "Messaging",
    description:
      "A messaging account (or a device's push registration) changed.",
    subject: { type: "messaging_account", id: "the messaging account" },
    payload: P.MessagingAccountPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },

  // ── Connectors and imports ───────────────────────────────────────────────
  // A per-kind sync tick: a refresh hint, never a Wait's condition. The run's
  // one completion fact is `connector_sync.complete.completed`.
  CONNECTION_SYNC_PROGRESS: {
    type: "connection_sync.progress.completed",
    label: "Sync progress",
    domain: "Connectors",
    description: "A connection's sync moved on for one kind of data.",
    subject: { type: "connection_sync", id: "the connection" },
    payload: P.ConnectionSyncProgressPayload,
    source: "connector:*",
    class: "projection-signal",
    reach: "fan-out",
    waitable: false,
  },
  HYDRATION_IMPORTED: {
    type: "hydration.imported.completed",
    label: "Import reviewed",
    domain: "Capture",
    description: "An import was reviewed and its records written.",
    subject: { type: "hydration", id: "a fresh id per import (no stored row)" },
    payload: P.HydrationImportedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  FEED_ENTITY_EXTRACTED: {
    type: "feed.entity_extract.completed",
    label: "Feed read",
    domain: "Feed",
    description:
      "A feed subscription was read: items received, deduplicated, classified and created.",
    subject: { type: "feed", id: "the extraction job run" },
    payload: P.FeedExtractPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },

  // ── Workspaces, projects, views ──────────────────────────────────────────
  WORKSPACE_CREATED: {
    type: "workspace.create.completed",
    label: "Space created",
    domain: "Workspaces",
    description: "A space (workspace) was created, from scratch or a template.",
    subject: { type: "workspace", id: "the space" },
    payload: P.WorkspaceCreatedPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  WORKSPACE_UPDATED: {
    type: "workspace.update.completed",
    label: "Space updated",
    domain: "Workspaces",
    description: "A space's settings changed.",
    subject: { type: "workspace", id: "the space" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  WORKSPACE_DELETED: {
    type: "workspace.delete.completed",
    label: "Space deleted",
    domain: "Workspaces",
    description: "A space was deleted.",
    subject: { type: "workspace", id: "the space" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  PROJECT_CREATED: {
    type: "project.create.completed",
    label: "Project created",
    domain: "Projects",
    description: "A project was created.",
    subject: { type: "project", id: "the project" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  PROJECT_UPDATED: {
    type: "project.update.completed",
    label: "Project updated",
    domain: "Projects",
    description: "A project changed.",
    subject: { type: "project", id: "the project" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  PROJECT_DELETED: {
    type: "project.delete.completed",
    label: "Project deleted",
    domain: "Projects",
    description: "A project was deleted.",
    subject: { type: "project", id: "the project" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  // Emitted when an approved request is applied (`jobs/workers/
  // materialize-commit.ts`): webhooks and rules hear them. The direct doors of
  // these subjects only log theirs (`auditLog`), so a direct change is heard by
  // nobody yet.
  PROFILE_CREATED: {
    type: "profile.create.completed",
    label: "Kind created",
    domain: "Profiles",
    description: "A kind (entity profile) was defined.",
    subject: { type: "profile", id: "the profile" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  PROFILE_UPDATED: {
    type: "profile.update.completed",
    label: "Kind updated",
    domain: "Profiles",
    description: "A kind (entity profile) was changed.",
    subject: { type: "profile", id: "the profile" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  PROFILE_DELETED: {
    type: "profile.delete.completed",
    label: "Kind deleted",
    domain: "Profiles",
    description: "A kind (entity profile) was deleted.",
    subject: { type: "profile", id: "the profile" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  CELL_CREATED: {
    type: "cell.create.completed",
    label: "Cell created",
    domain: "Cells",
    description: "A cell was placed on a page or a board.",
    subject: { type: "cell", id: "the cell" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  RELATION_DEF_CREATED: {
    type: "relation_def.create.completed",
    label: "Relation type created",
    domain: "Profiles",
    description: "A relation type was defined.",
    subject: { type: "relation_def", id: "the relation type" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  PROJECT_MEMBER_ADDED: {
    type: "projectMember.create.completed",
    label: "Project member added",
    domain: "Members",
    description: "A person was added to a project.",
    subject: { type: "projectMember", id: "the membership" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  VIEW_CREATED: {
    type: "view.create.completed",
    label: "View created",
    domain: "Views",
    description: "A saved view was created.",
    subject: { type: "view", id: "the view" },
    payload: P.ViewPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  VIEW_UPDATED: {
    type: "view.update.completed",
    label: "View updated",
    domain: "Views",
    description: "A saved view changed.",
    subject: { type: "view", id: "the view" },
    payload: P.ViewPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  VIEW_DELETED: {
    type: "view.delete.completed",
    label: "View deleted",
    domain: "Views",
    description: "A saved view was deleted.",
    subject: { type: "view", id: "the view" },
    payload: P.ViewPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },

  // ── Configuration: access roles, skills, templates, tools, keys ─────────
  // `role` = a custom access role (RBAC, `routers/roles.ts`), not a Kind +
  // Facets role (that one is `entity_facet`).
  ROLE_CREATED: {
    type: "role.create.completed",
    label: "Access role created",
    domain: "Access",
    description: "A custom access role was created.",
    subject: { type: "role", id: "the access role" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  ROLE_UPDATED: {
    type: "role.update.completed",
    label: "Access role updated",
    domain: "Access",
    description: "A custom access role changed.",
    subject: { type: "role", id: "the access role" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  ROLE_DELETED: {
    type: "role.delete.completed",
    label: "Access role deleted",
    domain: "Access",
    description: "A custom access role was deleted.",
    subject: { type: "role", id: "the access role" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  // Emitted when an undo puts an automation or a playbook back as it was
  // (`revert-creations.ts`): webhooks and rules hear it. Their direct doors only
  // log a change, so a direct edit is heard by nobody yet.
  AUTOMATION_UPDATED: {
    type: "automation.update.completed",
    label: "Automation put back",
    domain: "Automations",
    description:
      "An undo restored an automation's settings, or archived one it had made.",
    subject: { type: "automation", id: "the automation" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  PLAYBOOK_UPDATED: {
    type: "playbook.update.completed",
    label: "Playbook put back",
    domain: "Playbooks",
    description: "An undo restored a playbook as it was before a change.",
    subject: { type: "playbook", id: "the playbook" },
    payload: P.UnreadPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  SKILL_CREATED: {
    type: "skill.create.completed",
    label: "Skill created",
    domain: "Skills",
    description: "A skill (an instruction or a capability) was created.",
    subject: { type: "skill", id: "the skill" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  SKILL_UPDATED: {
    type: "skill.update.completed",
    label: "Skill updated",
    domain: "Skills",
    description: "A skill changed.",
    subject: { type: "skill", id: "the skill" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  SKILL_DELETED: {
    type: "skill.delete.completed",
    label: "Skill deleted",
    domain: "Skills",
    description: "A skill was deleted.",
    subject: { type: "skill", id: "the skill" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  TEMPLATE_CREATED: {
    type: "template.create.completed",
    label: "Template created",
    domain: "Templates",
    description: "An entity template was created.",
    subject: { type: "template", id: "the template" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  TEMPLATE_UPDATED: {
    type: "template.update.completed",
    label: "Template updated",
    domain: "Templates",
    description: "An entity template changed.",
    subject: { type: "template", id: "the template" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  TEMPLATE_DELETED: {
    type: "template.delete.completed",
    label: "Template deleted",
    domain: "Templates",
    description: "An entity template was deleted.",
    subject: { type: "template", id: "the template" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  TOOL_CREATED: {
    type: "tool.create.completed",
    label: "Tool created",
    domain: "Tools",
    description: "A tool was created.",
    subject: { type: "tool", id: "the tool" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  TOOL_DELETED: {
    type: "tool.delete.completed",
    label: "Tool deleted",
    domain: "Tools",
    description: "A tool was deleted.",
    subject: { type: "tool", id: "the tool" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  API_KEY_CREATED: {
    type: "apiKey.create.completed",
    label: "Key created",
    domain: "Keys",
    description:
      "An API key was issued (a person's, an agent's, an app's or a machine's).",
    subject: { type: "apiKey", id: "the key" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  API_KEY_UPDATED: {
    type: "apiKey.update.completed",
    label: "Key updated",
    domain: "Keys",
    description: "An API key's grants changed.",
    subject: { type: "apiKey", id: "the key" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    // Never reaches the matcher: `services/key-grant-change.ts` emits it with no workspace.
    reachesMatcher: false,
    waitable: false,
  },
  API_KEY_REVOKED: {
    type: "apiKey.revoke.completed",
    label: "Key revoked",
    domain: "Keys",
    description: "An API key was revoked.",
    subject: { type: "apiKey", id: "the key" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },
  API_KEY_ROTATED: {
    type: "apiKey.rotate.completed",
    label: "Key rotated",
    domain: "Keys",
    description: "An API key was replaced by a new one.",
    subject: { type: "apiKey", id: "the new key" },
    payload: P.EmptyPayload,
    source: "pod",
    class: "fact",
    reach: "fan-out",
    waitable: false,
  },

  // ── Observations (plan c9b5b7ac D5a) ───────────────────────────────────────
  // FAMILIES, not types: the observation door (`recordObservation`, api
  // services/observations) records any `<namespace>.<what>` of a registered
  // namespace (`OBSERVATION_NAMESPACES`), one type per fact, owed FULL. The
  // owe door takes a type under a family entry (`isObservationFactType`);
  // its fan-out reaches only the reactors that opt in to observations. The
  // automation pickers offer the family as a wildcard trigger.
  OBSERVATION_DEV: {
    type: "dev.*",
    label: "Development fact",
    domain: "Observations",
    description:
      "A development tool reported something that happened: one type per fact (dev.commit, dev.deployed...).",
    // `data` keys a trigger can narrow on (not `ingestedAt`: the trigger
    // leaves it out, so a filter on it never matches).
    filterKeys: ["sessionId", "sessionIds", "subjectRef", "workspaceId"],
    subject: {
      type: "observation",
      id: "what the producer named (`data.subjectRef`), hashed to a uuid",
    },
    payload: P.ObservationPayload,
    source: "observation:dev",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
  OBSERVATION_CI: {
    type: "ci.*",
    label: "CI fact",
    domain: "Observations",
    description:
      "A continuous integration system reported something that happened: one type per fact (ci.started, ci.finished...).",
    filterKeys: ["sessionId", "sessionIds", "subjectRef", "workspaceId"],
    subject: {
      type: "observation",
      id: "what the producer named (`data.subjectRef`), hashed to a uuid",
    },
    payload: P.ObservationPayload,
    source: "observation:ci",
    class: "fact",
    reach: "fan-out",
    waitable: true,
  },
} as const satisfies Record<string, EventDefinition>;

/**
 * Operational Event Types — THE catalog: the emitted half above, then the
 * logged half (`logged-event-types.ts`).
 *
 * Events emitted by backend workers, cron jobs, and pipeline completions,
 * and the ones the doors only log. Automations react to the `fan-out` ones.
 */
export const OperationalEventTypes = {
  ...EmittedEventTypes,
  ...LoggedEventTypes,
} as const;

/**
 * Compile-time floor: the two halves share no key. A spread silently keeps
 * the LAST of two equal keys, so an overlap would drop an entry with no error.
 */
type CatalogHalvesOverlap = Extract<
  keyof typeof EmittedEventTypes,
  keyof typeof LoggedEventTypes
>;
const catalogHalvesDisjoint: [CatalogHalvesOverlap] extends [never]
  ? true
  : never = true;
void catalogHalvesDisjoint;

export type OperationalEventType =
  (typeof OperationalEventTypes)[keyof typeof OperationalEventTypes]["type"];

/**
 * The catalogued observation FAMILIES, as prefixes (`dev.`, `ci.`): every
 * entry whose source is the observation door and whose type ends `.*`.
 * Derived from the catalog, never listed.
 */
const OBSERVATION_FAMILIES: readonly string[] = Object.values(
  OperationalEventTypes as Record<string, { type: string; source: string }>
)
  .filter((e) => e.source.startsWith("observation:") && e.type.endsWith(".*"))
  .map((e) => e.type.slice(0, -1));

/** Is this type one fact of a catalogued observation family (`dev.pr_merged`)? */
export function isObservationFactType(type: string): boolean {
  return OBSERVATION_FAMILIES.some(
    (prefix) => type.length > prefix.length && type.startsWith(prefix)
  );
}

const ENTRY_BY_TYPE: ReadonlyMap<string, EventDefinition> = new Map(
  Object.values(OperationalEventTypes as Record<string, EventDefinition>).map(
    (e) => [e.type, e]
  )
);

/**
 * The catalog entry of a type: its own, or its provider family's
 * (`linkedin.send.completed` is `*.send.completed`). Undefined when neither.
 */
export function catalogEntryOf(type: string): EventDefinition | undefined {
  return (
    ENTRY_BY_TYPE.get(type) ??
    ENTRY_BY_TYPE.get(`*${type.slice(type.indexOf("."))}`)
  );
}

/**
 * The chat producer's types a webhook receives only by LISTING them. They
 * are not catalog facts: `@synap/api`'s `emitChatEvent` sends them to
 * webhooks as `chat.v1` (`utils/chat-realtime-broadcast.ts`). `chat:message`
 * is a message someone wrote in a channel (decision 712468b1); `chat:stream`
 * (the answer as it is typed, chunk by chunk) and `ai:step` (the tool and
 * thinking steps) carry the same words and the agent's working, so they too
 * leave the pod only for a subscription that names them (founder, 18 Dec).
 */
export const CHAT_WEBHOOK_OPT_IN_TYPES = [
  "chat:message",
  "chat:stream",
  "ai:step",
] as const;

/**
 * The types a webhook receives only by LISTING them (`webhookOptIn`): never
 * through a catch-all subscription. Derived from the catalog, plus the chat
 * producer's {@link CHAT_WEBHOOK_OPT_IN_TYPES}.
 */
export const WEBHOOK_OPT_IN_ONLY_TYPES: ReadonlySet<string> = new Set([
  ...Object.values(OperationalEventTypes as Record<string, EventDefinition>)
    .filter((e) => e.webhookOptIn === true)
    .map((e) => e.type),
  ...CHAT_WEBHOOK_OPT_IN_TYPES,
]);

/** The catalogued types an automation can match (`reach: "fan-out"`). */
const FAN_OUT_TYPES: readonly string[] = Object.values(
  OperationalEventTypes as Record<string, EventDefinition>
)
  .filter((e) => e.reach === "fan-out")
  .map((e) => e.type);

/**
 * Does an automation trigger `pattern` that is NOT the type itself reach an
 * opt-in-only type (follow-up F1 of decision 712468b1)? Only when the
 * pattern names an opt-in-only family: every fan-out type it covers is
 * opt-in (`channel_message.*`, `external_message.*`, the `message.received`
 * alias). A wider pattern (`focus_session.*`, `*`) never does: whoever
 * wrote it asked for moves, not for what a person wrote or was asked. A
 * trigger that names the type exactly always matches (the caller checks that
 * first). `covers` is the caller's own pattern match (the matcher's
 * `matchPattern` without this rule), so the two can never disagree on what a
 * pattern covers.
 */
export function patternReachesOptInTypes(
  pattern: string,
  covers: (eventType: string, pattern: string) => boolean
): boolean {
  let any = false;
  for (const type of FAN_OUT_TYPES) {
    if (!covers(type, pattern)) continue;
    if (!WEBHOOK_OPT_IN_ONLY_TYPES.has(type)) return false;
    any = true;
  }
  return any;
}

/**
 * Convenience: get the type string from a catalog key.
 */
export function getEventType<K extends keyof typeof OperationalEventTypes>(
  key: K
): (typeof OperationalEventTypes)[K]["type"] {
  return OperationalEventTypes[key].type;
}

/** One entry as served: JSON Schema for the zod payload, filter keys filled in. */
function serve(e: EventDefinition): ServedEventDefinition {
  const { payload, filterKeys, reachesMatcher, ...rest } = e;
  return {
    ...rest,
    reachesMatcher: e.reach === "fan-out" && reachesMatcher !== false,
    // Inject `value` as an alias of `type` — the picker consumers read `value`.
    value: e.type,
    // Declared by hand on the older entries (some name a key the matcher
    // handles itself); else derived from the payload schema.
    filterKeys: filterKeys ? [...filterKeys] : filterKeysOf(payload),
    payloadSchema: factPayloadJsonSchema(payload),
  };
}

let servedCatalog: ServedEventDefinition[] | null = null;

/**
 * THE WHOLE fact catalog as served: every entry, logged ones included, each
 * with its subject, payload JSON Schema, source, class, reach and waitable.
 * For readers that describe events (the AI's catalog read, the reference
 * docs), never for a trigger picker: a `log` entry cannot fire anything.
 * Built once (the catalog is static).
 */
export function getFactCatalog(): ServedEventDefinition[] {
  servedCatalog ??= Object.values(
    OperationalEventTypes as Record<string, EventDefinition>
  ).map(serve);
  // A deep copy: a caller that edits what it was handed (a picker sorting
  // `filterKeys`, a reader pruning a schema) never edits the cached catalog.
  return structuredClone(servedCatalog);
}

/**
 * Helper to get all picker-visible entries for frontend: the FACTS an
 * automation trigger can fire on. An entry is offered only when
 *  - it reaches the fan-out (`reach: "fan-out"`): a logged-only entry would be
 *    a trigger that never fires (see the `external_channel` removal above);
 *  - it reaches the matcher (`reachesMatcher`): a type every door emits with
 *    no workspace never gets past `automation-trigger-match`;
 *  - it is a `fact`: a projection signal (sync progress) is a refresh hint,
 *    merged and never a condition (plan decision E2).
 */
export function getEventCatalog(): ServedEventDefinition[] {
  return getFactCatalog().filter((e) => e.reachesMatcher && e.class === "fact");
}

// ============================================================================
// COMBINED EVENT TYPES
// ============================================================================

/**
 * EventTypes — all operational + system event type constants.
 * This is the complete set of strings that automation triggers can match.
 * Each entry is the `.type` string for backwards-compatibility with callers
 * that spread this object.
 */
export const EventTypes = {
  ...SystemEventTypes,
  ...Object.fromEntries(
    Object.entries(OperationalEventTypes).map(([k, v]) => [k, v.type])
  ),
} as const;

/**
 * All possible event type values
 */
export type EventType = SystemEventType | OperationalEventType;

// Imported statically to fix ESM 'require is not defined' error
import { isGeneratedEventType } from "./generator.js";

/**
 * Check if a string is a known event type a caller may EMIT: a system event,
 * a catalogued type that reaches the fan-out, or a generated (schema-level)
 * type. A `reach: "log"` entry is catalogued but not valid here.
 */
export function isValidEventType(eventType: string): boolean {
  // Only the types that reach the fan-out: a logged-only type is a fact the
  // pod records, never one a hub insight may emit (`hub-transform.ts`).
  const operationalTypes: string[] = Object.values(OperationalEventTypes)
    .filter((e) => e.reach === "fan-out")
    .map((e) => e.type);
  if (
    Object.values(SystemEventTypes).includes(eventType as SystemEventType) ||
    operationalTypes.includes(eventType)
  ) {
    return true;
  }
  return isGeneratedEventType(eventType);
}

/**
 * All operational + system event type strings as a readonly array.
 */
export function getAllEventTypes(): readonly EventType[] {
  const operationalTypes = Object.values(OperationalEventTypes).map(
    (e) => e.type as OperationalEventType
  );
  return [
    ...(Object.values(SystemEventTypes) as SystemEventType[]),
    ...operationalTypes,
  ];
}
