/**
 * External Skills API — /api/external/skills
 *
 * Option C: Skills as HTTP-Invokable Operations.
 * Lets external callers (Claude Code, custom agents, scripts) list and invoke
 * skills on a data pod via HTTP + API key auth (scope: skills.invoke).
 *
 * GET  /           — list active skills visible to the API key owner
 * POST /:id/invoke — invoke a skill by ID
 *
 * Auth: Bearer API key with scope "skills.invoke" (handled by externalApiKeyAuth).
 * Execution: the ONE capability door `executeCapability` (gate → IS sandbox),
 *   with the acting agent of an agent key threaded to the gate.
 */

import { Hono } from "hono";
import { z } from "zod";
import { db, eq, and, or, inArray, membershipHolderIds } from "@synap/database";
import { skills, workspaceMembers } from "@synap/database/schema";
import { executeCapability } from "../../services/capabilities/execute-capability.js";
import { createLogger } from "@synap-core/core";
import { externalApiKeyAuth, type ExternalApiVariables } from "./middleware.js";

const logger = createLogger({ module: "external-skills" });

const invokeBodySchema = z.object({
  input: z.record(z.string(), z.unknown()).optional(),
});

export const externalSkillsApp = new Hono<{
  Variables: ExternalApiVariables;
}>();

// ── List active skills ────────────────────────────────────────────────────────

/**
 * GET /
 * Returns all active skills that the API key owner may see:
 *   - scope = "pod"       → visible to all users on the pod
 *   - scope = "user"      → only the owning user
 *   - scope = "workspace" → members of the related workspace
 *
 * For simplicity the query fetches all active skills and filters in-memory
 * for workspace-scoped ones, because the workspace membership join is cheaper
 * to express at the application layer for this low-frequency endpoint.
 */
externalSkillsApp.get("/", externalApiKeyAuth("skills.invoke"), async (c) => {
  const userId = c.get("userId");

  // Fetch all active pod-scoped or user-owned skills in one query.
  // Workspace-scoped skills need a membership check — done below.
  const rows = await db.query.skills.findMany({
    where: and(
      eq(skills.status, "active"),
      or(eq(skills.scope, "pod"), eq(skills.userId, userId))
    ),
    columns: {
      id: true,
      name: true,
      description: true,
      scope: true,
      parameters: true,
      executionMode: true,
      timeoutSeconds: true,
      kind: true,
    },
  });

  // Also fetch workspace-scoped skills whose workspace the user belongs to.
  const workspaceSkills = await db
    .select({
      id: skills.id,
      name: skills.name,
      description: skills.description,
      scope: skills.scope,
      parameters: skills.parameters,
      executionMode: skills.executionMode,
      timeoutSeconds: skills.timeoutSeconds,
      kind: skills.kind,
    })
    .from(skills)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, skills.workspaceId!),
        inArray(workspaceMembers.userId, membershipHolderIds(userId))
      )
    )
    .where(and(eq(skills.status, "active"), eq(skills.scope, "workspace")));

  // Deduplicate (a skill could theoretically match both queries if data is inconsistent)
  const seen = new Set<string>();
  const combined = [...rows, ...workspaceSkills].filter((s) => {
    if (seen.has(s.id)) return false;
    seen.add(s.id);
    return true;
  });

  return c.json(combined);
});

// ── Invoke a skill ────────────────────────────────────────────────────────────

/**
 * POST /:id/invoke
 * Mirrors tRPC skills.execute:
 *   1. Look up skill, verify active + accessible.
 *   2. executeCapability: gate (agent → grant/propose) → IS sandbox.
 *   3. Update metadata.executionCount + metadata.lastTestedAt on a run.
 *   4. Return { success, result } (202 + proposalId when governance proposes).
 *
 * Scope rules:
 *   pod       → any valid skills.invoke key
 *   user      → only if key owner === skill.userId
 *   workspace → only if key owner is a member of skill.workspaceId
 */
