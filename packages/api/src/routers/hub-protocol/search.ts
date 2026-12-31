/**
 * Hub Protocol - Search Router
 *
 * Handles all search operations using Search Service (Typesense)
 */

import { z } from "zod";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import {
  and,
  entities,
  eq,
  inArray,
  isNull,
  or,
  readPodEmbeddingModel,
} from "@synap/database";
import { intelligenceHubClient } from "../../clients/intelligence-hub.js";
import { config } from "@synap-core/core";
import { SEARCH_COLLECTIONS, indexCollection } from "./search-collections.js";
import { withoutUnlistableEntityHits } from "../../services/retrieval/listable-search-hits.js";
import {
  searchPrincipal,
  withinReadFloor,
} from "../../services/retrieval/readable-search-hits.js";
import { nearestReadableRecords } from "../../services/retrieval/nearest-readable-records.js";
import { withinGrantSearchHits } from "../../services/retrieval/grant-bounded-search-hits.js";

export const searchRouter = router({
  /**
   * Unified search using Search Service (Typesense)
   * Requires: hub-protocol.read scope
   *
   * Replaces simple ILIKE search with Typesense for better relevance
   */
  search: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        query: z.string().min(1).max(500),
        workspaceId: z.string().optional(),
        collections: z.array(z.enum(SEARCH_COLLECTIONS)).optional(),
        limit: z.number().min(1).max(100).default(20),
        page: z.number().min(1).default(1),
      })
    )
    .query(async ({ input, ctx }) => {
      const { searchService } = await import("@synap/search");

      // THE listing rule over raw hits (probe + demo rows) — Hub REST
      // GET /entities?q=, the CLI and agents read this door.
      const response = await searchService.search({
        query: input.query,
        // SECURITY: search by the AUTHENTICATED owner, never the request's
        // userId (that let any hub-read key read another user's whole index).
        userId: ctx.userId as string,
        workspaceId: input.workspaceId,
        collections: input.collections?.map(indexCollection),
        limit: input.limit,
        page: input.page,
      });
      // THE grant bound: a key whose grant narrows anything keeps only the
      // entity hits its grant reads (re-read through the entity floor) and no
      // count, facet or non-entity hit (grant-bounded-search-hits.ts). An
      // unfenced caller is answered unchanged.
      return await withinGrantSearchHits(
        await withoutUnlistableEntityHits(response, searchPrincipal(ctx)),
        ctx.userId as string
      );
    }),

  /**
   * Search within specific collection
   * Requires: hub-protocol.read scope
   */
  searchCollection: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        collection: z.enum(SEARCH_COLLECTIONS),
        query: z.string().min(1).max(500),
        workspaceId: z.string().optional(),
        limit: z.number().min(1).max(100).default(20),
        page: z.number().min(1).default(1),
      })
    )
    .query(async ({ input, ctx }) => {
      const { searchService } = await import("@synap/search");

      const response = await searchService.searchCollection(
        indexCollection(input.collection),
        input.query,
        {
          // SECURITY: search by the AUTHENTICATED owner, never the request's
          // userId (that let any hub-read key read another user's whole index).
          userId: ctx.userId as string,
          workspaceId: input.workspaceId,
          limit: input.limit,
          page: input.page,
        }
      );
      // THE listing rule over raw hits (no-op for non-entity collections).
      return await withoutUnlistableEntityHits(response, searchPrincipal(ctx));
    }),

  /**
   * Search entities (legacy - delegates to unified search)
   * Requires: hub-protocol.read scope
   * @deprecated Use search() instead for better relevance
   */
  searchEntities: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        query: z.string(),
        /** Profile slug filter (canonical) — any system or workspace profile. */
        profileSlug: z.string().optional(),
        /**
         * @deprecated Narrow enum filter; use profileSlug for custom profiles.
         * If both are set, profileSlug wins.
         */
        type: z
          .enum([
            "note",
            "task",
            "document",
            "project",
            "contact",
            "meeting",
            "idea",
          ])
          .optional(),
        limit: z.number().min(1).max(100).default(20),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // Use Search Service for better relevance
      const { searchService } = await import("@synap/search");

      const results = await withoutUnlistableEntityHits(
        await searchService.searchCollection("entities", input.query, {
          // SECURITY: search by the AUTHENTICATED owner, never the request's
          // userId (that let any hub-read key read another user's whole index).
          userId: ctx.userId as string,
          workspaceId: input.workspaceId,
          limit: input.limit,
        }),
        searchPrincipal(ctx)
      );

      const slug = input.profileSlug ?? input.type ?? undefined;

      let filteredResults = results.results;
      if (slug) {
        filteredResults = results.results.filter(
          (r) => r.document?.entityType === slug
        );
      }

      return {
        entities: filteredResults.map((r) => r.document).filter(Boolean),
      };
    }),

  /**
   * Search documents via Typesense (full-text search with relevance ranking)
   * Requires: hub-protocol.read scope
   */
  searchDocuments: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        query: z.string(),
        type: z.enum(["text", "markdown", "code", "pdf", "docx"]).optional(),
        limit: z.number().min(1).max(50).default(10),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const { searchService } = await import("@synap/search");

      const searchResults = await withinReadFloor(
        await searchService.searchCollection("documents", input.query, {
          // SECURITY: search by the AUTHENTICATED owner, never the request's
          // userId (that let any hub-read key read another user's whole index).
          userId: ctx.userId as string,
          workspaceId: input.workspaceId,
          limit: input.limit,
        }),
        searchPrincipal(ctx)
      );

      let docs = searchResults.results
        .map((r) => r.document)
        .filter(Boolean) as Array<{
        id: string;
        title: string;
        type: string;
        language?: string;
        updatedAt: string;
        createdAt: string;
      }>;

      if (input.type) {
        docs = docs.filter((d) => d.type === input.type);
      }

      return {
        documents: docs.map((d) => ({
          id: d.id,
          title: d.title,
          type: d.type,
          language: d.language,
          updatedAt: d.updatedAt,
          createdAt: d.createdAt,
        })),
      };
    }),

  /**
   * Vector search (semantic search across entities + documents)
   * Requires: hub-protocol.read scope
   */
  vectorSearch: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        query: z.string(),
        types: z.array(z.string()).optional(),
        limit: z.number().min(1).max(50).default(10),
        workspaceId: z.string().uuid().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      // Skip vector search on shared pods (no workspace-level isolation in pgvector)
      if (!config.server.vectorSearchEnabled) {
        return { results: [], embeddingGenerated: false };
      }

      // 1. Generate embedding for query
      let embedding: number[];
      try {
        embedding = await intelligenceHubClient.generateEmbedding(
          input.query,
          await readPodEmbeddingModel()
        );
      } catch (error) {
        console.error("Failed to generate embedding:", error);
        // Return empty results if embedding fails
        return {
          results: [],
          embeddingGenerated: false,
        };
      }

      // 2. The nearest records the caller may read
      const records = await nearestReadableRecords({
        userId: ctx.userId as string,
        embedding,
        limit: input.limit,
        where: and(
          input.types ? inArray(entities.type, input.types) : undefined,
          input.workspaceId
            ? or(
                eq(entities.workspaceId, input.workspaceId),
                isNull(entities.workspaceId)
              )
            : undefined
        ),
      });

      return {
        results: records.map((r) => ({
          id: r.id,
          type: r.type,
          title: r.title,
          preview: r.preview,
          similarity: r.similarity,
          createdAt: r.createdAt,
        })),
        embeddingGenerated: true,
      };
    }),
});
