/**
 * Agents Collection Schema
 *
 * An agent is POD-WIDE: the `agents` table has no workspace column, and a
 * built-in (ownerType system / provider) has no owner either (`userId` NULL
 * for an autonomous-only registry agent). So every field a pod-wide row can
 * lack is optional: a required `workspaceId` rejected all 36 agents of the
 * founder's pod at the 3 Dec 2026 reindex (finding 2d40acc3).
 *
 * The visibility floor mirrors the agents catalog (`visibleAgentFilter`):
 * the shared built-ins (`ownerType` system / provider) for everyone, a
 * person's own adjuncts (`ownerUserId`, the human who created the agent's
 * user) for that person.
 */

import type { CollectionCreateSchema } from "../types/index.js";

export const agentsCollectionSchema: CollectionCreateSchema = {
  name: "agents",
  fields: [
    // Required fields
    { name: "id", type: "string", facet: false },
    { name: "name", type: "string" },
    { name: "createdAt", type: "int64", index: true },
    { name: "updatedAt", type: "int64", index: true },

    // Optional fields
    { name: "ownerType", type: "string", facet: true, optional: true },
    // The agent's own user (the actor), when it has one.
    {
      name: "userId",
      type: "string",
      facet: true,
      index: true,
      optional: true,
    },
    // The human whose adjunct this is (ownerType user only).
    { name: "ownerUserId", type: "string", facet: true, optional: true },
    // Always the pod-wide marker (`toSearchWorkspaceScope(null)`), so a
    // space-scoped search still finds agents; optional all the same.
    {
      name: "workspaceId",
      type: "string",
      facet: true,
      index: true,
      optional: true,
    },
    { name: "slug", type: "string", optional: true },
    { name: "description", type: "string", optional: true },
    { name: "active", type: "bool", facet: true, optional: true },

    // Ranking signals
    { name: "usageCount", type: "int32", optional: true },
    { name: "lastAccessedAt", type: "int64", optional: true },
  ],
  default_sorting_field: "updatedAt",
  enable_nested_fields: false,
};
