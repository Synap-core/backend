/**
 * MCP tool handler — update an installed package to the catalog's version
 * (founder, 29 Nov 2026: an agent updates a space itself; the person
 * approves). The SAME function as Hub `POST /package-updates/{slug}/apply`
 * (the CLI's `synap templates update <slug>`): `applyPackageUpdate`, with the
 * caller's own context, so an agent's update is FILED for the person
 * (`apply-whole.ts` `fileSpaceUpdate` → `proposeTemplateApply`, a
 * `workspace/update` `template_update` proposal) and never applied here.
 * Pod admins only, like the Hub door.
 *
 * What this door adds is only the read the route leaves to its client: the
 * installed package's standing (`listInstalledPackages`), so an agent that
 * names no version gets the catalog's current one, and a slug that is not
 * installed, already current, or not comparable is refused with why before
 * anything is filed.
 */
import { TRPCError } from "@trpc/server";
import { packageUpdateComparedBy } from "@synap-core/types/package-updates";
import { assertPodAdmin } from "../../../trpc.js";
import { createHubProtocolCallerContext } from "../../hub-protocol/utils.js";
import { listInstalledPackages } from "../../../services/package-updates/standing.js";
import { applyPackageUpdate } from "../../../services/package-updates/apply.js";
import { refusalReasonOf } from "../../../services/package-updates/refusals.js";
import { ok, requireScope, type McpHandlerMap } from "./shared.js";

// A blank string the input accepts reads as absent (kept: the schema takes "").
const text = (v: string | undefined): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;

const refused = (code: string, error: string, extra?: object) =>
  ok({ status: "refused", code, error, ...extra });

export const packageUpdateHandlers = {
  synap_apply_package_update: async (ctx) => {
    requireScope(ctx.apiKeyScopes, "mcp.write", ctx.toolName);
    const slug = text(ctx.args.slug);
    if (!slug)
      return refused(
        "BAD_REQUEST",
        "Name the installed package by its catalog slug (synap_template_health `packageSlug`)."
      );
    const expected = text(ctx.args.expectedVersion);
    const workspaceId = text(ctx.args.workspaceId);

    try {
      await assertPodAdmin(ctx.userId);
    } catch (err) {
      if (err instanceof TRPCError && err.code === "FORBIDDEN")
        return refused(
          "FORBIDDEN",
          "Only a pod owner or admin updates installed packages: ask them."
        );
      throw err;
    }

    const installed = (await listInstalledPackages()).filter(
      (p) => p.slug === slug
    );
    // The package the apply door updates (`applyPackageUpdate`): its rows
    // compared field by field, else the whole package (a space, a capability).
    const pkg =
      installed.find((p) => packageUpdateComparedBy(p.kind) === "field") ??
      installed.find((p) => packageUpdateComparedBy(p.kind) === "package");
    if (!pkg)
      return refused(
        "NOT_INSTALLED",
        `Nothing on this pod is installed from "${slug}". synap_template_health lists each space's template slug.`
      );
    if (workspaceId && !pkg.workspaceIds.includes(workspaceId))
      return refused(
        "NOT_IN_SPACE",
        `"${slug}" is not updated in that space.`,
        { workspaceIds: pkg.workspaceIds }
      );
    if (pkg.hasUpdate === null)
      return refused(
        "CANNOT_COMPARE",
        `"${slug}" cannot be compared with the catalog: ${pkg.reason ?? "no reason recorded"}`
      );
    if (pkg.hasUpdate === false && pkg.waitsForSetup)
      return refused(
        "ALREADY_CURRENT",
        `"${slug}" has no update: all of it is here but what waits for the person's setup (${pkg.waitsForSetup.join("; ")}). They set it up, then finish it on pod admin.`
      );
    if (pkg.hasUpdate === false)
      return refused(
        "ALREADY_CURRENT",
        `"${slug}" is already at the catalog's version (${pkg.installedVersion ?? "unknown"}): nothing to update.`
      );
    if (expected && expected !== pkg.latestVersion)
      return refused(
        "VERSION_MOVED",
        `The catalog's version of "${slug}" is ${pkg.latestVersion ?? "unknown"}, not ${expected}. Read it again (synap_template_health), or omit expectedVersion.`,
        { latestVersion: pkg.latestVersion }
      );
    const targetVersion = expected ?? pkg.latestVersion;
    if (!targetVersion)
      return refused(
        "CANNOT_COMPARE",
        `The catalog's version of "${slug}" cannot be read.`
      );

    // The caller's own context, with the acting agent, as the Hub door
    // builds it: each governed door sees who is writing.
    const callerCtx = await createHubProtocolCallerContext(
      ctx.userId,
      ctx.apiKeyScopes,
      null,
      null,
      ctx.sessionId ?? null,
      ctx.keyType === "is_internal" ? undefined : ctx.agentUserId,
      ctx.keyType,
      ctx.keyWorkspaceId
    );
    try {
      const result = await applyPackageUpdate(callerCtx, {
        slug,
        expectedVersion: targetVersion,
        choices: {},
      });
      return ok({
        ...result,
        installedVersion: pkg.installedVersion,
        targetVersion,
      });
    } catch (err) {
      if (!(err instanceof TRPCError)) throw err;
      const reviewUrl = (err.cause as { reviewUrl?: unknown } | undefined)
        ?.reviewUrl;
      return refused(refusalReasonOf(err) ?? err.code, err.message, {
        ...(typeof reviewUrl === "string" ? { reviewUrl } : {}),
      });
    }
  },
} satisfies McpHandlerMap;
