/**
 * Hub Protocol - Proposals Router
 *
 * Allows Intelligence Hub to manage proposals on behalf of users.
 * Key operation: AI can update (revise) a pending proposal it created,
 * without re-running the full event pipeline.
 */

import { z } from "zod";
import { router } from "../../trpc.js";
import { scopedProcedure } from "../../middleware/api-key-auth.js";
import { db, proposals, eq, and, desc, count, inArray } from "@synap/database";
import type { SQL } from "drizzle-orm";
import { ProposalStatus } from "@synap/database/schema";
import {
  proposalIdsFilterSchema,
  proposalIdsWhere,
  proposalRecipientWhere,
  proposalUserFloor,
} from "../proposals/scope-conditions.js";
import { resolveViewerReviewVerdicts } from "../proposals/review-authority.js";
import { rosterReadFor } from "../../access/session-visibility.js";
import { redactUnreadableSessionTargets } from "../../services/proposals/session-content-redaction.js";
import { mergeProposalRevision } from "../../services/proposals/proposals-service.js";
import {
  PROPOSAL_STATUS_FILTERS,
  revisionReplyFields,
  withProposalClass,
  type ProposalStatusFilter,
} from "./rest/_codecs/proposal.js";
import {
  resolveProposalSetups,
  withProposalSetup,
} from "../../services/proposals/proposal-setup.js";
import {
  proposalWaitsFields,
  resolveProposalWaits,
} from "../../services/proposals/proposal-waits.js";
import {
  newestSetAsideUntil,
  proposalFateFields,
} from "../../services/proposals/proposal-fate.js";

/** Filter string → the stored `proposals.status` value ("all" = no filter). */
export const PROPOSAL_STATUS_BY_FILTER = {
  pending: ProposalStatus.PENDING,
  approved: ProposalStatus.APPROVED,
  rejected: ProposalStatus.REJECTED,
  auto_approved: ProposalStatus.AUTO_APPROVED,
  reverted: ProposalStatus.REVERTED,
  approval_failed: ProposalStatus.APPROVAL_FAILED,
  withdrawn: ProposalStatus.WITHDRAWN,
  expired: ProposalStatus.EXPIRED,
} as const satisfies Record<
  Exclude<ProposalStatusFilter, "all">,
  ProposalStatus
>;

/**
 * The newest matching rows a `decidable: "me"` list judges. Who may decide a
 * request is the review ladder's answer (the space's policy, the session and
 * the records it names, what an approval would do), not a column, so it cannot
 * be a SQL COUNT. Past this many rows the reply says its total is a floor.
 */
export const DECIDABLE_SCAN_LIMIT = 1000;
/** Rows read and judged at once: `data` can be large. */
const DECIDABLE_SCAN_CHUNK = 200;

type ReviewVerdicts = Awaited<ReturnType<typeof resolveViewerReviewVerdicts>>;

/**
 * Of the rows `where` admits, newest first, the ids the viewer may decide, with
 * their verdicts. The ids are read once, so the total and every page come from
 * one order.
 */
async function decidableIds(
  where: SQL | undefined,
  viewer: { userId: string; roster: boolean }
): Promise<{ ids: string[]; verdicts: ReviewVerdicts; exact: boolean }> {
  const found = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(where)
    .orderBy(desc(proposals.createdAt), desc(proposals.id))
    .limit(DECIDABLE_SCAN_LIMIT + 1);
  const exact = found.length <= DECIDABLE_SCAN_LIMIT;
  const scanned = found.slice(0, DECIDABLE_SCAN_LIMIT).map((r) => r.id);
  const verdicts: ReviewVerdicts = new Map();
  for (let i = 0; i < scanned.length; i += DECIDABLE_SCAN_CHUNK) {
    const rows = await db
      .select({
        id: proposals.id,
        workspaceId: proposals.workspaceId,
        // read-guard: the review ladder reads the whole payload (every record it names decides who may), 200 rows at a time, 1000 at most
        data: proposals.data,
        agentUserId: proposals.agentUserId,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        sessionId: proposals.sessionId,
        proposalType: proposals.proposalType,
        projectId: proposals.projectId,
        // Whose a personal request is: the ladder reads both.
        subjectUserId: proposals.subjectUserId,
        createdBy: proposals.createdBy,
      })
      .from(proposals)
      .where(inArray(proposals.id, scanned.slice(i, i + DECIDABLE_SCAN_CHUNK)));
    for (const [id, verdict] of await resolveViewerReviewVerdicts({
      ...viewer,
      rows,
    })) {
      verdicts.set(id, verdict);
    }
  }
  return {
    ids: scanned.filter((id) => verdicts.get(id)?.viewerCanReview),
    verdicts,
    exact,
  };
}

