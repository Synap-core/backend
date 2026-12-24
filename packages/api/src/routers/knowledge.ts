/**
 * Knowledge Router — the query-understanding brain, exposed over tRPC.
 *
 * A THIN wrapper over the `ask` service (services/knowledge/ask.ts) — the ONE
 * principled query router in the ecosystem (4-substrate classification, profile
 * type inference, hybrid Typesense+pgvector retrieval, glass-box routing). The
 * hub REST `POST /knowledge/search` already exposes this to service callers;
 * this router opens the SAME door to first-party tRPC surfaces (browser palette,
 * relay, Raycast) so no surface ever grows its own natural-language parser.
 *
 * Semantics mirror the hub REST door (rest/knowledge.ts): userId is the
 * authenticated caller; `workspaceId` is the lens — it NARROWS recall, and a
 * null/absent lens means pod-wide (the caller's full floor). The lens is carried,
 * never forced. An AGENT's declared focus only boosts (resolveKnowledgeLens);
 * a person has none. `parseOnly` returns just the understanding + routing (no
 * retrieval) for a caller that needs to route a query before fetching results.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure } from "../trpc.js";
import { ask } from "../services/knowledge/index.js";
import {
  ASK_DETAILS,
  synthesizeAnswer,
} from "../services/knowledge/synthesize.js";
// ONE lens + catalog resolution shared with the Hub and MCP answer doors — so
// `search` and `answer` here, and every other door, agree on what a caller may
// see AND on the vocabulary a pod-wide question is type-inferred against.
import { resolveKnowledgeLens } from "../services/knowledge/resolve-lens.js";
import {
  FIND_CATALOGS,
  findForCaller,
} from "../services/capabilities/find-intent.js";

export const knowledgeRouter = router({
  /**
   * Route a natural-language query across the knowledge substrates and return
   * the matches per substrate PLUS the glass-box understanding (inferred profile
   * types, property/temporal hints) and routing. Pass `parseOnly` to get just
   * the understanding without running retrieval.
   */
  search: protectedProcedure
    .input(
      z.object({
        query: z.string().min(1).max(2000),
        /**
         * Lens — narrows recall to this workspace. Null/absent = pod-wide (the
         * caller's full floor). Silently intersected with the caller's access,
         * so a non-member id degrades to pod-wide rather than leaking.
         */
        workspaceId: z.string().uuid().nullable().optional(),
        limit: z.number().min(1).max(100).optional(),
        /** Return only the understanding + routing (no retrieval). */
        parseOnly: z.boolean().optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const {
        workspaceId: lensWs,
        catalog,
        focus,
      } = await resolveKnowledgeLens(ctx.userId, input.workspaceId, {
        agentUserId: ctx.agentUserId,
      });

      return ask({
        query: input.query,
        userId: ctx.userId,
        workspaceId: lensWs,
        focus,
        limit: input.limit,
        catalog,
        parseOnly: input.parseOnly || undefined,
      });
    }),

  /**
   * FIND — "what is there for this?", by its words: runnable verbs, intents,
   * playbooks, spaces, and every object that can be OPENED (skills and rules,
   * automations, sessions, goals, projects, views, documents), each row with
   * its `open` link. The SAME service `synap_find` (MCP) calls, through the
   * same read floor (`findForCaller`), so the UI search doors (browser ⌘K,
   * relay) and agents get one answer. `search`/`answer` above recall CONTENT
   * (entities, runbooks, captures, the Library); this finds THINGS.
   *
   * ABSENT ≠ EMPTY per catalog: a block missing from the result was not
   * searched; `matches: []` was searched and nothing fit; `error` means that
   * catalog's read failed.
   */
  find: protectedProcedure
    .input(
      z.object({
        query: z.string().trim().min(1).max(2000),
        /** Lens. Null/absent = pod altitude. A space you cannot read is FORBIDDEN. */
        workspaceId: z.string().uuid().nullable().optional(),
        /** Which catalogs to search. Omit for all. */
        catalogs: z.array(z.enum(FIND_CATALOGS)).min(1).optional(),
        /** Max matches per catalog (default 5). */
        limit: z.number().int().min(1).max(25).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const found = await findForCaller({
        intent: input.query,
        workspaceId: input.workspaceId ?? null,
        userId: ctx.userId,
        ...(ctx.agentUserId ? { agentUserId: ctx.agentUserId } : {}),
        ...(input.catalogs ? { catalogs: input.catalogs } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
      });
      if (!found.ok) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `No access to workspace ${found.forbidden}`,
        });
      }
      return found.result;
    }),

  /**
   * Tier-2 read: retrieve, then SYNTHESIZE one direct answer over the matches.
   *
   * `search` returns raw matches; this returns a sentence plus the sources it
   * drew from. The hub REST `POST /knowledge/answer` has exposed exactly this
   * to service callers for a while — it is the Intelligence-Service door, so a
   * first-party app could not use it, and Relay's "ask" had no way to be
   * anything but a search box. This opens the SAME service pair (`ask` then
   * `synthesizeAnswer`) to tRPC surfaces. No second retrieval path, no second
   * prompt.
   *
   * `answer` is NULLABLE by contract, and that is load-bearing: when synthesis
   * is unavailable the sources are still returned, so the caller degrades to
   * showing matches rather than showing nothing. A UI must render the sources
   * whether or not the sentence arrived, and must never present an absent
   * answer as "nothing found" — those are different facts.
   */
  answer: protectedProcedure
    .input(
      z.object({
        query: z.string().min(1).max(2000),
        /** Lens — narrows recall. Null/absent = pod-wide (caller's floor). */
        workspaceId: z.string().uuid().nullable().optional(),
        /**
         * Project lens (a project's id), as Hub `POST /knowledge/answer` takes
         * it: pure narrowing, orthogonal to `workspaceId` (`AskParams`). The
         * command bar on a project's page asks with it (frame `ask.answer`).
         */
        projectId: z.string().uuid().nullable().optional(),
        limit: z.number().min(1).max(100).optional(),
        /** sources | brief | full (default) — see `AskDetail`. */
        detail: z.enum(ASK_DETAILS).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const {
        workspaceId: lensWs,
        catalog,
        focus,
      } = await resolveKnowledgeLens(ctx.userId, input.workspaceId, {
        projectId: input.projectId ?? null,
        agentUserId: ctx.agentUserId,
      });

      const result = await ask({
        query: input.query,
        userId: ctx.userId,
        workspaceId: lensWs,
        projectId: input.projectId ?? null,
        focus,
        limit: input.limit,
        catalog,
        detail: input.detail,
      });

      // Pending count is forwarded so a query that matches the caller's own
      // un-approved captures cannot come back "no information found" while a
      // non-empty pending block sits right beside it.
      const synthesis = await synthesizeAnswer(
        result.answers,
        input.query,
        result.routedTo,
        lensWs,
        result.pending?.matches?.length ?? 0,
        // Degradation must reach the prose on EVERY door, not just one —
        // a parameter with a single producer is the severance this repo keeps
        // re-finding.
        result.degraded ?? [],
        input.detail,
        result.queue
      );

      return {
        answer: synthesis.answer,
        /** Which answer this is (sources | brief | full); absent on failure. */
        detail: synthesis.detail,
        sources: synthesis.sources,
        routedTo: synthesis.routedTo,
        /** True when retrieval succeeded but synthesis did not. */
        synthesisFailed: Boolean(synthesis.error),
        /**
         * Retrieval-health tags forwarded from `ask()` — substrates that
         * errored, plus `semantic:vector-down` when the embedding provider was
         * down and the semantic leg ran keyword-only (measurably thinner
         * recall). Without this a caller cannot tell a thin answer from a
         * healthy one, which is exactly the distinction the REST door already
         * publishes. Same field name, same meaning.
         */
        degraded: result.degraded,
        /**
         * The retrieval engine's own CRAG verdict, forwarded rather than
         * re-derived. The client used to infer "we cannot tell" from
         * `degraded.length > 0`, which is a WEAKER copy of a judgement this
         * service already makes: a hand-maintained projection of a value the
         * producer owns is a fork with a countdown. `degraded` stays — it says
         * WHY retrieval was thin; `verdict` says how much to trust the result.
         */
        verdict: result.verdict,
        /**
         * What recall ran under: `filter` (the scope passed), `boost` (an
         * agent's declared focus, re-ordering only; a person has none).
         */
        lens: result.lens,
        /**
         * WHY synthesis failed, not merely THAT it did. `synthesisFailed` above
         * is the boolean this collapses out of, kept because callers already
         * branch on it; a surface that can only say "something went wrong" has
         * to guess between an outage and a refusal.
         */
        failureClass: synthesis.failureClass,
        /**
         * Present only when synthesis failed and runbooks matched: the
         * opening of each (at most 3, 600 chars), so the guidance survives
         * the AI answer layer being down. Same field on every door. An
         * optional key, so a client's typed mock of this answer need not
         * spell it.
         */
        ...(synthesis.excerpts ? { excerpts: synthesis.excerpts } : {}),
        /**
         * Present only when source items were dropped to fit the model budget
         * (`{ omitted, total }`). An answer synthesized from a truncated source
         * set, rendered as if it were complete, is the same dishonesty as
         * reporting a match count as a run count.
         */
        truncated: synthesis.truncated,
        /**
         * Present only when retrieval matched records that were REPLACED
         * (`supersededBy` set): they are left out of the answer and of
         * `sources`, and listed here with the id of their replacement.
         */
        superseded: synthesis.superseded,
        /**
         * Where the asked-about kinds live (`ask()`'s spaces hint): the member
         * spaces holding them, or `{ status: "unavailable" }` when that read
         * failed. Absent when no kind was understood. Same field on every door.
         */
        spaces: result.spaces,
        /** What is waiting on the person; queue-type questions only. */
        queue: result.queue,
      };
    }),
});
