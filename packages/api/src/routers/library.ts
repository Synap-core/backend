/**
 * `library.*` — the Library: everything the person KEEPS (capture-vs-library
 * decision, wave L2). Thin doors over `services/library/*`; every procedure is OWNER-FLOORED
 * (a foreign or missing id reads NOT_FOUND) and Zod-validated.
 *
 *   add        keep items (appends to the open "Kept from <device>, <day>" run);
 *              a share-time note becomes a Capture; optional Read now (1 item)
 *   list       items, newest first, keyset-paged; lens + status + group + text
 *   groups     every live group with counts, plus ungrouped / archived counts
 *   group      one group + the first page of its items
 *   curate     groups, membership, decisions, notes, suggestions, archive — atomic
 *   search     ONE search over captures (your words) and the Library
 *   readNow    one item structured now (governed), filed alone
 *   runAction  run one suggested chip as ONE governed proposal
 *   build      a group → one governed bundle (first build or rebuild)
 *   readers    who can read an item / a group's waiting items (live offers)
 *   readWith   read items / a group's waiting items with one reader (person only)
 *   retryMedia copy an item's failed pictures again (person only)
 *   cancelReadWith end a waiting "Read with X" consent (person only)
 *   propose    an AGENT proposes how to organise the Library (always a proposal)
 *   health     unread / groups waiting / oldest wait (orient)
 *
 * The AI's capture door (MCP `synap_capture`) is untouched and never lands
 * here. AI-spending doors (`readNow`, `build`, `add` with readNow) pass the AI
 * rate limiter.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { db } from "@synap/database";
import { router, podProcedure } from "../trpc.js";
import {
  aiRateLimitMiddleware,
  assertAiRateLimit,
  userRateLimitMiddleware,
} from "../middleware/ai-rate-limit.js";
import type { Context } from "../types/context.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  IMPORT_GROUP_OUTPUTS,
  IMPORT_ITEM_DECISIONS,
  IMPORT_LIMITS,
  LIBRARY_LIMITS,
  LIBRARY_READ_STATUSES,
  type ImportBuildResult,
  type LibraryAddResult,
  type LibraryCancelReadWithResult,
  type LibraryCurateOp,
  type LibraryCurateResult,
  type LibraryGroupResult,
  type LibraryGroupsResult,
  type LibraryHealth,
  type LibraryProposeResult,
  type LibraryListResult,
  type LibraryReadersResult,
  type LibraryReadWithResult,
  type LibraryRetryMediaResult,
  type LibraryRunActionResult,
  type LibrarySearchResult,
} from "@synap-core/types/imports";
import { ImportStageItemSchema, personProcedure } from "./library-shared.js";
import { defaultImportBuildDeps } from "../services/imports/build.js";
import { addToLibrary } from "../services/library/add.js";
import { listLibraryItems } from "../services/library/read-model.js";
import {
  adoptImportGroups,
  groupViews,
  loadLibraryGroup,
  readLibraryGroups,
} from "../services/library/groups.js";
import { curateLibrary } from "../services/library/curate.js";
import {
  LibraryActionError,
  runLibraryAction,
} from "../services/library/run-action.js";
import {
  libraryHealth,
  searchLibraryWithReadText,
} from "../services/library/search.js";
import {
  buildLibraryGroup,
  readNowLibraryItem,
} from "../services/library/build.js";
import { LIBRARY_READER_DOOR_LIMITS } from "../services/library/door-limits.js";
import {
  libraryCancelReadWith,
  libraryReaderAvailability,
  libraryReaders,
  libraryReadWith,
} from "../services/library/readers.js";
import { libraryRetryMedia } from "../services/library/retry-media.js";
import {
  LibraryProposeInputSchema,
  proposeLibraryOrganize,
} from "../services/library/organize.js";

// ─── Schemas ────────────────────────────────────────────────────────────────

const L = IMPORT_LIMITS;
const uuid = z.string().uuid();
const ids = z.array(uuid).min(1).max(L.itemsMax);
const optIds = z.array(uuid).max(L.itemsMax).optional();
const groupName = z.string().min(1).max(L.groupNameMax);
const groupNote = z.string().max(L.groupNoteMax);

export const LibraryCurateOpSchema: z.ZodType<LibraryCurateOp> =
  z.discriminatedUnion("op", [
    z.object({
      op: z.literal("group.create"),
      name: groupName,
      note: groupNote.optional(),
      itemIds: optIds,
    }),
    z.object({
      op: z.literal("group.update"),
      groupId: uuid,
      name: groupName.optional(),
      note: groupNote.optional(),
      outputs: z
        .array(z.enum(IMPORT_GROUP_OUTPUTS))
        .max(IMPORT_GROUP_OUTPUTS.length)
        .optional(),
      /** Build target space; null clears it. Writability checked in curate. */
      workspaceId: uuid.nullable().optional(),
    }),
    z.object({ op: z.literal("group.archive"), groupId: uuid }),
    z.object({ op: z.literal("group.merge"), fromId: uuid, intoId: uuid }),
    z.object({
      op: z.literal("group.items"),
      groupId: uuid,
      add: optIds,
      remove: optIds,
    }),
    z.object({
      op: z.literal("item.decide"),
      itemIds: ids,
      decision: z.enum(IMPORT_ITEM_DECISIONS),
    }),
    z.object({
      op: z.literal("item.note"),
      itemId: uuid,
      note: z.string().max(L.itemNoteMax),
    }),
    z.object({
      op: z.literal("item.groups"),
      itemId: uuid,
      add: optIds,
      remove: optIds,
    }),
    z.object({
      op: z.literal("suggestion.accept"),
      itemId: uuid,
      groupId: uuid,
    }),
    z.object({
      op: z.literal("suggestion.dismiss"),
      itemId: uuid,
      groupId: uuid,
    }),
    z.object({ op: z.literal("item.archive"), itemIds: ids }),
    z.object({ op: z.literal("item.unarchive"), itemIds: ids }),
    z.object({ op: z.literal("item.delete"), itemIds: ids }),
    z.object({ op: z.literal("item.restore"), itemIds: ids }),
    z.object({ op: z.literal("item.seen"), itemIds: ids }),
    z.object({ op: z.literal("group.unarchive"), groupId: uuid }),
  ]);

