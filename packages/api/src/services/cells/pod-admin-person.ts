/**
 * A yes to a cell's websites is a person's, signed in to pod admin in a
 * browser: the screen that lists them. Never an agent, a key, an app's device
 * token, a hub call or another site on the pod's domain.
 */
import { TRPCError } from "@trpc/server";
import type { Context } from "../../context.js";
import { isBrowserPersonSession } from "../../utils/device-session.js";
import { isPodAdminOrigin } from "../../utils/pod-admin-origin.js";
import { isSignedInPerson } from "../../utils/signed-in-person.js";

/** Is this request a person's own, made from pod admin in their browser? */
export function isPodAdminPerson(ctx: Context): boolean {
  return (
    isSignedInPerson(ctx) &&
    isBrowserPersonSession() &&
    !!ctx.req &&
    isPodAdminOrigin(ctx.req.headers.get("origin"), ctx.req.url)
  );
}

/** {@link isPodAdminPerson}, or refused with where to go. */
export function assertPodAdminPerson(ctx: Context): void {
  if (isPodAdminPerson(ctx)) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "Only a person can choose which websites a cell reaches, signed in to pod admin in a browser. Open the request there. Nothing was changed.",
    cause: { reasonCode: "CELL_SITES_PERSON_ONLY" },
  });
}
