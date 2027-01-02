/**
 * The doors of a page edited by hand, spread into `documentsRouter`. Slides:
 *
 *   slides      the deck of a page made as slides, with the revision to save
 *               against. Only for who may EDIT it: a deck holds what its page
 *               does not print (the notes), so a reader gets the page.
 *   saveSlides  the deck back. The pod checks it, writes the page's HTML from
 *               it and stores both in one step (`services/make-page/deck.ts`).
 *
 * And the same two for a page (`services/make-page/page-layout.ts`):
 *
 *   pageLayout      its sections, columns and blocks.
 *   savePageLayout  them back.
 *
 * A person's doors, like `makePage`: an agent is refused both (it proposes
 * changes to documents through the Hub, never here).
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { doorMeta } from "../access/door-rule.js";
import { protectedProcedure } from "../trpc.js";
import { isAgentCaller } from "../services/library/agent-door.js";
import { readDeckOf, saveDeck } from "../services/make-page/deck.js";
import { useNewestWords } from "../services/make-page/newest-words.js";
import {
  readPageLayoutOf,
  savePageLayout,
} from "../services/make-page/page-layout.js";
import { StructureRefusedError } from "../services/make-page/structure.js";
import { loadEditableDocument } from "../utils/document-edit-access.js";
import { requireUserId } from "../utils/user-scoped.js";

function refuseAgent(
  ctx: {
    agentUserId?: string | null;
    keyType?: string | null;
  },
  what = "slides"
) {
  if (isAgentCaller({ agentUserId: ctx.agentUserId, keyType: ctx.keyType })) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `A person edits ${what} by hand. An agent cannot change them yet.`,
    });
  }
}

/** What cannot be stored is the caller's to change; anything else is ours. */
const refused = (error: unknown): unknown =>
  error instanceof StructureRefusedError
    ? new TRPCError({ code: "BAD_REQUEST", message: error.message })
    : error;

export const documentSlidesProcedures = {
  slides: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .query(
      async ({
        ctx,
        input,
      }): Promise<
        // `deck` is read by who draws it (`readDeck`), as any saved deck is.
        | { state: "ready"; deck: unknown; revision: number }
        | { state: "page_changed"; revision: number }
        | { state: "too_large"; revision: number }
        | { state: "not_slides" }
      > => {
        refuseAgent(ctx);
        return readDeckOf(
          await loadEditableDocument(
            requireUserId(ctx.userId),
            input.documentId
          )
        );
      }
    ),

  saveSlides: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        /** The revision the slides were read at: changed since, it is refused. */
        baseRevision: z.number().int().positive(),
        /** The deck; read strictly by `readDeck`, a refusal names what is wrong. */
        deck: z.unknown(),
      })
    )
    .mutation(async ({ ctx, input }): Promise<{ revision: number }> => {
      refuseAgent(ctx);
      const userId = requireUserId(ctx.userId);
      const page = await loadEditableDocument(userId, input.documentId);
      // Where the deck stands now: never write slides over a page that has
      // none, nor over one changed another way.
      const now = await readDeckOf(page);
      if (now.state !== "ready") {
        throw new TRPCError({
          code: now.state === "not_slides" ? "BAD_REQUEST" : "CONFLICT",
          message:
            now.state === "not_slides"
              ? "This document is not slides."
              : "This page changed since its slides were opened, so they cannot be saved.",
        });
      }
      try {
        return await saveDeck({
          userId,
          sessionId: ctx.sessionId ?? null,
          page,
          deck: input.deck,
          baseRevision: input.baseRevision,
        });
      } catch (error) {
        throw refused(error);
      }
    }),

  pageLayout: protectedProcedure
    .input(z.object({ documentId: z.string().uuid() }))
    .query(
      async ({
        ctx,
        input,
      }): Promise<
        // `page` is read by who draws it (`readPage`), as any saved page is.
        | { state: "ready"; page: unknown; revision: number }
        | { state: "page_changed"; revision: number }
        | { state: "too_large"; revision: number }
        | { state: "not_a_page" }
      > => {
        refuseAgent(ctx, "pages");
        return readPageLayoutOf(
          await loadEditableDocument(
            requireUserId(ctx.userId),
            input.documentId
          )
        );
      }
    ),

  savePageLayout: protectedProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        /** The revision the page was read at: changed since, it is refused. */
        baseRevision: z.number().int().positive(),
        /** The page; read strictly by `readPage`, a refusal names what is wrong. */
        page: z.unknown(),
      })
    )
    .mutation(async ({ ctx, input }): Promise<{ revision: number }> => {
      refuseAgent(ctx, "pages");
      const userId = requireUserId(ctx.userId);
      const page = await loadEditableDocument(userId, input.documentId);
      // Never a layout over a document that is no page, nor over a page
      // changed another way.
      const now = await readPageLayoutOf(page);
      if (now.state !== "ready") {
        throw new TRPCError({
          code: now.state === "not_a_page" ? "BAD_REQUEST" : "CONFLICT",
          message:
            now.state === "not_a_page"
              ? "This document is not a page made from another one."
              : "This page changed since it was opened, so it cannot be saved.",
        });
      }
      try {
        return await savePageLayout({
          userId,
          sessionId: ctx.sessionId ?? null,
          page,
          layout: input.page,
          baseRevision: input.baseRevision,
        });
      } catch (error) {
        throw refused(error);
      }
    }),

  /**
   * "Use the newest words": the words of the document that changed since, put
   * into the texts of a page that follows it, look kept, in one new revision.
   * For who edits the page AND may read the document's working text; the
   * refusal is the same whatever the document holds.
   */
  useNewestWords: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "documents", field: "documentId" },
      })
    )
    .input(
      z.object({
        documentId: z.string().uuid(),
        /** The revision of the page they looked at: moved since, it is refused. */
        baseRevision: z.number().int().positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      refuseAgent(ctx, "a page's words");
      const userId = requireUserId(ctx.userId);
      const page = await loadEditableDocument(userId, input.documentId);
      return useNewestWords({
        userId,
        sessionId: ctx.sessionId ?? null,
        page,
        baseRevision: input.baseRevision,
      });
    }),
};
