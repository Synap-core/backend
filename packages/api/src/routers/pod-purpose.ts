/**
 * `podPurpose` — what this pod is for (R4 wave 1): personal, or a team pod
 * for one company or project.
 *
 *   get — the purpose, the suggestion when unset, the words every connected
 *         AI reads (`podScopeText`), and whether the caller may change it.
 *         Any signed-in member may read it: it is said to every AI anyway.
 *   set — a pod admin, signed in in person (never an agent, a key or a Hub
 *         call: what a pod is for decides which of an agent's own writes
 *         are reviewed). From pod admin's Settings or the onboarding start.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  POD_PURPOSE_KINDS,
  POD_PURPOSE_SOURCES,
  POD_PURPOSE_SUBJECT_MAX,
} from "@synap-core/types/pod-purpose";
import { router, protectedProcedure, podAdminProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import {
  PodPurposeInputError,
  readPodPurposeState,
  setPodPurpose,
} from "../services/pod-purpose/pod-purpose.js";

export const podPurposeRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => ({
    ...(await readPodPurposeState()),
    canManage: await isPodAdmin(requireUserId(ctx.userId)),
  })),

  set: podAdminProcedure
    .input(
      z.object({
        kind: z.enum(POD_PURPOSE_KINDS),
        // Room for a pasted name; the door cleans and cuts it.
        subjectName: z
          .string()
          .max(POD_PURPOSE_SUBJECT_MAX * 4)
          .nullish(),
        source: z.enum(POD_PURPOSE_SOURCES).default("admin"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only a pod admin signed in to pod admin can say what this pod is for."
      );
      try {
        const state = await setPodPurpose({
          userId: requireUserId(ctx.userId),
          kind: input.kind,
          subjectName: input.subjectName ?? null,
          source: input.source,
        });
        return { ...state, canManage: true };
      } catch (err) {
        if (err instanceof PodPurposeInputError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),
});