export const LibraryAddInputSchema = z
  .object({
    items: z
      .array(ImportStageItemSchema)
      .min(1)
      .max(LIBRARY_LIMITS.addBatchMax),
    note: z.string().max(LIBRARY_LIMITS.shareNoteMax).optional(),
    readNow: z.boolean().optional(),
    workspaceId: uuid.optional(),
    projectId: uuid.optional(),
    device: z.string().max(40).optional(),
    captureNoteId: uuid.optional(),
  })
  .refine((v) => !v.readNow || v.items.length === 1, {
    message: "Read now applies to one item at a time.",
    path: ["readNow"],
  });

export const LibraryListInputSchema = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.number().int().min(1).max(LIBRARY_LIMITS.pageMax).optional(),
  groupId: z.union([uuid, z.literal("ungrouped")]).optional(),
  status: z.enum(LIBRARY_READ_STATUSES).optional(),
  archived: z.boolean().optional(),
  workspaceId: uuid.optional(),
  projectId: uuid.optional(),
  q: z.string().max(200).optional(),
});

export const LibrarySearchInputSchema = z.object({
  q: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(50).default(20),
});

/** How many of the targets a request names (exactly one is allowed). */
const named = (...targets: unknown[]) =>
  targets.filter((t) => (Array.isArray(t) ? t.length > 0 : Boolean(t))).length;

/**
 * `library.readers`: exactly one of an item, a group, or `waiting: true`
 * (every waiting item of the person's Library).
 */
export const LibraryReadersInputSchema = z
  .object({
    itemId: uuid.optional(),
    groupId: uuid.optional(),
    waiting: z.literal(true).optional(),
    /** Items whose pictures were skipped as expired links. */
    missingMedia: z.literal(true).optional(),
  })
  .refine((v) => named(v.itemId, v.groupId, v.waiting, v.missingMedia) === 1, {
    message:
      "Name one item, one group, the waiting items or the missing pictures.",
  });

/**
 * `library.readWith`: items, a group's waiting items, or `waiting: true`
 * (every waiting item of the Library) — one reader.
 */
export const LibraryReadWithInputSchema = z
  .object({
    itemIds: optIds,
    groupId: uuid.optional(),
    waiting: z.literal(true).optional(),
    /** Re-read items whose pictures expired: a read is kept, media added. */
    missingMedia: z.literal(true).optional(),
    /** `"builtin"` or a reader verb id, from `library.readers`. */
    readerId: z.string().min(1).max(200),
    /** Download the video too — only for a reader whose offer declares it. */
    withVideo: z.boolean().optional(),
  })
  .refine((v) => named(v.itemIds, v.groupId, v.waiting, v.missingMedia) === 1, {
    message:
      "Name items, one group, the waiting items or the missing pictures.",
  });

