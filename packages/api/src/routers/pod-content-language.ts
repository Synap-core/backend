/**
 * `podContentLanguage` — the ONE language the pod's names are written in
 * (language packs, W2a; founder decision 1, 29 Dec 2026).
 *
 *   get — the language, whether someone chose it, the last change, and
 *         whether the caller may change it. Any signed-in member may read it:
 *         every AI is told it anyway.
 *   set — a pod admin, signed in in person (never an agent, a key or a Hub
 *         call: the language decides the names everyone and every AI reads).
 *
 * A person's own screen language is separate (`users.locale`).
 */
import { z } from "zod";
import { SUPPORTED_LOCALES } from "@synap-core/types/i18n";
import { router, protectedProcedure, podAdminProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import {
  readPodContentLanguageState,
  setPodContentLanguage,
} from "../services/pod-content-language/pod-content-language.js";

export const podContentLanguageRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => ({
    ...(await readPodContentLanguageState()),
    canManage: await isPodAdmin(requireUserId(ctx.userId)),
  })),

  set: podAdminProcedure
    .input(z.object({ language: z.enum(SUPPORTED_LOCALES) }))
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only a pod admin signed in to pod admin can choose the language of the pod's names."
      );
      const state = await setPodContentLanguage({
        userId: requireUserId(ctx.userId),
        language: input.language,
      });
      return { ...state, canManage: true };
    }),
});
