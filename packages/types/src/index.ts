/**
 * @synap/types - Shared Domain Types
 *
 * Core type definitions for the Synap ecosystem.
 * Used by frontend, backend, and Intelligence Hub.
 */

// Entity types
export * from "./entities/index.js";

// Document types
export * from "./documents/index.js";

// User and context types
export * from "./users/index.js";

// Template types
export * from "./templates/types.js";
export * from "./templates/schemas.js";

// Error types (browser-compatible)
export * from "./errors/index.js";

// Default Templates
export { notionLikeTemplate } from "./templates/notion-like.template.js";
export { classicNoteTemplate } from "./templates/classic-note.template.js";
export { wikiReferenceTemplate } from "./templates/wiki-reference.template.js";

// Workspaces
export * from "./workspaces/index.js";

// Views
export * from "./views/index.js";

// Relations
export * from "./relations/index.js";

// Preferences
export * from "./preferences/index.js";

// Realtime types (for WebSocket/collaboration)
export * from "./realtime/index.js";

// Hub Protocol (Intelligence Service contract)
export * from "./hub-protocol/index.js";

// Approvals
export * from "./approvals/index.js";

// Chat domain types
export * from "./chat/index.js";

// Universal Proposals
export * from "./proposals/index.js";

// Messages & Message Links
export * from "./messages/index.js";

// Profile System (Dynamic Entity Types)
export * from "./profiles/index.js";

// Vault (Secrets Management)
export * from "./vault/index.js";

// Unified event naming system (SubjectType, EventAction, EventPhase, EventName)
export {
  SUBJECT_TYPES,
  CONNECTOR_SUBJECT_TYPES,
  MESSAGE_ALIAS_PATTERNS,
  OBSERVATION_NAMESPACES,
  EVENT_ACTIONS,
  EVENT_PHASES,
  buildEventName,
  subjectTrigger,
  validateEventPattern,
  parseEventPattern,
} from "./events/unified.js";
export type {
  SubjectType,
  EventAction,
  EventPhase,
  EventName,
  EventPattern,
} from "./events/unified.js";

// The dev loop event contract (dev.pr_merged, ci.finished, dev.deployed …)
export * from "./events/dev-loop.js";
export * from "./events/host.js";
export * from "./events/pr-state.js";
export * from "./events/dev-hold.js";

// Automations (workflow DAGs)
export * from "./automations/index.js";

// Notifications (categories, priorities, statuses — browser-safe)
export * from "./notifications/index.js";

// Proactive AI Preferences
export * from "./proactive/index.js";

// Feed Types (RSS and Proactive)
export * from "./feeds/index.js";

// Import domain contracts
export * from "./imports/index.js";

// Guideline scope vocabulary (leaf module — browser/relay/pod safe)
export * from "./guidelines/index.js";

// External connect (integration registration/provision contracts)
export * from "./external-connect/index.js";

// Invitations
export * from "./invitations/index.js";

// Focus session lifecycle vocabulary (leaf module — browser/CLI safe)
export * from "./focus-sessions/index.js";

// AI Capture Routing Types — Single Source of Truth (Phase 2 Week 2 consolidation)
export * from "./capture-routing-types.js";

// Per-kind projection (pure, leaf module — browser/relay/CLI/IS safe)
export * from "./projection/index.js";

// Attention ladder — ONE ordering for any list of things that can go wrong
// (pure, leaf module — browser/relay/CLI/IS safe)
export * from "./attention-order.js";
