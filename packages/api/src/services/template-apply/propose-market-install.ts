/**
 * An AGENT's `market.install` of a Synap space pack (kind `template`, the
 * official catalog) files through the ONE template filing door (R2 W1, plan
 * 7bf4b122 "Space pack install: from friction to feature"): the checks run
 * BEFORE the person is asked (`admitTemplateApply`: one space per domain, the
 * write-free preflight against the live pod), then `proposeTemplateApply`
 * files the same `workspace/create` (or `workspace/update`, for a slug some
 * space already holds) the Hub `/packages/apply` door files: the full
 * definition, what approving brings (`contents`), the agent's reason and the
 * session it works in.
 *
 * It replaced a thin `capability.install` row (slug, kind, version) that
 * carried no definition, no contents and no reason, and whose conflicts showed
 * only after the person approved (`approval_failed`).
 *
 * Out of this door, on purpose:
 *  - a pack from a source a person ADDED keeps `capability.install`: its
 *    approval pins the exact listing it disclosed (`listingSha256`), re-runs
 *    the source's trust gate and the takeover checks, and forces the
 *    namespace to the source-qualified id (`applyMarketInstall`), none of
 *    which the template executor knows;
 *  - a PERSON's install request (a member who may not install it where it
 *    lands) keeps `capability.install`: its install-rung stamp decides who
 *    may approve it.
 */
import { TRPCError } from "@trpc/server";
import { openLink } from "../../utils/deep-links.js";
import { appliedPackageVersion } from "../applied-package-version.js";
import {
  admitTemplateApply,
  proposeTemplateApply,
  type PackageApplyBody,
} from "./propose.js";

/** The `market.install` verb, as the filed proposal names its door (`via`). */
export const MARKET_INSTALL_VIA = "market.install" as const;

/** Most an agent's install reason keeps (the verb's own schema caps it too). */
export const MARKET_INSTALL_REASON_MAX = 500;

export async function proposeAgentTemplateInstall(input: {
  slug: string;
  /** The definition the install would apply: the catalog's, or a payload (RC4). */
  definition: Record<string, unknown>;
  /** The catalog's version of `definition` (ignored for a payload). */
  catalogVersion?: string | null;
  /** True when `definition` came from the caller (RC4), not the catalog. */
  supplied: boolean;
  userId: string;
  agentUserId: string;
  sessionId?: string | null;
  reason?: string | null;
  projectId?: string;
  projectName?: string;
}): Promise<{ status: "proposed"; proposalId: string; reviewUrl: string }> {
  const raw = input.definition;
  const rawMeta =
    raw._meta && typeof raw._meta === "object"
      ? (raw._meta as Record<string, unknown>)
      : {};
  // The catalog's version names a catalog body; a payload is versioned by the
  // hash of what was sent, never by its own label (the Hub door's rule,
  // `applied-package-version.ts`).
  const version = input.supplied
    ? appliedPackageVersion(raw)
    : (input.catalogVersion ?? undefined);
  const candidate = {
    ...raw,
    _meta: {
      ...rawMeta,
      slug: input.slug,
      ...(version ? { version } : {}),
    },
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.projectName ? { projectName: input.projectName } : {}),
  };
  // PARSED as the Hub door parses it: the stored body is what the approval
  // applies, with the same defaults (dynamic import: the Hub route graph).
  const { PackageApplySchema } =
    await import("../../routers/hub-protocol/rest/packages.js");
  const parsed = PackageApplySchema.safeParse(candidate);
  if (!parsed.success) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Package "${input.slug}" has an invalid definition, so nothing was filed.`,
    });
  }
  const body = parsed.data as PackageApplyBody;

  // Refused BEFORE governance, as at every filing door: the person is never
  // asked for an install that could not apply.
  const admission = await admitTemplateApply({ userId: input.userId, body });
  if (!admission.ok && admission.refusal === "one-space-per-domain") {
    throw new TRPCError({
      code: "CONFLICT",
      message: `${admission.reply.guidance} Nothing was filed.`,
      cause: {
        code: "TEMPLATE_SPACE_EXISTS",
        workspaceId: admission.reply.workspaceId,
        workspaceName: admission.reply.workspaceName,
      },
    });
  }
  if (!admission.ok) {
    const { preflight } = admission;
    const conflicts = preflight.profiles.conflicts.map(
      (cf) =>
        `${cf.slug} (declared ${cf.declaredKind}, exists as ${cf.existingKind})`
    );
    throw new TRPCError({
      code: "CONFLICT",
      message: `"${input.slug}" would not apply cleanly to this pod (${
        preflight.validationErrors.join("; ") ||
        (conflicts.length > 0
          ? `kind conflict: ${conflicts.join(", ")}`
          : "a kind it declares conflicts with the pod's")
      }). Nothing was filed.`,
      cause: { code: "TEMPLATE_PREFLIGHT_FAILED" },
    });
  }

  const reason = input.reason?.trim().slice(0, MARKET_INSTALL_REASON_MAX);
  const filed = await proposeTemplateApply({
    userId: input.userId,
    agentUserId: input.agentUserId,
    body,
    via: MARKET_INSTALL_VIA,
    // The catalog's own definition; a payload is content the caller sent.
    catalogFixed: !input.supplied,
    ...(reason ? { reasoning: reason } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
  });
  if (filed.kind === "denied") {
    throw new TRPCError({ code: "FORBIDDEN", message: filed.reason });
  }
  if (filed.kind === "granted") {
    // An agent's space-pack install asks in every pod mode (founder, 17 Dec
    // 2026: "Space-pack installs keep approval"). A gate that let it through
    // is refused here, fail-closed: nothing is installed without the person.
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Installing "${input.slug}" must be approved by the person, and no approval was filed. Nothing was installed.`,
      cause: { code: "TEMPLATE_INSTALL_NOT_PROPOSED" },
    });
  }
  return {
    status: "proposed",
    proposalId: filed.proposalId,
    reviewUrl: openLink(filed.proposalId),
  };
}
