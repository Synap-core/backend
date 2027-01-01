/**
 * Document rows on the wire — `documents`, `document_versions`,
 * `document_sessions` as the pod reads and inserts them.
 *
 * The pod's types are inferred from its drizzle tables; this package cannot see
 * those tables, so the wire shape is declared here and `@synap/database` proves
 * it equal to the inferred one (`src/wire-parity/documents.ts`): a column added
 * on one side only fails the database build.
 */

import type { LensScope } from "../lens/scope.js";

/** Who created a row (`created_by_kind`, the shared provenance vocabulary). */
export type ProvenanceKind = "human" | "ai_agent" | "system";

/**
 * What a `document_versions` row is (0533): a draft, or a release a person
 * promoted. NULL on the row means a draft (every row written before 0533).
 */
export type DocumentVersionKind = "draft" | "release";

export interface Document {
  id: string;
  userId: string;
  workspaceId: string | null;
  title: string;
  type: string;
  language: string | null;
  storageUrl: string | null;
  storageKey: string | null;
  size: number;
  mimeType: string | null;
  currentVersion: number;
  lastSavedVersion: number;
  workingState: string | null;
  workingStateUpdatedAt: Date | null;
  contentRevision: number;
  workingStateRevision: number | null;
  metadata: unknown;
  /** What a person edits when the body is its printed result (0600): a deck. Never in a read's answer. */
  structure: Record<string, unknown> | null;
  /** What a made page remembers it shows (0618). Never in a read's answer. */
  follows: Record<string, unknown> | null;
  /** The living document's scope (0387, Generative UI contract 3); null = its space, else the pod. */
  scope: LensScope | null;
  /** The automation bound to refresh it (0387, decision D4), or null. */
  refreshAutomationId: string | null;
  /** The current release: a `document_versions` row id (0533), or null. */
  releasedVersionId: string | null;
  createdByKind: ProvenanceKind | null;
  createdByUserId: string | null;
  agentUserId: string | null;
  sourceProposalId: string | null;
  correlationId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface NewDocumentVersion {
  id?: string;
  documentId: string;
  version: number;
  content: string;
  storageUrl?: string | null;
  storageKey?: string | null;
  size?: number;
  mimeType?: string | null;
  /** `Document.structure` as it stood with this body (0600). */
  structure?: Record<string, unknown> | null;
  /** `Document.follows` as it stood with this body (0618). */
  follows?: Record<string, unknown> | null;
  author: "system" | "user" | "ai";
  authorId: string;
  message?: string | null;
  checksum?: string | null;
  kind?: DocumentVersionKind | null;
  releaseNumber?: number | null;
  label?: string | null;
  releasedBy?: string | null;
  releasedAt?: Date | null;
  createdAt?: Date;
}

export interface DocumentSession {
  id: string;
  documentId: string;
  userId: string;
  channelId: string;
  isActive: boolean;
  activeCollaborators: unknown;
  startedAt: Date;
  endedAt: Date | null;
}

export interface NewDocumentSession {
  id?: string;
  documentId: string;
  userId: string;
  channelId: string;
  isActive?: boolean;
  activeCollaborators?: unknown;
  startedAt?: Date;
  endedAt?: Date | null;
}
