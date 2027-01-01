/**
 * `access.requests` — requests to widen an EXISTING key (Access P3, design
 * 8a6437cb §5 variant 5A, founder decision 3 of 29 Nov 2026), mounted under
 * `access` (`access.ts`):
 *
 *  - `list({status?})`: the requests the viewer decides: their own keys, and
 *    every key for a pod admin (decision 2), newest first;
 *  - `get({id})`: one request, with the change, why (its refusals) and what
 *    Allow does (the preview, the computer's limit rising included);
 *  - `allow({id, shown, levels?, raiseComputer?})`: the key widens in place through
 *    `access.change`'s facade (no new key); a credential door with a proof of
 *    presence (`SENSITIVE_ACTIONS`). Once allowed, the latest run its
 *    refusals failed runs again, once per automation (`rerun-blocked.ts`);
 *  - `dismiss({id})`: "Not now".
 *
 * SESSION doors only: a key or an agent files a request through the MCP tool
 * `synap_request_access`, and never reads or decides one here.
 */

import { z } from "zod";
import { REQUEST_PERMISSIONS_MAX } from "@synap-core/types/grants";
import { credentialProcedure, protectedProcedure, router } from "../trpc.js";
import { doorMeta } from "../access/door-rule.js";
import { presenceInput } from "../utils/presence-input.js";
import {
  allowAccessRequest,
  dismissAccessRequest,
  getAccessRequest,
  listAccessRequests,
} from "../services/access-requests/requests.js";
import { rerunBlockedAutomations } from "../services/access-requests/rerun-blocked.js";
import { closeQuestionsAllowedBy } from "../services/access-requests/question-permission.js";
import { viewerLocale } from "../services/access-reading.js";
import { AreaLevelsSchema, assertSignedIn } from "./access-shared.js";

const ShownPermissions = z
  .array(z.string().max(120))
  .max(REQUEST_PERMISSIONS_MAX);

export const accessRequestsRouter = router({
  /** The requests the viewer decides (their keys; every key for an admin). */
  list: protectedProcedure
    .input(z.object({ status: z.enum(["open", "all"]).optional() }).optional())
    .query(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      return listAccessRequests({
        viewerId: ctx.userId,
        status: input?.status,
      });
    }),

  /** One request: the change, why (its refusals), and what Allow does. */
  get: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      return getAccessRequest({ id: input.id, viewerId: ctx.userId });
    }),

  /**
   * Allow: the request's key widens in place (no new key). `levels` = "Allow
   * less…" (area levels chosen in the editor); `raiseComputer` = the person
   * saw that its computer's limit rises too; `shown` = what they were shown
   * (required), so a request that changed since is refused (CONFLICT), never
   * allowed.
   */
  allow: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        id: z.string().uuid(),
        levels: AreaLevelsSchema.optional(),
        raiseComputer: z.boolean().optional(),
        shown: z.object({
          permissions: ShownPermissions,
          computer: ShownPermissions,
          areas: AreaLevelsSchema.optional(),
        }),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      return allowAccessRequest({
        id: input.id,
        actorId: ctx.userId,
        levels: input.levels,
        raiseComputer: input.raiseComputer,
        shown: input.shown,
        locale: await viewerLocale(ctx.userId),
        // Allowed (by THIS Allow, the one that closed it): the latest run
        // its refusals failed runs again, once per automation, through the
        // trigger door as the person who allowed it (plan aad5dabc S1). A
        // part still waiting on an approval runs nothing.
        onAllowed: async () => {
          const { automationsRouter } = await import("./automations.js");
          await rerunBlockedAutomations({
            requestId: input.id,
            // The run again is the blocked run as it stood (its own subject,
            // no payload): not input of whoever allowed it.
            trigger: (t) =>
              automationsRouter
                .createCaller({
                  ...ctx,
                  runInputFromDoor: { subjectEntityId: t.subjectEntityId },
                })
                .trigger(t),
          });
          // The questions of this key that waited on it close, each with a
          // receipt and a line in its room (`closeAsk`, the one slot door).
          await closeQuestionsAllowedBy(input.id);
        },
      });
    }),

  /** "Not now": closes it; a refusal does not re-file it for a week. */
  dismiss: protectedProcedure
    .meta(
      doorMeta({
        class: "person-only",
        act: "record.change",
        target: { on: "row", table: "access_requests", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      assertSignedIn(ctx);
      return dismissAccessRequest({ id: input.id, actorId: ctx.userId });
    }),
});
