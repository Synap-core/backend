/**
 * The typed refusals of a package update: a `TRPCError` (so tRPC and the Hub
 * map its status the usual way) that also names a `reasonCode` a client
 * branches on instead of the sentence's wording.
 *
 *   INVALID_CATALOG_DEFINITION  400  the catalog's definition does not fit the
 *                                    pod's schema; the sentence names the
 *                                    template and each failing field, and the
 *                                    zod issues travel as `fieldErrors` (tRPC
 *                                    `data.fieldErrors`, Hub `fieldErrors`).
 *   NEEDS_PERSON                403  only a person can do it, on pod admin
 *                                    (agree to data changes, change a view).
 *   CHOICES_NEEDED              400  a field both sides changed needs a
 *                                    choice (`choices`), which pod admin asks.
 *   PAGE_OUT_OF_DATE            412  what it offers changed since the page
 *                                    was opened: reload it.
 *   CANNOT_OPEN            403, 409  a ticked skill cannot be opened further,
 *                                    or a ticked item cannot come from its
 *                                    space; the sentence says why. Untick it.
 *
 * The code rides on the error AND on its `cause`: tRPC's formatter forwards
 * `cause.reasonCode` (init-trpc.ts), and the Hub door reads it with
 * `refusalReasonOf`, duck-typed, so a `TRPCError` from another copy of the
 * module still reads.
 */

import { TRPCError } from "@trpc/server";
import { getActingAgentUserId } from "@synap/database";
import { untilMovesRef } from "@synap-core/types/waits";
import {
  zodIssuesSentence,
  type ZodIssueLike,
} from "../../utils/zod-field-errors.js";

/** What applying every update at once answers to anyone else. */
export const POD_WIDE_UPDATES_ARE_ADMINS =
  "Only a pod admin may apply updates for the whole pod.";

export const PACKAGE_UPDATE_REFUSALS = [
  "INVALID_CATALOG_DEFINITION",
  "NEEDS_PERSON",
  "CHOICES_NEEDED",
  "PAGE_OUT_OF_DATE",
  "CANNOT_OPEN",
] as const;
export type PackageUpdateRefusal = (typeof PACKAGE_UPDATE_REFUSALS)[number];

type RefusalError = TRPCError & { reasonCode: PackageUpdateRefusal };

export function packageUpdateRefusal(
  code: "BAD_REQUEST" | "FORBIDDEN" | "CONFLICT" | "PRECONDITION_FAILED",
  reasonCode: PackageUpdateRefusal,
  message: string,
  /** Extra fields for the cause (zod `issues` + `name` for field errors). */
  causeFields: Record<string, unknown> = {}
): RefusalError {
  // The cause's message is the code, never the sentence: tRPC's formatter
  // swaps a message equal to a ZodError cause's for the bare field list, which
  // would drop the template's name.
  const cause = Object.assign(new Error(reasonCode), causeFields, {
    reasonCode,
  });
  const err = new TRPCError({ code, message, cause }) as RefusalError;
  err.reasonCode = reasonCode;
  return err;
}

/**
 * How an agent asks the person for a whole-space update so the ask closes by
 * itself: one act ask per space, on that space being up to date.
 */
export function askThatClosesOnUpdate(workspaceIds: readonly string[]): string {
  const refs = workspaceIds.map((workspaceId) =>
    untilMovesRef({ kind: "template", workspaceId })
  );
  return refs.length === 1
    ? `To ask them, file an act ask with resolvesWhen {"moves":"${refs[0]}"}: it closes by itself once that space is up to date.`
    : `To ask them, file one act ask per space with resolvesWhen {"moves":"<ref>"} (${refs.join(", ")}): each closes by itself once that space is up to date.`;
}

/** The acting agent of a call, the way the governed doors derive it. */
export function actingAgentOf(ctx: {
  agentUserId?: string | null;
}): string | undefined {
  return getActingAgentUserId() ?? (ctx.agentUserId || undefined);
}

/** A person's act: an agent credential is refused NEEDS_PERSON. */
export function refuseAgentCaller(
  ctx: { agentUserId?: string | null },
  message: string
): void {
  if (actingAgentOf(ctx)) {
    throw packageUpdateRefusal("FORBIDDEN", "NEEDS_PERSON", message);
  }
}

/**
 * The catalog definition of `slug` failed the pod's schema: one sentence that
 * names the template and each failing field; the cause reads as a ZodError
 * (`name` + `issues`), so both doors project the same `fieldErrors`.
 * Incident 2026-11-02: Content OS's "Produce Content" stage goal was 5,225
 * characters against the 5,000 cap, and pod admin said only "invalid
 * definition".
 */
export function invalidCatalogDefinition(
  slug: string,
  zodError: { issues: readonly ZodIssueLike[] }
): RefusalError {
  return packageUpdateRefusal(
    "BAD_REQUEST",
    "INVALID_CATALOG_DEFINITION",
    `The catalog's definition of "${slug}" does not fit this pod (${zodIssuesSentence(zodError.issues)}). Nothing was applied: the template needs fixing in the catalog.`,
    { name: "ZodError", issues: zodError.issues }
  );
}

/** The refusal's `reasonCode`, when the error (or its cause) is one of these. */
export function refusalReasonOf(err: unknown): PackageUpdateRefusal | null {
  let cursor: unknown = err;
  for (
    let depth = 0;
    cursor && typeof cursor === "object" && depth < 3;
    depth++
  ) {
    const code = (cursor as { reasonCode?: unknown }).reasonCode;
    if (
      typeof code === "string" &&
      (PACKAGE_UPDATE_REFUSALS as readonly string[]).includes(code)
    )
      return code as PackageUpdateRefusal;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return null;
}
