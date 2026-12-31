/**
 * WHAT A NOTIFICATION IS ABOUT, read from the columns its row stores: so the
 * door that writes it and the door that reads it again answer the same.
 *
 * A type names the kind its `sourceId` is an id of, or says by a named reason
 * that it is about no record. `mayOpenNotice` (`subject-access.ts`) asks the
 * access rules whether the reader may open it. Every registry type has a row
 * here, and every caller passes the `sourceId` its type needs
 * (`every-notice-names-its-subject.tripwire.test.ts`).
 */

export type SubjectKind =
  | "session"
  | "channel"
  | "track"
  | "project"
  | "playbook"
  | "document"
  | "entity"
  | "automation"
  | "library_group"
  | "proposal"
  | "workspace"
  /** The goal a request asks to end, by the request's id. */
  | "goal_of_request";

/** A record; it is open when one of `kinds` lets the reader read `id`. */
export interface NoticeSubject {
  kinds: readonly SubjectKind[];
  id: string | null;
}

export type NoSubjectReason =
  /** The pod's own state, told to the people who run it. */
  | "pod_notice"
  /** The person's own account, connection or device. */
  | "own_account"
  /** A summary made from what the person reads, for them alone. */
  | "own_summary"
  /** What the person's own AI says to them, in no space. */
  | "from_own_ai"
  /** A request: the door that files it decides who is asked. */
  | "request";

/** The columns of a notice this reads (a row, or what `create` is given). */
export interface NoticeRef {
  type: string;
  sourceType: string;
  sourceId?: string | null;
  groupKey?: string | null;
  workspaceId?: string | null;
}

export type NoticeSubjects =
  { about: NoticeSubject[] } | { reason: NoSubjectReason };

type SubjectRule = (notice: NoticeRef) => NoticeSubjects;

const about =
  (...kinds: SubjectKind[]): SubjectRule =>
  (n) => ({ about: [{ kinds, id: n.sourceId ?? null }] });

const none =
  (reason: NoSubjectReason): SubjectRule =>
  () => ({ reason });

/** The space it is kept in; with no space, `reason`. */
const itsSpace =
  (reason: NoSubjectReason): SubjectRule =>
  (n) =>
    n.workspaceId
      ? { about: [{ kinds: ["workspace"], id: n.workspaceId }] }
      : { reason };

/** The kinds a `sourceType` names; any other names nothing that opens. */
const KIND_OF_SOURCE: Readonly<Record<string, SubjectKind>> = {
  session: "session",
  entity: "entity",
  document: "document",
  proposal: "proposal",
  track: "track",
  project: "project",
  automation: "automation",
  playbook: "playbook",
  library_group: "library_group",
  // The Library, opened on a project.
  library: "project",
};

const bySource: SubjectRule = (n) => ({
  about: [
    {
      kinds: KIND_OF_SOURCE[n.sourceType]
        ? [KIND_OF_SOURCE[n.sourceType]!]
        : [],
      id: n.sourceId ?? null,
    },
  ],
});

/** The step, and the decision its words name (`armUnmatchedGroupKey`). */
const stepAndDecision: SubjectRule = (n) => ({
  about: [
    { kinds: ["session"], id: n.sourceId ?? null },
    { kinds: ["entity"], id: n.groupKey?.split(":")[1] ?? null },
  ],
});