export const proposalsRouter = router({
  /**
   * List proposals for a user/workspace
   * Requires: hub-protocol.read scope
   */
  listProposals: scopedProcedure(["hub-protocol.read"])
    .input(
      z.object({
        userId: z.string(),
        workspaceId: z.string().uuid().optional(),
        targetType: z
          .enum(["document", "entity", "relation", "workspace", "view"])
          .optional(),
        status: z.enum(PROPOSAL_STATUS_FILTERS).default("pending"),
        // Filter to a single focus session's proposals — the REST mirror of the
        // tRPC `proposals.list` sessionId filter, so external/BYOA agents can ask
        // "what has the AI proposed inside this session" without a tRPC client.
        sessionId: z.string().uuid().optional(),
        // Resolve a known batch (a notification, an app's pinned rows) through
        // the SAME floored list — the filter shared with tRPC `proposals.list`.
        // It only narrows: an id outside the caller's floor or grant is
        // omitted, never an error that would confirm it exists.
        proposalIds: proposalIdsFilterSchema.optional(),
        // Only the intent actions sent to this person or company (an app's
        // or an agent's send waiting for approval, on that lead's page).
        recipient: z.string().uuid().optional(),
        // A PERSON reads (their own app sign-in, their CLI): each row says
        // whether they may decide it. The REST door sets it; an agent's key
        // never does (an agent approves nothing), and its list is unchanged.
        forPerson: z.boolean().default(false),
        // Only what that person may decide. `total` counts the same rows.
        decidable: z.literal("me").optional(),
        // Bounded, and paired with `offset` + a `total` in the result. Before
        // this, `limit` had no ceiling, there was no `offset` at all, and the
        // response carried no count — so every caller rendered `items.length`
        // as if it were the number of pending decisions. Three surfaces showed
        // three different totals for one question (322 / 100 / 50), two of them
        // page sizes wearing a total's clothes, and rows past the first page
        // were unreachable through this door entirely.
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      // The SAME user floor `proposals.list` / `proposals.groups` / `signals`
      // build (`proposalUserFloor`, routers/proposals/scope-conditions.ts) —
      // LENS ∪ OWNERSHIP. Without a floor at all, the optional-workspaceId
      // filter degrades to a null-where that returns EVERY proposal on the pod
      // (all users, all workspaces).
      //
      // The floor is kept as its own condition and `workspaceId` is AND-ed on
      // top, rather than passing the three-state through
      // `buildProposalScopeConditions`: that builder REPLACES the floor with an
      // equality when a concrete workspace is named, which is safe only because
      // its tRPC callers separately run the `assertProposalWorkspaceRead`
      // editor+ gate. This door has no such gate, so replacing the floor here
      // would let any hub caller name any workspace id and read it.
      const conditions = [proposalUserFloor(ctx.userId as string)];

      if (input.workspaceId) {
        conditions.push(eq(proposals.workspaceId, input.workspaceId));
      }
      if (input.targetType) {
        conditions.push(eq(proposals.targetType, input.targetType));
      }
      if (input.sessionId) {
        conditions.push(eq(proposals.sessionId, input.sessionId));
      }
      // ANDed onto the floor above, never in place of it. An empty batch
      // compiles to `false` (no rows), not to "no filter".
      if (input.proposalIds) {
        conditions.push(proposalIdsWhere(input.proposalIds));
      }
      if (input.recipient) {
        conditions.push(proposalRecipientWhere(input.recipient));
      }
      if (input.status !== "all") {
        conditions.push(
          eq(proposals.status, PROPOSAL_STATUS_BY_FILTER[input.status])
        );
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      // COUNT the matching set, not the returned page. `total` is what a caller
      // needs to say "12 of 322"; without it the only honest thing a UI can
      // render is "at least N", and none of them did.
      const viewer =
        input.forPerson && !ctx.agentUserId
          ? { userId: ctx.userId as string, roster: rosterReadFor(ctx) }
          : null;
      const mine =
        viewer && input.decidable ? await decidableIds(where, viewer) : null;
      const pageIds = mine?.ids.slice(input.offset, input.offset + input.limit);
      const [pageItems, counted] = await Promise.all([
        pageIds?.length === 0
          ? []
          : db.query.proposals.findMany({
              // Still under `where`: a row decided since the scan leaves the page.
              where: pageIds
                ? and(where, inArray(proposals.id, pageIds))
                : where,
              orderBy: pageIds
                ? [desc(proposals.createdAt), desc(proposals.id)]
                : desc(proposals.createdAt),
              limit: input.limit,
              offset: pageIds ? 0 : input.offset,
            }),
        mine
          ? [{ total: mine.ids.length }]
          : db.select({ total: count() }).from(proposals).where(where),
      ]);

      const total = Number(counted[0]?.total ?? 0);
      // WHO MAY DECIDE: the verdict `proposals.list` and `proposals.get` stamp,
      // on the rows as stored (the redaction below hides what it reads).
      const verdicts =
        mine?.verdicts ??
        (viewer
          ? await resolveViewerReviewVerdicts({ ...viewer, rows: pageItems })
          : null);
      // An agent door: session content a proposal copied at write time is
      // withheld unless the caller OWNS the target session (decision D1).
      const items = await redactUnreadableSessionTargets(pageItems, {
        userId: ctx.userId as string,
      });

      // SETUP — derived per page from the capability manifest + live
      // vault/Nango state. This procedure is the source of the two Hub REST
      // read doors (`view=full`, and `view=basic` via `toProposalBasic`).
      //
      // ⚠️ It is NOT the source of the MCP `synap_list_proposals` tool. That
      // handler calls `listCreatedProposals` DIRECTLY (see
      // `routers/mcp/handlers/read.ts`) and therefore has to stamp the setup
      // itself — an earlier version of this comment claimed MCP "calls this
      // same caller", which was false, and the consequence was a `setup` field
      // that MCP declared, forwarded and never produced, plus a `detail:"full"`
      // result that echoed raw secret params. The shared thing is the DOOR
      // (`resolveProposalSetups` + `withProposalSetup`), not this call site.
      //
      // `withProposalSetup` also strips every SECRET install param value from
      // `data` — the agent-facing doors are exactly where an inlined key must
      // not be echoed back.
      const setups = await resolveProposalSetups(
        items as unknown as Record<string, unknown>[],
        input.userId
      );
      // WAITING ON IT — forwarded by both REST views; the
      // agent door reads sessions owner-only (decision D1).
      // The newest Later: the end clock counts it (`unansweredEndsAt`).
      const [waits, later] = await Promise.all([
        resolveProposalWaits(items, { userId: ctx.userId as string }),
        newestSetAsideUntil(items.map((row) => row.id)),
      ]);

      return {
        // Class + lifetime stamped through the SAME door the REST/MCP codecs
        // use, so a `view=full` row and a `view=basic` row can never disagree
        // about what class a proposal is.
        proposals: items.map((row) => ({
          ...withProposalSetup(
            withProposalClass(row) as unknown as Record<string, unknown>,
            setups
          ),
          ...proposalWaitsFields(row.id, waits),
          // FATE with what only this door read: what waits on it and its
          // newest Later. The codec forwards it (`view=basic`).
          ...proposalFateFields({
            ...row,
            waits: waits.get(String(row.id))?.waits ?? null,
            lastSetAsideUntil: later.get(String(row.id)) ?? null,
          }),
          ...(verdicts?.get(row.id) ?? {}),
        })),
        total,
        // What became of the `decidable` filter: not applied for an agent's
        // key, and past the scan `total` is a floor ("at least").
        ...(input.decidable
          ? {
              decidable: {
                applied: mine !== null,
                totalIsExact: mine?.exact ?? true,
              },
            }
          : {}),
        limit: input.limit,
        offset: input.offset,
        // Derived here rather than left to each caller to recompute from three
        // fields — the recomputation is exactly where an off-by-one lands.
        // A filtered page is counted by what it was given to read: a row
        // decided since the scan must not leave `hasMore` true for ever.
        hasMore: input.offset + (pageIds?.length ?? items.length) < total,
      };
    }),

  /**
   * Update a pending proposal (AI revises its own suggestion before user approves)
   *
   * Use case: AI created a proposal to update entity X. Before the user approves,
   * the AI discovers better information and wants to revise the proposal data.
   * This is a direct DB update — no event pipeline re-run needed.
   *
   * Requires: hub-protocol.write scope
   * Constraint: proposal must still be in "pending" status
   */
  updateProposal: scopedProcedure(["hub-protocol.write"])
    .input(
      z.object({
        proposalId: z.string().uuid(),
        /** New data payload (replaces existing proposal.data) */
        data: z.record(z.string(), z.unknown()),
        /** Optional: update the human-readable summary of the change */
        summary: z.string().optional(),
        /**
         * Optional: the `revisionHistory.length` the reviser saw. A revise
         * against a proposal revised since is refused with CONFLICT (409).
         */
        expectedRevision: z.number().int().nonnegative().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // AUTHORITY: this door passes a raw caller-supplied `proposalId` and used
      // to reach the revise core with NO ownership/review predicate — any
      // hub-protocol.write key could rewrite the `summary`/`reasoning` a human
      // reads before approving ANY pending proposal on the pod. The
      // reviewer-authority ladder (`computeCanReviewApproval`) now runs INSIDE
      // `mergeProposalRevision` — the one shared core all three revise doors
      // (tRPC / Hub / MCP) funnel through — so it cannot be missed here again.
      // `ctx.userId` is the authenticated key owner (an agent key is remapped to
      // its human owner by `api-key-auth.ts`), which is what the ladder gates on.

      // The IS `update_proposal` tool sends FLAT INNER fields ("Must match the
      // original proposal's structure (e.g. entity fields for entity
      // proposals)") — or a composite `{ operations }`. Route through the ONE
      // shared revise core as an INNER patch: for a nested-reader envelope it
      // now lands in `data.data` (the slot the approve executors read) instead
      // of as junk top-level keys — the silent-drop bug — while flat envelopes
      // (document / composite / capability.* / workspace/*) still merge at the
      // top level. The core row-locks + asserts PENDING (CONFLICT, not silent
      // success) and appends a `revisionHistory` entry.
      const redecision = await mergeProposalRevision({
        proposalId: input.proposalId,
        actorId: ctx.userId as string,
        // The acting agent: the author rung when it filed this proposal, and
        // a refusal (NOT_FOUND) when it did not — an agent never revises
        // another principal's request (audit F1). `ctx.userId` is the key's
        // human owner, so the agent is also what the revision is recorded as
        // (B21: not scored as a human correction).
        actingAgentUserId: ctx.agentUserId ?? null,
        patch: { kind: "inner", fields: input.data },
        summary: input.summary,
        expectedRevision: input.expectedRevision,
      });

      // Same answer as `synap_revise_proposal`: an agent's own graph revision
      // is decided again and may have been applied.
      return {
        success: true,
        proposalId: input.proposalId,
        ...revisionReplyFields(redecision),
      };
    }),
});
