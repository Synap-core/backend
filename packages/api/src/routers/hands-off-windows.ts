/**
 * HANDS-OFF WINDOW doors (0582): the person opens, extends and ends a window in
 * which the pod answers their deploy approvals
 * (`services/proposals/hands-off-window.ts`).
 *
 * ONLY a person in their own signed-in session: an agent, a service key, a
 * scoped key and the person's OWN API key are all refused (an agent on their
 * computer may hold that one). No Hub or MCP door exists. Opening and extending
 * are sensitive actions too (`SENSITIVE_ACTIONS`: step-up and proof of
 * presence), because the approvals they stand in for each ask one. Ending needs
 * no proof: stopping must never be harder than starting.
 */
import { z } from "zod";
import { HANDS_OFF_ACTIONS } from "@synap/database/schema";
import { credentialProcedure, protectedProcedure, router } from "../trpc.js";
import { presenceInput } from "../utils/presence-input.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import {
  endHandsOffWindow,
  extendHandsOffWindow,
  openHandsOffWindow,
  readHandsOffWindow,
} from "../services/proposals/hands-off-window.js";

const PERSON_ONLY =
  "Only you, signed in, open, extend or end a hands-off window. An agent or a key cannot.";

export const handsOffWindowsRouter = router({
  /** The running window, or null. */
  current: protectedProcedure.query(async ({ ctx }) => {
    assertSignedInPerson(ctx, PERSON_ONLY);
    return readHandsOffWindow(ctx.userId);
  }),

  open: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        actions: z.array(z.enum(HANDS_OFF_ACTIONS)).min(1),
        repos: z
          .array(
            z
              .string()
              .max(200)
              .regex(/^[\w.-]+\/[\w.-]+$/, "Name each repository as owner/name")
          )
          .min(1)
          .max(50),
        expiresAt: z.string().datetime({ offset: true }),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, PERSON_ONLY);
      return openHandsOffWindow({
        userId: ctx.userId,
        actions: input.actions,
        repos: input.repos,
        expiresAt: new Date(input.expiresAt),
      });
    }),

  extend: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        id: z.string().uuid(),
        expiresAt: z.string().datetime({ offset: true }),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(ctx, PERSON_ONLY);
      return extendHandsOffWindow({
        userId: ctx.userId,
        id: input.id,
        expiresAt: new Date(input.expiresAt),
      });
    }),

  end: protectedProcedure.mutation(async ({ ctx }) => {
    assertSignedInPerson(ctx, PERSON_ONLY);
    await endHandsOffWindow(ctx.userId);
    return { ended: true as const };
  }),
});
