/**
 * EVENT STREAMS: which part of the pod's life an event belongs to, declared
 * ONCE per subject type (design "One event log that scales", revision 2,
 * pod document 4bf699b6, option L1, founder's choice of 17-18 Dec 2026).
 *
 * Every event stays in the one `events` log. Its stream is a property of its
 * subject type, never a column and never a table:
 *
 * - `product`: what happened to the person's own data (entities, documents,
 *   relations, messages, proposals, connections, views).
 * - `work`: the work model running (sessions, slots, playbook runs, waits,
 *   goals, agent runs and decisions, presence proofs).
 * - `dev`: the factory's dev loop (repo snapshots, CI runs, pull requests,
 *   deploys): written by the observations door.
 * - `system`: how the pod is set up (members, keys, agents, definitions,
 *   installs, secrets).
 *
 * WHY per subject type: `subject_type` is a column every writer sets and a
 * compression segment column, so a stream read is an `IN` on it and lands on
 * whole compressed segments. A type never spans two streams here, because no
 * subject does (measured on the founder's pod, 18 Dec 2026: 68 subject types,
 * each one stream).
 *
 * DECLARE A NEW SUBJECT HERE. The tripwire
 * `packages/api/src/__tripwires__/event-streams-declared.test.ts` refuses a
 * catalogued event type (`OperationalEventTypes`, logged ones included) whose
 * subject has no stream. The legacy subjects at the end are still in the log
 * (historic rows), so a stream read must keep finding them.
 *
 * THE L2 SEAM. Reads go through the one door `readEvents`
 * (`@synap/database/read-events`), which turns `streams` into the subject
 * types below. If a stream ever needs its own physical table (design option
 * L2: one hypertable per stream behind a view), the writer routes a row by
 * `eventStreamOfSubject(row.subjectType)` and only the door and the writer
 * change: this map is already the routing table.
 */

export const EVENT_STREAMS = ["product", "work", "dev", "system"] as const;
export type EventStream = (typeof EVENT_STREAMS)[number];

/** The stream of every subject type the pod writes or has written. */
export const EVENT_STREAM_BY_SUBJECT: Readonly<Record<string, EventStream>> = {
  // ── product: the person's own data ──────────────────────────────────────
  entity: "product",
  entity_facet: "product",
  facet: "product",
  document: "product",
  file: "product",
  relation: "product",
  link: "product",
  tag: "product",
  project: "product",
  proposal: "product",
  message: "product",
  channel: "product",
  channel_message: "product",
  external_message: "product",
  chatThread: "product",
  notification: "product",
  capture: "product",
  view: "product",
  surface: "product",
  cell: "product",
  whiteboard: "product",
  sharing: "product",
  feed: "product",
  nango: "product",
  connector_sync: "product",
  connection_sync: "product",
  linkedin: "product",
  messaging: "product",

  // ── work: the work model running ────────────────────────────────────────
  focus_session: "work",
  slot: "work",
  playbook_run: "work",
  automation_run: "work",
  wait: "work",
  track: "work",
  inbox_item: "work",
  inboxItem: "work",
  presence_request: "work",
  agentRun: "work",
  agent_duty: "work",
  ai: "work",
  ai_decision: "work",
  ai_correction: "work",
  ai_confirmation: "work",
  ai_processing: "work",
  reaction: "work",
  hydration: "work",
  proactive: "work",

  // ── dev: the factory's dev loop (observations door) ────────────────────
  repo_snapshot: "dev",
  ci_run: "dev",
  pull_request: "dev",
  deploy: "dev",
  repo: "dev",
  observation: "dev",

  // ── system: how the pod is set up ───────────────────────────────────────
  workspace: "system",
  workspaceMember: "system",
  projectMember: "system",
  user: "system",
  role: "system",
  invite: "system",
  apiKey: "system",
  api_key: "system",
  access_request: "system",
  agent: "system",
  agent_user: "system",
  skill: "system",
  // A send of the standing rules to an agent (`delivery-record.ts`).
  standing: "system",
  playbook: "system",
  automation: "system",
  rule: "system",
  tool: "system",
  mcp_server: "system",
  command: "system",
  capability: "system",
  capability_template: "system",
  capability_grant: "system",
  connector: "system",
  installation: "system",
  package: "system",
  app: "system",
  renderer_pack: "system",
  template: "system",
  profile: "system",
  profile_relation: "system",
  property_def: "system",
  relation_def: "system",
  vault: "system",
  vault_secret: "system",
  secret: "system",
  aiProvider: "system",
  knowledgeKey: "system",
  person_device: "system",
  presence_device_link: "system",
  presence_device_key: "system",
  presence_totp_factor: "system",
  presence_mode: "system",
  presence_sensitivity: "system",
  messaging_account: "system",
  external_webhook: "system",
  accessLogs: "system",
  issuer: "system",
  intelligence_service: "system",
  intake: "system",

  // ── legacy plural twins: the permission-check `auditLog` doors write
  //    them (logged-event-types.ts "SINGULAR/PLURAL TWINS"); same stream as
  //    their singular subject ────────────────────────────────────────────────
  workspaces: "system",
  workspaceMembers: "system",
  projectMembers: "system",
  users: "system",
  messages: "product",
  api_keys: "system",
};

/** The stream of a subject type, or `undefined` when it is not declared. */
export function eventStreamOfSubject(
  subjectType: string
): EventStream | undefined {
  return Object.prototype.hasOwnProperty.call(
    EVENT_STREAM_BY_SUBJECT,
    subjectType
  )
    ? EVENT_STREAM_BY_SUBJECT[subjectType]
    : undefined;
}

/** Every subject type of the given streams, sorted (a stable SQL `IN` list). */
export function subjectTypesOfStreams(
  streams: readonly EventStream[]
): string[] {
  const wanted = new Set(streams);
  return Object.keys(EVENT_STREAM_BY_SUBJECT)
    .filter((s) => wanted.has(EVENT_STREAM_BY_SUBJECT[s]!))
    .sort();
}
