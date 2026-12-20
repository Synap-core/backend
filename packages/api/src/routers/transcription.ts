/**
 * `transcription` — the dictation engines' order and the cloud switch (WP6
 * S1), stored on `pod_settings.settings.transcription`
 * (`@synap-core/types/dictation`). The engines themselves are derived, and
 * read through `GET /api/media/transcribe` (`engines`), in this order.
 *
 *   settings    — the order, the switch, who last changed them, and whether
 *                 the caller may. Any signed-in member may read it: the
 *                 order is what every member's dictation will follow.
 *   setSettings — a pod admin, signed in in person (never an agent, a key or
 *                 a Hub call: where the pod's audio may go is a person's
 *                 decision, as its marketplace sources are). The order sent
 *                 is merged with the stored one (`mergeEngineOrder`): an id
 *                 the sender does not see keeps its place after theirs.
 *
 * Neither changes what dictation does today: it still goes through the AI
 * service, which picks its provider (routing is S2).
 */
import { z } from "zod";
import {
  ENGINE_ORDER_MAX,
  isEngineId,
  mergeEngineOrder,
} from "@synap-core/types/dictation";
import {
  readTranscriptionSettingsState,
  updateTranscriptionSettings,
} from "../services/dictation/settings.js";
import { router, protectedProcedure, podAdminProcedure } from "../trpc.js";
import { requireUserId } from "../utils/user-scoped.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import { isPodAdmin } from "../utils/workspace-role.js";

export const transcriptionRouter = router({
  settings: protectedProcedure.query(async ({ ctx }) => ({
    ...(await readTranscriptionSettingsState()),
    canManage: await isPodAdmin(requireUserId(ctx.userId)),
  })),

  setSettings: podAdminProcedure
    .input(
      z
        .object({
          order: z
            .array(z.string().refine(isEngineId, "Not an engine id"))
            .max(ENGINE_ORDER_MAX)
            .optional(),
          allowCloud: z.boolean().optional(),
        })
        .refine((v) => v.order !== undefined || v.allowCloud !== undefined, {
          message: "Send an order, the cloud switch, or both.",
        })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only a pod admin signed in to pod admin can choose the dictation engines."
      );
      const state = await updateTranscriptionSettings(
        requireUserId(ctx.userId),
        (current) => ({
          order: input.order
            ? mergeEngineOrder(input.order, current.order)
            : current.order,
          allowCloud: input.allowCloud ?? current.allowCloud,
        })
      );
      return { ...state, canManage: true };
    }),
});
