/**
 * Agent Indexer
 *
 * The row is the `agents` table's, joined with its actor user's `userType`
 * and `createdByUserId` (IndexingService.fetchAgentRows): the human who owns
 * a person's adjunct is the creator of its agent-user, never `agents.userId`
 * (that is the actor), the same rule as `ownAdjunctFilter`.
 */

import { BaseIndexer } from "./base-indexer.js";
import type { SearchDocument } from "../types/index.js";
import { toSearchWorkspaceScope } from "../utils/workspace-scope.js";

export interface AgentIndexRow {
  id: string;
  name: string;
  slug: string | null;
  description: string | null;
  ownerType: string | null;
  /** The agent's own user (the actor); NULL for an autonomous-only agent. */
  userId: string | null;
  active: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  /** Joined: the actor user's `userType`. */
  actorUserType: string | null;
  /** Joined: the actor user's `createdByUserId`. */
  actorCreatedByUserId: string | null;
}

/**
 * The person whose own adjunct this agent is, or undefined: an agent owned
 * by a person (`ownerType` user) whose actor is an agent-user that person
 * created. Mirrors `ownAdjunctFilter` (agent-identity-service).
 */
export function agentOwnerUserId(row: AgentIndexRow): string | undefined {
  if (row.ownerType !== "user") return undefined;
  if (row.actorUserType !== "agent") return undefined;
  return row.actorCreatedByUserId ?? undefined;
}

export class AgentIndexer extends BaseIndexer<AgentIndexRow> {
  collectionName = "agents";

  async toSearchDocument(agent: AgentIndexRow): Promise<SearchDocument> {
    const doc: SearchDocument = {
      id: agent.id,
      name: agent.name,
      slug: agent.slug || undefined,
      description: agent.description || undefined,
      ownerType: agent.ownerType || undefined,
      userId: agent.userId || undefined,
      ownerUserId: agentOwnerUserId(agent),
      // Agents have no space: the pod-wide marker, never an invented space.
      workspaceId: toSearchWorkspaceScope(null),
      active: agent.active ?? undefined,
      createdAt: this.toTimestamp(agent.createdAt),
      updatedAt: this.toTimestamp(agent.updatedAt),
      usageCount: 0, // TODO: Track from analytics
      lastAccessedAt: undefined,
    };

    this.validateDocument(doc);
    return doc;
  }
}
