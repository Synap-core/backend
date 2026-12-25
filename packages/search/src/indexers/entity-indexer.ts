/**
 * Entity Indexer
 */

import { BaseIndexer } from "./base-indexer.js";
import type { SearchDocument } from "../types/index.js";
import { toSearchWorkspaceScope } from "../utils/workspace-scope.js";
import { buildEntityEmbeddingText } from "@synap/ai-embeddings";

interface Entity {
  id: string;
  title: string | null;
  content: string | null;
  /**
   * The entity's short summary — the `entities.preview` column, which the write
   * doors fill from a `description` input. Indexed as the search doc's
   * `description` field. (The row has no `description` column: reading one
   * left the field empty on every entity, so a note was never found by its
   * summary.)
   */
  preview: string | null;
  userId: string;
  workspaceId: string | null;
  /**
   * The space a POD-WIDE row was filed for (`entities.home_workspace_id`, set
   * only when `workspaceId` is NULL): its members may read it.
   */
  homeWorkspaceId?: string | null;
  projectId: string | null;
  type: string;
  tags: string[] | null;
  status: string | null;
  /**
   * Typed property values. Already present on the Drizzle row fetched by
   * IndexingService — we now serialize it into the searchable `content` so
   * keyword search matches property values (e.g. role="VP Product").
   */
  properties: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Live facet (role-profile) slugs attached to the entity (Kind+Facets).
   * Populated by IndexingService.fetchDocuments — an unfiltered lens (the
   * search doc is per-entity; visibility is enforced at query time elsewhere).
   */
  facetSlugs?: string[] | null;
  /**
   * Workspace ids of the entity's ACTIVE (non-deleted) facets — the role-as-lens
   * workspaces that grant a non-owner read. Populated by IndexingService alongside
   * `facetSlugs` (same batch pass, deletedAt-aware). Folded with the entity's own
   * `workspaceId` into the `visibleInWorkspaces` field the query floor filters on.
   */
  facetWorkspaceIds?: string[] | null;
  /**
   * Profile ids of the entity's live POD-WIDE roles (a facet with no workspace).
   * Populated by IndexingService in the same pass; indexed on a pod-wide row
   * only (`podSharedRoleIds`).
   */
  podWideRoleIds?: string[] | null;
}

export class EntityIndexer extends BaseIndexer<Entity> {
  collectionName = "entities";

  async toSearchDocument(entity: Entity): Promise<SearchDocument> {
    // Fold serialized property values into `content` (already a searchable
    // string field — no Typesense schema migration). Reuses the embedding
    // builder's filtering (skips _-keys, *Id keys, nulls, long/nested values),
    // so "VP Product" / "Paris" / "Q3" become keyword-matchable.
    const propsText = entity.properties
      ? buildEntityEmbeddingText({ properties: entity.properties })
      : "";
    const content =
      [entity.content, propsText].filter(Boolean).join("\n") || undefined;

    // Flatten identity handles/aliases into a searchable string[] so a lookup
    // by email/discord-handle/nickname finds the person (dedup + recall).
    const searchAliases = collectSearchAliases(entity.properties);

    // Visibility-parity floor: the workspace ids that grant a NON-OWNER read of
    // this entity — its own `workspaceId` (when non-null; a pod-wide/null entity
    // is owner-gated, not workspace-shared) ∪ the workspaces of its ACTIVE facets
    // (role-as-lens). Deduped. Detach soft-deletes the facet → IndexingService only
    // threads active facet workspaces here, so a revoked role drops its workspace
    // on the re-index detach triggers. Mirrors the DB `accessScopeWhere` floor's
    // workspace-membership + facetLens branches.
    const visibleInWorkspaces = [
      ...new Set(
        [entity.workspaceId, ...(entity.facetWorkspaceIds ?? [])].filter(
          (w): w is string => typeof w === "string" && w.length > 0
        )
      ),
    ];

    const doc: SearchDocument = {
      id: entity.id,
      title: entity.title ?? undefined,
      content,
      description: entity.preview || undefined,
      userId: entity.userId,
      workspaceId: toSearchWorkspaceScope(entity.workspaceId),
      // Home-space visibility (`homeSpaceSharedWhere`): pod-wide rows only.
      homeWorkspaceId:
        entity.workspaceId === null && entity.homeWorkspaceId
          ? entity.homeWorkspaceId
          : undefined,
      // Role sharing (`podSharedFacetWhere`): pod-wide rows only.
      podSharedRoleIds:
        entity.workspaceId === null && entity.podWideRoleIds?.length
          ? entity.podWideRoleIds
          : undefined,
      projectId: entity.projectId || undefined,
      entityType: entity.type,
      tags: entity.tags || undefined,
      status: entity.status || undefined,
      facetSlugs:
        entity.facetSlugs && entity.facetSlugs.length > 0
          ? entity.facetSlugs
          : undefined,
      visibleInWorkspaces:
        visibleInWorkspaces.length > 0 ? visibleInWorkspaces : undefined,
      searchAliases: searchAliases.length > 0 ? searchAliases : undefined,
      createdAt: this.toTimestamp(entity.createdAt),
      updatedAt: this.toTimestamp(entity.updatedAt),
      // Ranking signals (TODO: implement analytics)
      viewCount: 0,
      lastAccessedAt: undefined,
    };

    this.validateDocument(doc);
    return doc;
  }
}

/** Flatten `email` + `discord-handle` + `aliases[]` into a deduped string[]. */
function collectSearchAliases(
  properties: Record<string, unknown> | null
): string[] {
  if (!properties) return [];
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && v.trim()) out.push(v.trim());
    else if (Array.isArray(v))
      for (const item of v)
        if (typeof item === "string" && item.trim()) out.push(item.trim());
  };
  push(properties.email);
  push(properties["discord-handle"]);
  push(properties.aliases);
  return [...new Set(out)];
}