externalSkillsApp.post(
  "/:id/invoke",
  externalApiKeyAuth("skills.invoke"),
  async (c) => {
    const userId = c.get("userId");
    const skillId = c.req.param("id")!;

    // Parse + validate request body
    let parsedBody: { input?: Record<string, unknown> };
    try {
      const raw = await c.req.json();
      const parsed = invokeBodySchema.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          { error: "Invalid request body", details: parsed.error.issues },
          400
        );
      }
      parsedBody = parsed.data;
    } catch {
      // Empty body is fine — treat as no input
      parsedBody = {};
    }

    // Look up skill
    const skill = await db.query.skills.findFirst({
      where: eq(skills.id, skillId),
    });

    if (!skill) {
      return c.json({ error: "Skill not found" }, 404);
    }

    if (skill.status !== "active") {
      return c.json(
        { error: `Skill is not active (status: ${skill.status})` },
        400
      );
    }

    // Scope access check
    if (skill.scope === "user" && skill.userId !== userId) {
      return c.json({ error: "Skill not found" }, 404); // Treat as 404 to avoid info leak
    }

    if (skill.scope === "workspace" && skill.workspaceId) {
      const membership = await db.query.workspaceMembers.findFirst({
        where: and(
          eq(workspaceMembers.workspaceId, skill.workspaceId),
          inArray(workspaceMembers.userId, membershipHolderIds(userId))
        ),
        columns: { userId: true },
      });
      if (!membership) {
        return c.json({ error: "Skill not found" }, 404); // Treat as 404 to avoid info leak
      }
    }

    // Run through the ONE capability door (`executeCapability`, the same core
    // behind Hub `POST /capabilities/execute` and MCP `run_capability`): it runs
    // `gateCapabilityExecution` with the acting agent, so an AGENT key's run is
    // governed (grant / propose) instead of executing as the linked human. This
    // door used to POST to the IS itself with only `userId` and no gate at all.
    let outcome: Awaited<ReturnType<typeof executeCapability>>;
    try {
      outcome = await executeCapability({
        skillId,
        parameters: parsedBody.input ?? {},
        workspaceId: skill.workspaceId ?? null,
        userId,
        agentUserId: c.get("agentUserId") ?? null,
      });
    } catch (err) {
      logger.error(
        { skillId, err: err instanceof Error ? err.message : String(err) },
        "Skill execution failed"
      );
      return c.json({ error: "Skill execution failed" }, 502);
    }

    switch (outcome.kind) {
      case "not_found":
        return c.json({ error: "Skill not found" }, 404);
      case "deny":
        return c.json(
          {
            error: `Skill refused by gate: ${outcome.reason}`,
            // A typed refusal (a person's "Never": `DENIED_BY_RULE`).
            ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
            ...(outcome.enable ? { enable: outcome.enable } : {}),
            ...(outcome.enableProposal
              ? { enableProposal: outcome.enableProposal }
              : {}),
          },
          403
        );
      case "proposed":
        // Nothing ran: a reviewable proposal was filed (mirrors tRPC
        // skills.execute's `proposed` shape).
        return c.json(
          {
            success: false as const,
            proposed: true as const,
            proposalId: outcome.proposalId,
            reviewUrl: outcome.reviewUrl,
            ...(outcome.hint ? { hint: outcome.hint } : {}),
          },
          202
        );
      case "dry-run":
        return c.json({
          success: true as const,
          result: { dryRun: true, skillId: outcome.skillId },
        });
      case "error":
        // The skill ran and failed — the IS envelope this door always returned,
        // with the verb's own refusal code as a field (`PDF_ENGINE_OFF`, …):
        // the sentence never carries it.
        return c.json({
          success: false as const,
          error: outcome.message,
          ...(outcome.reasonCode ? { reasonCode: outcome.reasonCode } : {}),
        });
      case "run":
        break;
    }

    // Update execution metadata on a run (mirrors tRPC skills.execute)
    try {
      const currentMeta =
        (skill.metadata as Record<string, unknown> | null) ?? {};
      const execCount =
        ((currentMeta.executionCount as number | undefined) ?? 0) + 1;
      await db
        .update(skills)
        .set({
          metadata: {
            ...currentMeta,
            executionCount: execCount,
            lastTestedAt: new Date().toISOString(),
          },
          updatedAt: new Date(),
        })
        .where(eq(skills.id, skillId));
    } catch (err) {
      // Metadata update failure is non-critical — don't fail the response
      logger.warn(
        { skillId, err: err instanceof Error ? err.message : String(err) },
        "Failed to update skill execution metadata"
      );
    }

    return c.json({
      success: true as const,
      result: outcome.result,
      correlationId: outcome.correlationId,
      ackState: outcome.ackState,
    });
  }
);