export const NOTICE_SUBJECTS: Readonly<Record<string, SubjectRule>> = {
  "entity.signal": about("entity"),
  "track.signal": about("track"),
  "session.signal": about("session"),

  "track.kpi_reached": about("track"),
  "track.review_ready": about("track"),
  "track.criterion_claimed": about("track"),
  "track.close_proposed": about("goal_of_request"),
  "track.report_unacknowledged": about("track"),
  "track.commitment_countered": about("track"),
  "track.commitment_asked": about("track"),
  "track.blocker_ended": about("track"),
  "track.loop_stopped": about("track"),
  "track.recounted": about("track"),

  "proposal.created": none("request"),
  "proposal.auto_approved": none("request"),
  "proposal.approval_failed": none("request"),
  "governance.proposal_stale": none("request"),
  "ai_request.vault_access": none("request"),
  "ai_request.terminal_exec": none("request"),

  "connector.sync.complete": none("own_account"),
  "connector.sync.failed": none("own_account"),
  "connector.auth.expired": none("own_account"),

  "skill.triggered": itsSpace("from_own_ai"),
  "agent.task_complete": itsSpace("from_own_ai"),
  "agent.task_failed": itsSpace("from_own_ai"),
  "agent.insight": itsSpace("from_own_ai"),
  "ai.proactive.weekly_digest": itsSpace("from_own_ai"),
  "ai.proactive.health_check": itsSpace("from_own_ai"),
  "ai.proactive.insight": itsSpace("from_own_ai"),
  "ai.proactive.nudge": itsSpace("from_own_ai"),
  "ai.proactive.suggestion": itsSpace("from_own_ai"),
  "ai.proactive.alert": itsSpace("from_own_ai"),
  "ai.proactive.morning_briefing": itsSpace("own_summary"),
  "ai.proactive.delivered_digest": itsSpace("own_summary"),

  // Its `sourceId` is the record a step names, else the automation.
  "automation.notification": about("automation", "entity"),
  "automation.conversation_left_out": about("automation"),
  "automation.broken": about("automation"),

  "entity.created_by_ai": about("entity"),
  "data.document.created": about("document"),
  "data.entity.deleted": itsSpace("own_account"),
  "data.view.created": itsSpace("own_account"),
  "data.relation.created": itsSpace("own_account"),

  "library.build_suggestion": bySource,
  "library.resurface": bySource,

  "space.update_waiting": itsSpace("pod_notice"),
  "intake.prompt_version_regression": none("pod_notice"),
  "pod.update_available": none("pod_notice"),
  "pod.update_failed": none("pod_notice"),
  "pod.update_rollback_failed": none("pod_notice"),
  "pod.service_restarted": none("pod_notice"),
  "pod.service_heal_exhausted": none("pod_notice"),
  "pod.resource_warning": none("pod_notice"),
  "application_connection.linked_by_invite": none("pod_notice"),
  "system.built_in_tools": none("pod_notice"),
  "system.intelligence_degraded": none("pod_notice"),
  "system.events_parked": none("pod_notice"),
  "system.issuer_pending_approval": none("pod_notice"),
  "ai.credits_low": none("pod_notice"),
  "ai.payment_due": none("pod_notice"),
  "ai.unavailable": none("pod_notice"),
  "security.presence_mode_changed": none("pod_notice"),
  "security.presence_sensitivity_changed": none("pod_notice"),

  "system.conversation_files_closed": none("own_account"),
  "security.factor_changed": none("own_account"),
  "security.device_link_requested": none("own_account"),
  "security.presence_recovery": none("own_account"),
  "security.provider_link_issued": none("own_account"),
  "pod.ownership_transferred": none("own_account"),
  "workspace.invite": none("own_account"),
  "inbox.email": none("own_account"),
  "inbox.mention": none("own_account"),
  "inbox.priority_item": none("own_account"),

  "chat.mention": about("channel"),
  "comment.reply": about("channel"),
  "chat.room_member_added": about("channel"),

  "session.unblocked": about("session"),
  "session.answer_not_acted": about("session"),
  "session.blocker_goal_ended": about("session"),
  "session.arm_unmatched": stepAndDecision,
  "session.criterion_escalated": about("session"),
  "session.needs_you": about("session"),
  "session.closed.criteria_unmet": about("session"),
  "decision.decided_by_timeout": about("entity"),
  "decision.overdue": about("entity"),

  "handoff.continue": bySource,
  "handoff.to_phone": bySource,
};

/**
 * A stored row of a type the registry no longer has: what its `sourceType`
 * names, else its space, else nothing that opens.
 */
const retired: SubjectRule = (n) =>
  KIND_OF_SOURCE[n.sourceType] || !n.workspaceId
    ? bySource(n)
    : { about: [{ kinds: ["workspace"], id: n.workspaceId }] };

/** What `notice` is about. */
export function noticeSubjects(notice: NoticeRef): NoticeSubjects {
  return (NOTICE_SUBJECTS[notice.type] ?? retired)(notice);
}
