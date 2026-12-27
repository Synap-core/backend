/**
 * Worker Registry - Static worker metadata for Admin UI
 *
 * V2.0: Simplified registry with only active workers
 *
 * Pattern: Table workers handle {table}.{crud}.requested events
 * and emit {table}.{crud}.completed events.
 */

export interface WorkerMetadata {
  id: string;
  name: string;
  description: string;
  triggers: string[];
  outputs?: string[];
  category: "table" | "shared" | "ai";
}

/**
 * Active worker registry
 *
 * Maintained manually to match ./functions/*.ts
 */
export const workerRegistry: WorkerMetadata[] = [
  // ============================================================================
  // Messaging Workers (external conversation routing)
  // ============================================================================
  {
    id: "crm-daily-digest",
    name: "CRM Daily Digest",
    description:
      "Posts a morning summary of unread linked conversations and overdue follow-ups to each user's personal channel. Runs daily at 08:55 UTC.",
    triggers: ["cron:55 8 * * *"],
    outputs: ["message.create.completed"],
    category: "ai",
  },
  {
    id: "mail-feed-cron",
    name: "Mail Feed",
    description:
      "Every 2h, runs the api-side mail-feed runner (in-process) which calls gmail_search, AI-triages each email (relevance + category + summary), filters by allow/deny + muted categories, and posts one message per relevant email into the Discord-bound Synap channel (auto-mirrored to Discord). No-ops unless the Discord tool has mailFeed.enabled.",
    triggers: ["cron:0 */2 * * *"],
    outputs: ["message.create.completed"],
    category: "ai",
  },
  {
    id: "cal-backfill-cron",
    name: "Cal.com Backfill",
    description:
      "Every 30min, runs the api-side Cal.com backfill runner (in-process) which lists upcoming bookings via cal_list_bookings and turns any not-yet-seen booking into a composite CRM proposal (person with the lead role at engaged + company + event; never a deal). Safety net for the inbound Cal.com webhook (catches bookings missed during downtime). No-ops unless the cal_com tool has calcom.backfill.enabled.",
    triggers: ["cron:*/30 * * * *"],
    outputs: ["proposal.created"],
    category: "ai",
  },
  {
    id: "degraded-capture-sweep",
    name: "Degraded Capture Sweep",
    description:
      "Every 30min, runs the api-side sweep (in-process) which structures text captures that were saved raw because the AI was unavailable or over quota, oldest first, through the Structure again door as the actor who captured them (an agent's capture becomes its proposal). Probes each owner's AI first and stops at the first quota or unavailable answer without marking anything; at most 5 per run and 40 per day; a capture that fails 3 times for another reason is left alone with its reason.",
    triggers: ["cron:*/30 * * * *"],
    outputs: ["proposal.created"],
    category: "ai",
  },
  {
    id: "fireflies-ingest",
    name: "Fireflies Transcript Ingest",
    description:
      "On-demand (enqueued by the inbound Fireflies webhook on a Transcription-complete event). Delegates to the api-side runner (in-process, IoC slot) which fetches the full transcript via the fireflies_get_transcript declarative GraphQL verb and lands it as a channel message via recordInboundMessage (so the AI can query it). Retries via pg-boss on transient failure.",
    triggers: ["queue:fireflies-ingest"],
    outputs: ["external_message.received"],
    category: "ai",
  },
  {
    id: "fireflies-backfill-cron",
    name: "Fireflies Backfill",
    description:
      "Every 30min, runs the api-side Fireflies backfill runner (in-process) which lists recent transcripts via fireflies_list_recent_transcripts and re-ingests any not-yet-seen meeting as a channel message. Safety net for the inbound webhook (catches meetings missed during downtime); caller-side throttled to respect Fireflies' 60 req/min limit. No-ops unless the fireflies tool has fireflies.backfill.enabled.",
    triggers: ["cron:*/30 * * * *"],
    outputs: ["external_message.received"],
    category: "ai",
  },
  {
    id: "messaging-history-import",
    name: "Messaging History Import",
    description:
      "On-demand (an account connects, the owner asks for it, or a person's channel is opened). Delegates to the api-side runner (in-process, IoC slot) which pages through the account's chats and lands, silently, up to 500 messages of each chat whose counterpart is a person already in the pod, in that person's channel via recordInboundMessage (suppressSideEffects). About one provider request a second; pauses until the next day when the profile lookup budget is spent.",
    triggers: ["queue:messaging-history-import"],
    outputs: ["message.received"],
    category: "ai",
  },
  {
    id: "messaging-webhook-ensure",
    name: "Messaging Webhook Ensure",
    description:
      "Hourly, shortly after boot and when an account connects: registers the pod's messaging webhook with the provider (every event it handles) and records whether it is complete, read by GET /messaging/service-config (webhook).",
    triggers: ["cron:17 * * * *"],
    outputs: [],
    category: "ai",
  },
  {
    id: "event-sync-cron",
    name: "Event Sync",
    description:
      "Every 6h (in-process): mirrors upcoming Synap events + Stellar grant deadlines into native Discord scheduled events (run-event-sync, idempotent via a dedup map in the Discord tool metadata). Google Calendar events reach it as Synap `event` entities landed by the connection sync — never straight to Discord. No-ops unless the Discord tool has eventSync.enabled.",
    triggers: ["cron:0 */6 * * *"],
    outputs: ["discord.scheduled_event.created"],
    category: "ai",
  },
  {
    id: "connection-sync-run",
    name: "Connection Sync",
    description:
      "The ONE connection sync door (in-process runner). Enqueued on connect, by the CP webhook poke (POST /api/connectors/sync-trigger) and every 30min for every sync-enabled provider connection. Per connection × kind (event, email.thread, contact): the first run reads a bounded window (windowDays / itemLimit) and files ONE grouped import.graph proposal; steady runs follow the connection's governance rule — auto upserts through EntityUpsertService with origin:\"sync\" (indexed + embedded, non-opted automations skipped), otherwise one grouped proposal. State (cursor, phase, counts, error) lives on the provider tool's metadata.sync.",
    triggers: ["queue:connection-sync-run", "cron:*/30 * * * *"],
    outputs: [
      "connection_sync.progress",
      "proposal.created",
      "entity.create.completed",
    ],
    category: "ai",
  },
  {
    id: "external-agent-poll",
    name: "External Agent Poll",
    description:
      "Every 2min (in-process): for each live playbook run handed to an external agent (playbook_runs.external_agent), calls the agent binding's status verb and posts what changed in the session room — a question card on needs_input, the run capture on done/failed. One post per state change (claimed fingerprint).",
    triggers: ["cron:*/2 * * * *"],
    outputs: ["message.create.completed", "playbook_run.update.completed"],
    category: "ai",
  },
  {
    id: "event-end-cron",
    name: "Event End",
    description:
      "Every 5min, runs the api-side event-end runner (in-process) which finds `event` entities whose endDate just crossed now and, for each with an ACTIVE focus session bound to it (event mode), flips that session into its `post` stage — emitting focus_session.stage_changed.post which triggers the session recap. Idempotent via a systemData.eventEndFired stamp on the event entity.",
    triggers: ["cron:*/5 * * * *"],
    outputs: ["focus_session.stage_changed.post"],
    category: "ai",
  },
  {
    id: "session-recap",
    name: "Session Recap",
    description:
      "On-demand (enqueued by the rule builtin:ended-event-gets-its-recap when a focus session advances to its `post` stage). Delegates to the api-side runner which reads the session's produced entities, asks the IS to summarize + propose follow-ups, posts the recap to the session's channel, and surfaces the follow-ups as ONE governed proposal.",
    triggers: ["queue:session-recap"],
    outputs: ["message.create.completed", "proposal.created"],
    category: "ai",
  },
  {
    id: "connection-sync-approval",
    name: "Connection Sync Approval",
    description:
      "On-demand (enqueued by the connection-sync-approval reactor for every proposal transition into approved, pod-wide included). When the approved proposal is a connection's import.graph carrying data.connectionSync with keepSyncing on, and the approver owns the connection, ensures exactly one active `auto` governance rule targeting that connection (source_proposal_id lineage). Idempotent; no-op for every other proposal.",
    triggers: ["queue:connection-sync-approval"],
    outputs: [],
    category: "ai",
  },
  {
    id: "playbook-lessons-scanner",
    name: "Playbook Lessons Scanner",
    description:
      "Weekly (Mon 04:10 UTC). For every playbook with at least 3 graded closed runs in the last 90 days, reads the SAME scorecard the playbooks.scorecard door renders and finds the required criteria that failed — or that a person overrode the judge on — in 2+ of those runs. Asks the IS (/api/revise-lessons) for the FULL reconciled replacement list of a stage's lessons (contradictions replaced, duplicates merged, capped at MAX_STAGE_LESSONS) and files ONE PENDING playbook/update proposal per playbook that REPLACES stages[].lessons wholesale — never appends, never writes a playbook. Skips a playbook that already has an open playbook/update proposal, and skips it entirely when the IS cannot answer rather than proposing un-reconciled content. Payload carries the rationale and sourceSessionIds lineage.",
    triggers: ["cron:10 4 * * 1"],
    outputs: ["proposal.created"],
    category: "ai",
  },
  {
    id: "session-titler",
    name: "Session Titler",
    description:
      "Every 10min, names focus sessions nobody named. Backfills a derived name (no LLM) on untitled runs and captures; asks the IS (/api/session-title, cheapest tier) for ONE 3–6 word name for a work session or write receipt that has a real signal (message, proposal, output), and ONE outcome-aware rename when it closes with a summary. Never selects a human- or agent-chosen title (metadata.titleSource), and writes through a conditional UPDATE that re-checks the title + source it read, so a concurrent rename always wins. Playbook/automation runs keep their derived name. IS down ⇒ nothing stamped, retried next tick.",
    triggers: ["cron:*/10 * * * *"],
    outputs: [],
    category: "ai",
  },
  {
    id: "chat-turn-reaper",
    name: "Chat Turn Reaper",
    description:
      "Every 15min, fails chat_turns still status=running past 30 min (CHAT_TURN_STUCK_HOURS overrides) with error='stuck_timeout'. A running turn reads as an agent at work on every surface, so a dead one must not stay. Failsafe for mid-stream process crashes so the durable turn ledger never stays running forever; diagnose GLOBAL then sees them as failed (and as stuck while still running past its own threshold).",
    triggers: ["cron:*/15 * * * *"],
    category: "shared",
  },
  {
    id: "proactive-intelligence",
    name: "Proactive Intelligence (scan)",
    description:
      "proactive.scan assembles a candidate cluster (recent entities of one profile in a workspace) and hands it to the intelligence service, which runs the agent and emits a proposal or a proactive_post nudge. Reachable as an action a loop/automation invokes — no parallel per-event auto-trigger.",
    triggers: ["queue:proactive.scan"],
    category: "ai",
  },

  // ============================================================================
  // Table Workers (handle CRUD for database tables)
  // ============================================================================
  {
    id: "entities-worker",
    name: "Entities Worker",
    description:
      "Handles all entity CRUD operations (notes, tasks, projects, etc.)",
    triggers: [
      "entity.create.requested",
      "entity.update.requested",
      "entity.delete.requested",
    ],
    outputs: [
      "entity.create.validated",
      "entity.update.validated",
      "entity.delete.validated",
    ],
    category: "table",
  },
  {
    id: "documents-worker",
    name: "Documents Worker",
    description: "Handles document creation, versioning, and collaboration",
    triggers: [
      "document.create.requested",
      "document.update.requested",
      "document.delete.requested",
    ],
    outputs: [
      "document.create.validated",
      "document.update.validated",
      "document.delete.validated",
    ],
    category: "table",
  },
  {
    id: "messages-worker",
    name: "Messages Worker",
    description: "Handles conversation messages and chat threads",
    triggers: [
      "conversationMessages.create.requested",
      "conversationMessages.update.requested",
    ],
    outputs: [
      "conversationMessages.create.validated",
      "conversationMessages.update.validated",
    ],
    category: "table",
  },

  // ============================================================================
  // AI Workers (intelligent processing)
  // ============================================================================
  {
    id: "thought-analyzer",
    name: "Thought Analyzer",
    description: "AI-powered thought analysis and classification",
    triggers: ["entity.create.validated"],
    category: "ai",
  },
  {
    id: "insight-detector",
    name: "Insight Pattern Detector",
    description: "Detects patterns and generates insights from entities",
    triggers: ["entity.create.validated", "entity.update.validated"],
    category: "ai",
  },
  {
    id: "entity-embedding",
    name: "Entity Embedding Indexer",
    description: "Generates and indexes embeddings for semantic search",
    triggers: ["entity.create.validated", "entity.update.validated"],
    category: "ai",
  },
  {
    id: "document-passages",
    name: "Document Passages",
    description:
      "On each document create/update (trailing 60s debounce per document) and every 15min for documents whose passages trail their content revision: cuts the stored body into recall passages (markdown-core segmentPassages), embeds only the passages whose text changed through the IS batch endpoint, replaces the document's document_passages rows and re-embeds the entities that own the document. An unreadable body keeps its old passages and records the failure.",
    triggers: [
      "document.create.completed",
      "document.update.completed",
      "cron:*/15 * * * *",
    ],
    outputs: ["document_passages.upsert", "entity-embedding"],
    category: "ai",
  },
  {
    id: "page-preview",
    name: "Page Preview",
    description:
      "After an html page is created or its content changes (trailing 30s debounce per document): renders the stored page in the pod's headless browser with no network and keeps a small JPEG with that content (documents.metadata.pagePreviews). A failed render is recorded on metadata.pagePreviewError and never blocks a save.",
    triggers: ["document.create.completed", "document.update.completed"],
    outputs: [],
    category: "shared",
  },
  {
    id: "entity-media-copy",
    name: "Entity Media Copy",
    description:
      "On-demand (enqueued by the entity-media-copy reactor after an entity is created or updated — never at proposal time). Copies the external images the entity names (its profile's declared media property, or capture-provided media-urls) into the pod: SSRF-guarded streamed fetch (≤25 MB, png/jpeg/gif/webp by magic bytes), stored as a documents row with no second entity, recorded on systemData.media (deduped by sourceUrl); refusals land on systemData.mediaCopyFailures.",
    triggers: ["queue:entity-media-copy"],
    outputs: [],
    category: "shared",
  },
  {
    id: "ended-run-grade",
    name: "Ended Run Grading",
    description:
      "On-demand (enqueued when a playbook run the pod ran closes as done). Asks the AI judge once about the run's judge criteria nobody graded yet, through the session evaluation door. No capability runs. The outcome, or why it could not be graded, is kept on the session (metadata.endedRunGrade). Never a cancelled, failed or unstarted run. A run that ended before this shipped is graded only when an operator starts a batch (grade-old-runs).",
    triggers: ["queue:ended-run-grade"],
    outputs: ["session_evaluations.insert"],
    category: "ai",
  },
  {
    id: "goal-count",
    name: "Goal Count After an Approval",
    description:
      "On-demand (enqueued when a person approves a proposal of a run filed in an open goal that has counted checks). About 30 seconds later the goal's counted checks are measured again, once for approvals in a row; a grade is written only when the answer changed, and the hourly sweep is the floor.",
    triggers: ["queue:goal-count"],
    outputs: ["session_evaluations.insert"],
    category: "shared",
  },

  // ============================================================================
  // Shared Workers (cross-cutting concerns)
  // ============================================================================
  {
    id: "pagerank-centrality",
    name: "PageRank Centrality",
    description:
      "Every 6h (and on startup), recomputes a global PageRank over each user's relations graph and UPSERTs the per-entity score into entity_centrality. Horizon reads it as its centrality signal C. In-memory, one batched edge read per user, bounded iterations.",
    triggers: ["cron:20 */6 * * *"],
    outputs: ["entity_centrality.upsert"],
    category: "shared",
  },
  {
    id: "pod-hygiene-cleanup-pack",
    name: "Pod Hygiene Cleanup Pack",
    description:
      "Weekly (Mon 04:20 UTC, before the 06:00 night shift). Files ONE pending pod_hygiene/cleanup_pack per human owner: idle stale work sessions to close, unused kinds to retire, asks left owed on ended or stale sessions to withdraw, and producer-backed automations that never ran to archive (the automation-health warden's rule). The owner leaves items out one by one; nothing applies until they approve. Supersedes an undecided pack after 7 days.",
    triggers: ["cron:20 4 * * 1"],
    outputs: ["proposal.created"],
    category: "shared",
  },
  {
    id: "librarian-archiver",
    name: "Librarian Project Archiver",
    description:
      "Daily at 03:45 UTC, proposes archival of stale ACTIVE projects (>30 days old with zero belongs_to_project members and zero project_members). Files one PENDING project/archive proposal per project; never auto-archives.",
    triggers: ["cron:45 3 * * *"],
    outputs: ["proposal.created"],
    category: "shared",
  },
  {
    id: "library-light-read",
    name: "Library Light Read",
    description:
      "On save of a Library item: reads its text cheaply (public page, typed text, file extract / OCR / transcript under a daily per-person AI budget), writes a short summary and action chips (date, receipt, contact, task) to documents.metadata.importRead, and indexes it for search. Never structures or files anything. Over budget = an 'over budget' mark, read later by the hourly sweep.",
    triggers: ["queue:library-light-read", "cron:17 * * * *"],
    outputs: ["documents.metadata.importRead", "search-index"],
    category: "ai",
  },
  {
    id: "library-keep-alive",
    name: "Library Keep-Alive",
    description:
      "Daily at 04:23 UTC: archives Library items unseen for N days (default 90; ungrouped, never built — still searchable), offers the person's longest-waiting group as a weekly 'Build one group' suggestion, and resurfaces kept items that name a project worked on this week. Suggestions only (never pending proposals); a pod setting turns it off.",
    triggers: ["cron:23 4 * * *"],
    outputs: [
      "documents.metadata.importCuration.archivedAt",
      "notification.suggestion",
    ],
    category: "shared",
  },
  {
    id: "webhook-broker",
    name: "Webhook Broker",
    description: "Delivers events to external webhook subscribers",
    triggers: ["*"], // Subscribes to all events
    category: "shared",
  },
];

/**
 * Get all workers
 */
export function getAllWorkers(): WorkerMetadata[] {
  return workerRegistry;
}

/**
 * Get workers by category
 */
export function getWorkersByCategory(
  category: WorkerMetadata["category"]
): WorkerMetadata[] {
  return workerRegistry.filter((w) => w.category === category);
}

/**
 * Get workers that listen to a specific event type
 */
export function getWorkersForEvent(eventType: string): WorkerMetadata[] {
  return workerRegistry.filter(
    (w) => w.triggers.includes(eventType) || w.triggers.includes("*")
  );
}

/**
 * Get worker by ID
 */
export function getWorkerById(id: string): WorkerMetadata | undefined {
  return workerRegistry.find((w) => w.id === id);
}