/** `library.cancelReadWith`: items, one group, or every waiting consent. */
export const LibraryCancelReadWithInputSchema = z
  .object({
    itemIds: optIds,
    groupId: uuid.optional(),
    waiting: z.literal(true).optional(),
  })
  .refine((v) => named(v.itemIds, v.groupId, v.waiting) === 1, {
    message: "Name items, one group, or the waiting items.",
  });

// ─── Build deps ─────────────────────────────────────────────────────────────

function depsFor(ctx: Context, userId: string) {
  return (run: { workspaceId: string | null }) =>
    defaultImportBuildDeps({
      userId,
      workspaceId: run.workspaceId,
      trpcCtx: { ...ctx },
    });
}

/** THE Read now door, shared by `readNow` and `add({ readNow })`. */
async function readNowDoor(
  ctx: Context,
  userId: string,
  itemId: string
): Promise<ImportBuildResult> {
  return readNowLibraryItem({ userId, itemId, depsFor: depsFor(ctx, userId) });
}

/** One chip → one governed proposal (`services/library/run-action.ts`). */
async function runLibraryActionDoor(args: {
  userId: string;
  itemId: string;
  actionId: string;
}): Promise<LibraryRunActionResult> {
  try {
    return await runLibraryAction({ database: db, ...args });
  } catch (err) {
    if (err instanceof LibraryActionError) {
      throw new TRPCError({
        code: err.code === "IN_FLIGHT" ? "CONFLICT" : "NOT_FOUND",
        message: err.message,
      });
    }
    throw err;
  }
}

/** The rows' reader bit, asked as THIS caller (an agent's lens stays its own). */
function readerBitFor(ctx: Context, userId: string) {
  return libraryReaderAvailability({
    userId,
    caller: { agentUserId: ctx.agentUserId, keyType: ctx.keyType },
  });
}

// ─── Router ─────────────────────────────────────────────────────────────────

/**
 * The framed view asking `library.add` (frame contract 69: the command bar
 * keeps a pasted link, `keep_link`), as pod admin's frame host stamps it: an
 * IDENTITY, never a trust claim (the pattern of `capture.submit`). Only on the
 * tRPC door: Hub REST keeps `LibraryAddInputSchema` as it was.
 */
const LibraryAddViewContextSchema = z.object({
  viewContext: z
    .object({
      viewId: z.string().uuid().optional(),
      typeKey: z.string().max(200).optional(),
    })
    .optional(),
});

/** Why an untrusted framed view's `keep_link` is refused (frame contract 69). */
export const UNTRUSTED_VIEW_KEEP_LINK =
  "This view is not trusted to keep a link for you: keep it from the Library.";

