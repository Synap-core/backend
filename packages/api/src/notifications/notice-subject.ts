/**
 * WHAT A NOTIFICATION IS ABOUT, read from the columns its row stores: so the
 * door that writes it and the door that reads it again answer the same.
 *
 * Each type declares two things. What it is ABOUT: the record its `sourceId`
 * is an id of, or a named reason why it is about none; its reader must be able
 * to open it, else there is no notice. What else it NAMES in its words, if
 * anything: that is named only to a reader who may open it, and the others get
 * the same notice in general words. `subject-access.ts` asks the access rules.
 * Every registry type has a row here, and every caller passes the `sourceId`
 * its type needs (`every-notice-names-its-subject.tripwire.test.ts`).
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
  /**
   * What an AI tells the person it works for, or says of its work for them.
   * Kept in a space, such a notice is about that space instead (`itsSpace`).
   */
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

type SubjectOf = (notice: NoticeRef) => NoticeSubjects;

/** A record a type's words name beside the one it is about. */
export interface NamedToo {
  subject: (notice: NoticeRef) => NoticeSubject;
  /** The words that name it, as said to someone who may not open it. */
  unnamed: { title?: string; body?: string };
}

/** Words in a stored body that are one person's, or nobody's. */
export interface OwnersWords {
  owner: "automation_owner" | "run_person" | "nobody";
  /** The body everybody else reads. */
  others: (body: string) => string;
}

export interface NoticeRule {
  about: SubjectOf;
  /** Null: its words name nothing else. */
  names: NamedToo | null;
  ownersWords?: OwnersWords;
}

const sourceIs =
  (...kinds: SubjectKind[]): SubjectOf =>
  (n) => ({ about: [{ kinds, id: n.sourceId ?? null }] });

const naming = (about: SubjectOf, names: NamedToo): NoticeRule => ({
  about,
  names,
});

/** About the record its `sourceId` names, and naming nothing else. */
const only = (...kinds: SubjectKind[]): NoticeRule => ({
  about: sourceIs(...kinds),
  names: null,
});

const none = (reason: NoSubjectReason): NoticeRule => ({
  about: () => ({ reason }),
  names: null,
});

/** The space it is kept in; with no space, `reason`. */
const itsSpace = (reason: NoSubjectReason): NoticeRule => ({
  about: (n) =>
    n.workspaceId
      ? { about: [{ kinds: ["workspace"], id: n.workspaceId }] }
      : { reason },
  names: null,
});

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

const bySource: NoticeRule = {
  about: (n) => ({
    about: [
      {
        kinds: KIND_OF_SOURCE[n.sourceType]
          ? [KIND_OF_SOURCE[n.sourceType]!]
          : [],
        id: n.sourceId ?? null,
      },
    ],
  }),
  names: null,
};

/**
 * What the waiting thing waited on, the last part of the group key
 * (`<type>:<waiting>:<blocker>`, `session-unblock-reactor.ts`).
 */
const blocker =
  (...kinds: SubjectKind[]) =>
  (n: NoticeRef): NoticeSubject => ({
    kinds,
    id: n.groupKey?.split(":")[2] ?? null,
  });

/** The words of a run that failed, to everybody but its person. */
export const RUN_FAILED = "The agent run failed.";
/** The words of an automation that stopped, to everybody but its owner. */
export const AUTOMATION_STOPPED = "The automation stopped with an error.";

export const NOTICE_SUBJECTS: Readonly<Record<string, NoticeRule>> = {
  "entity.signal": only("entity"),
  "track.signal": only("track"),
  "session.signal": only("session"),

  "track.kpi_reached": only("track"),
  "track.review_ready": only("track"),
  "track.criterion_claimed": only("track"),
  "track.close_proposed": only("goal_of_request"),
  "track.report_unacknowledged": only("track"),
  "track.commitment_countered": only("track"),
  "track.commitment_asked": only("track"),
  "track.blocker_ended": naming(sourceIs("track"), {
    subject: blocker("track"),
    unnamed: { title: "A goal it was waiting on ended" },
  }),
  "track.loop_stopped": only("track"),
  "track.recounted": only("track"),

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
  "agent.task_failed": {
    ...itsSpace("from_own_ai"),
    ownersWords: { owner: "run_person", others: () => RUN_FAILED },
  },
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
  "automation.notification": only("automation", "entity"),
  "automation.conversation_left_out": only("automation"),
  "automation.broken": {
    ...only("automation"),
    ownersWords: {
      owner: "automation_owner",
      others: () => AUTOMATION_STOPPED,
    },
  },

  "entity.created_by_ai": only("entity"),
  "data.document.created": only("document"),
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
  "system.shared_keys_waiting": none("pod_notice"),
  "system.intelligence_degraded": none("pod_notice"),
  "system.events_parked": {
    ...none("pod_notice"),
    ownersWords: {
      owner: "nobody",
      others: (body) => body.replace(/ Last error: [\s\S]*$/, ""),
    },
  },
  "system.issuer_pending_approval": none("pod_notice"),
  "ai.credits_low": none("pod_notice"),
  "ai.payment_due": none("pod_notice"),
  "ai.unavailable": none("pod_notice"),
  "security.presence_mode_changed": none("pod_notice"),
  "security.presence_sensitivity_changed": none("pod_notice"),
  "security.pod_key_created": none("pod_notice"),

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

  "chat.mention": only("channel"),
  "comment.reply": only("channel"),
  "chat.room_member_added": only("channel"),

  "session.unblocked": naming(sourceIs("session"), {
    subject: blocker("session", "track", "entity"),
    unnamed: {
      body: "Something it was waiting on closed — nothing else is blocking it.",
    },
  }),
  "session.answer_not_acted": only("session"),
  "session.blocker_goal_ended": naming(sourceIs("session"), {
    subject: blocker("track"),
    unnamed: { title: "A goal it was waiting on ended" },
  }),
  // The decision and the choice made on it (`armUnmatchedGroupKey`).
  "session.arm_unmatched": naming(sourceIs("session"), {
    subject: (n) => ({
      kinds: ["entity"],
      id: n.groupKey?.split(":")[1] ?? null,
    }),
    unnamed: { title: "No step for the choice made on a decision" },
  }),
  "session.criterion_escalated": only("session"),
  "session.needs_you": only("session"),
  "session.closed.criteria_unmet": only("session"),
  "decision.decided_by_timeout": only("entity"),
  "decision.overdue": only("entity"),

  "handoff.continue": bySource,
  "handoff.to_phone": bySource,
};

/**
 * A stored row of a type the registry no longer has: what its `sourceType`
 * names, else its space, else nothing that opens.
 */
const retired: NoticeRule = {
  about: (n) =>
    KIND_OF_SOURCE[n.sourceType] || !n.workspaceId
      ? bySource.about(n)
      : { about: [{ kinds: ["workspace"], id: n.workspaceId }] },
  names: null,
};

export const noticeRule = (type: string): NoticeRule =>
  NOTICE_SUBJECTS[type] ?? retired;

/** What `notice` is about. */
export const noticeSubjects = (notice: NoticeRef): NoticeSubjects =>
  noticeRule(notice.type).about(notice);
