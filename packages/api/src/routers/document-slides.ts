/**
 * The two doors of a deck edited by hand, spread into `documentsRouter`:
 *
 *   slides      the deck of a page made as slides, with the revision to save
 *               against. Only for who may EDIT it: a deck holds what its page
 *               does not print (the notes), so a reader gets the page.
 *   saveSlides  the deck back. The pod checks it, writes the page's HTML from
 *               it and stores both in one step (`services/make-page/deck.ts`).
 *
 * A person's doors, like `makePage`: an agent is refused both (it proposes
 * changes to documents through the Hub, never here).
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure } from "../trpc.js";
import { isAgentCaller } from "../services/library/agent-door.js";
import {
  DeckRefusedError,
  readDeckOf,
  saveDeck,
} from "../services/make-page/deck.js";
import { loadEditableDocument } from "../utils/document-edit-access.js";
import { requireUserId } from "../utils/user-scoped.js";

function refuseAgent(ctx: {
  agentUserId?: string | null;
  keyType?: string | null;
}) {
  if (isAgentCaller({ agentUserId: ctx.agentUserId, keyType: ctx.keyType })) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "A person edits slides by hand. An agent cannot change them yet.",
    });
  }
}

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
        throw error instanceof DeckRefusedError
          ? new TRPCError({ code: "BAD_REQUEST", message: error.message })
          : error;
      }
    }),
};