export const libraryRouter = router({
  /** Keep items. `proposed` / staged is success; a refused item names its index. */
  add: personProcedure
    .input(LibraryAddInputSchema.and(LibraryAddViewContextSchema))
    .mutation(async ({ ctx, input: stamped }): Promise<LibraryAddResult> => {
      const userId = requireUserId(ctx.userId);
      const { viewContext, ...input } = stamped;
      // An untrusted view writes nothing: refused BEFORE a run is opened or
      // anything is staged (the same check as `capture.submit`).
      if (viewContext) {
        const { resolveViewTrust } =
          await import("../services/view-trust-service.js");
        const trust = await resolveViewTrust(
          viewContext,
          userId,
          ctx.workspaceId ?? null
        );
        if (!trust.trusted) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: UNTRUSTED_VIEW_KEEP_LINK,
          });
        }
      }
      const result = await addToLibrary({
        userId,
        request: input,
        workspaceId: ctx.workspaceId ?? null,
        ...(input.readNow
          ? {
              // Counted by the same AI rate limit as the `readNow` door.
              readNow: async (itemId: string) => {
                assertAiRateLimit(userId);
                const r = await readNowDoor(ctx, userId, itemId);
                return r.status === "refused"
                  ? { refused: r.reason ?? "refused" }
                  : r.proposalId
                    ? { proposalId: r.proposalId }
                    : {};
              },
            }
          : {}),
      });
      return result;
    }),

  /** Items, newest first. */
  list: podProcedure
    .input(LibraryListInputSchema.default({}))
    .query(async ({ ctx, input }): Promise<LibraryListResult> => {
      const userId = requireUserId(ctx.userId);
      await adoptImportGroups({ userId });
      return listLibraryItems({
        userId,
        input,
        readerAvailability: readerBitFor(ctx, userId),
      });
    }),

  /** Every live group with counts. */
  groups: podProcedure
    .input(
      z
        .object({ workspaceId: uuid.optional(), projectId: uuid.optional() })
        .default({})
    )
    .query(async ({ ctx, input }): Promise<LibraryGroupsResult> => {
      const userId = requireUserId(ctx.userId);
      return readLibraryGroups({
        userId,
        ...(input.workspaceId || input.projectId ? { lens: input } : {}),
      });
    }),

  /** One group and the first page of its items. */
  group: podProcedure
    .input(
      z.object({
        groupId: uuid,
        limit: z.number().int().min(1).max(LIBRARY_LIMITS.pageMax).optional(),
      })
    )
    .query(async ({ ctx, input }): Promise<LibraryGroupResult> => {
      const userId = requireUserId(ctx.userId);
      await adoptImportGroups({ userId });
      const row = await loadLibraryGroup({ userId, groupId: input.groupId });
      const { views } = await groupViews({ userId, rows: [row] });
      const page = await listLibraryItems({
        userId,
        input: {
          groupId: row.id,
          ...(input.limit ? { limit: input.limit } : {}),
        },
        readerAvailability: readerBitFor(ctx, userId),
      });
      return { group: views[0]!, ...page };
    }),

  /** The person's edits, atomically. A bad op is BAD_REQUEST and writes nothing. */
  curate: personProcedure
    .input(
      z.object({
        ops: z
          .array(LibraryCurateOpSchema)
          .min(1)
          .max(LIBRARY_LIMITS.curateOpsMax),
      })
    )
    .mutation(async ({ ctx, input }): Promise<LibraryCurateResult> => {
      const userId = requireUserId(ctx.userId);
      await adoptImportGroups({ userId });
      return curateLibrary({ userId, ops: input.ops });
    }),

  /** ONE search over captures and the Library. */
  search: podProcedure
    .input(LibrarySearchInputSchema)
    .query(async ({ ctx, input }): Promise<LibrarySearchResult> => {
      const userId = requireUserId(ctx.userId);
      // The captures + the Library's own fields + the READ TEXT (through the
      // search index). `readTextSearch` says whether that index answered
      // (`"down"`: items found only by their read text may be missing).
      return searchLibraryWithReadText({
        userId,
        q: input.q,
        limit: input.limit,
        readerAvailability: readerBitFor(ctx, userId),
      });
    }),

  /** One item, structured now and filed alone (governed). */
  readNow: personProcedure
    .use(aiRateLimitMiddleware)
    .input(z.object({ itemId: uuid }))
    .mutation(async ({ ctx, input }): Promise<ImportBuildResult> => {
      const userId = requireUserId(ctx.userId);
      return readNowDoor(ctx, userId, input.itemId);
    }),

  /** Run one suggested chip as ONE governed proposal. */
  runAction: personProcedure
    .input(z.object({ itemId: uuid, actionId: z.string().min(1).max(64) }))
    .mutation(async ({ ctx, input }): Promise<LibraryRunActionResult> => {
      const userId = requireUserId(ctx.userId);
      return runLibraryActionDoor({
        userId,
        itemId: input.itemId,
        actionId: input.actionId,
      });
    }),

  /** A group → one governed bundle (first build, or a rebuild over what is new). */
  build: personProcedure
    .use(aiRateLimitMiddleware)
    .input(z.object({ groupId: uuid }))
    .mutation(async ({ ctx, input }): Promise<ImportBuildResult> => {
      const userId = requireUserId(ctx.userId);
      const result = await buildLibraryGroup({
        userId,
        groupId: input.groupId,
        depsFor: depsFor(ctx, userId),
      });
      if (
        result.status === "refused" &&
        result.reason === "previous_build_pending"
      ) {
        // A rebuild now would twin what the waiting bundle makes.
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This group's last build is still waiting for your review. Approve or reject it, then build again.",
          cause: {
            reasonCode: "PREVIOUS_BUILD_PENDING",
            ...(result.proposalId
              ? { pendingProposalId: result.proposalId }
              : {}),
          },
        });
      }
      return result;
    }),

  /**
   * Who can read an item — or a group's WAITING items (grouped by reader, with
   * a count). Live, never stored; a failed lookup is an error, never [].
   */
  readers: podProcedure
    .use(userRateLimitMiddleware(LIBRARY_READER_DOOR_LIMITS.readers))
    .input(LibraryReadersInputSchema)
    .query(async ({ ctx, input }): Promise<LibraryReadersResult> => {
      const userId = requireUserId(ctx.userId);
      return libraryReaders({
        userId,
        caller: { agentUserId: ctx.agentUserId, keyType: ctx.keyType },
        ...(input.itemId ? { itemId: input.itemId } : {}),
        ...(input.groupId ? { groupId: input.groupId } : {}),
        ...(input.waiting ? { waiting: true } : {}),
        ...(input.missingMedia ? { missingMedia: true } : {}),
      });
    }),

  /**
   * Read items (or a group's waiting items) with one reader. The person's tap
   * is the consent — an agent is refused (it reads links with `web.read`).
   * A reader billed to the person's account takes one daily-budget unit per
   * item; what today's budget cannot hold is counted `overBudget`, not queued.
   */
  readWith: personProcedure
    .use(userRateLimitMiddleware(LIBRARY_READER_DOOR_LIMITS.readWith))
    .input(LibraryReadWithInputSchema)
    .mutation(async ({ ctx, input }): Promise<LibraryReadWithResult> => {
      const userId = requireUserId(ctx.userId);
      return libraryReadWith({
        userId,
        readerId: input.readerId,
        ...(input.itemIds?.length ? { itemIds: input.itemIds } : {}),
        ...(input.groupId ? { groupId: input.groupId } : {}),
        ...(input.waiting ? { waiting: true } : {}),
        ...(input.missingMedia ? { missingMedia: true } : {}),
        ...(input.withVideo ? { withVideo: true } : {}),
      });
    }),

  /**
   * End the remembered "Read with X" consent (items waiting on the budget or
   * a retry): they go back to waiting for a reader. The person only.
   */
  cancelReadWith: personProcedure
    .use(userRateLimitMiddleware(LIBRARY_READER_DOOR_LIMITS.readWith))
    .input(LibraryCancelReadWithInputSchema)
    .mutation(async ({ ctx, input }): Promise<LibraryCancelReadWithResult> => {
      const userId = requireUserId(ctx.userId);
      return libraryCancelReadWith({
        userId,
        ...(input.itemIds?.length ? { itemIds: input.itemIds } : {}),
        ...(input.groupId ? { groupId: input.groupId } : {}),
        ...(input.waiting ? { waiting: true } : {}),
      });
    }),

  /**
   * "Try again" on "Couldn't keep the pictures": the item's failed copies are
   * copied again (a media-only job — no reader, no read budget). The person's
   * tap only — an agent is refused, like `readWith`.
   */
  retryMedia: personProcedure
    .use(userRateLimitMiddleware(LIBRARY_READER_DOOR_LIMITS.retryMedia))
    .input(z.object({ itemId: uuid }))
    .mutation(async ({ ctx, input }): Promise<LibraryRetryMediaResult> => {
      const userId = requireUserId(ctx.userId);
      return libraryRetryMedia({ userId, itemId: input.itemId });
    }),

  /**
   * An AGENT proposes how to organise the Library (groups, their existing
   * items, notes, target space, a build request) — ALWAYS a governed proposal,
   * applied on approval by the same curate / build code. A person is refused
   * (they organise directly with `curate` / `build`); adding items stays the
   * person's (an agent's content goes to `synap_capture`).
   */
  propose: podProcedure
    .use(userRateLimitMiddleware(LIBRARY_READER_DOOR_LIMITS.propose))
    .input(LibraryProposeInputSchema)
    .mutation(async ({ ctx, input }): Promise<LibraryProposeResult> => {
      const userId = requireUserId(ctx.userId);
      return proposeLibraryOrganize({
        userId,
        caller: { agentUserId: ctx.agentUserId, keyType: ctx.keyType },
        ops: input.ops,
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
      });
    }),

  /** Unread / groups waiting / oldest wait. */
  health: podProcedure.query(async ({ ctx }): Promise<LibraryHealth> => {
    const userId = requireUserId(ctx.userId);
    return libraryHealth({ userId });
  }),
});
