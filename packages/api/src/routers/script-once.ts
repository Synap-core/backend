/**
 * `scriptOnce` — a PERSON's side of a script an agent filed to run once on a
 * computer with a key the agent never reads (`services/script-once.ts`).
 *
 *   awaiting   the cards waiting for me: the script in clear, the computer,
 *              what it touches, the masked field's label
 *   status     where one request stands (waiting, running, done, failed,
 *              refused, expired): a state, an exit code, a duration, no output
 *   stop       stop one they approved: taken back while it waits for its
 *              computer, asked to stop once it runs (no key is given after)
 *   approve    paste the key and approve, bound to exactly what the card showed
 *   refuse     turn it down
 *
 * Every procedure is a person's, signed in: a key (an agent's, a computer's)
 * is refused, and no governance rule can approve in a person's place because
 * the approval is not a proposal. `approve` carries the key in its input: the
 * value is never logged, never echoed, and encrypted into a dedicated vault
 * row before anything else (`approveScriptOnce`).
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, credentialProcedure } from "../trpc.js";
import { presenceInput } from "../utils/presence-input.js";
import { isSignedInPerson } from "../utils/signed-in-person.js";
import {
  approveScriptOnce,
  listScriptOnceAwaiting,
  refuseScriptOnce,
  scriptOnceStatus,
  stopScriptOnce,
} from "../services/script-once.js";
import { SCRIPT_ONCE_SECRET_MAX_CHARS } from "@synap-core/types/host-jobs";

/** What a key is told when it tries: only a person, signed in, approves. */
export const SCRIPT_ONCE_SIGNED_IN =
  "Approving a script that takes a key is a person's act, signed in. An agent files the script; it cannot approve it, see the key or take its place.";

function assertPerson(ctx: Parameters<typeof isSignedInPerson>[0]): void {
  if (!isSignedInPerson(ctx))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: SCRIPT_ONCE_SIGNED_IN,
      cause: { reasonCode: "not_signed_in" },
    });
}

export const scriptOnceRouter = router({
  awaiting: protectedProcedure
    .input(z.object({ sessionId: z.string().uuid().optional() }).optional())
    .query(async ({ ctx, input }) => {
      assertPerson(ctx);
      return listScriptOnceAwaiting(ctx.userId, input?.sessionId);
    }),

  /**
   * The person's own read of one request: what the agent may read, and no
   * more (`scriptOnceStatus`), so the card can say how it ended. Null when it
   * is not this person's.
   */
  status: protectedProcedure
    .input(z.object({ jobId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      assertPerson(ctx);
      return scriptOnceStatus({
        jobId: input.jobId,
        personId: ctx.userId,
        agentUserId: null,
      });
    }),

  approve: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        jobId: z.string().uuid(),
        /** The card's `binding`: the approval is for exactly what it showed. */
        binding: z.string().length(64),
        secret: z
          .string()
          .min(1)
          .max(SCRIPT_ONCE_SECRET_MAX_CHARS * 2),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertPerson(ctx);
      return approveScriptOnce({
        personId: ctx.userId,
        jobId: input.jobId,
        binding: input.binding,
        value: input.secret,
      });
    }),

  /**
   * A person's stop of a script they approved. Like `refuse`, it is a
   * signed-in person's act with no proof of presence: it only ever ends work
   * (it widens nothing, spends no key), so there is nothing a stolen session
   * gains from it that `refuse` does not already give.
   */
  stop: protectedProcedure
    .input(z.object({ jobId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertPerson(ctx);
      return stopScriptOnce({ personId: ctx.userId, jobId: input.jobId });
    }),

  refuse: protectedProcedure
    .input(z.object({ jobId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertPerson(ctx);
      return refuseScriptOnce({ personId: ctx.userId, jobId: input.jobId });
    }),
});
