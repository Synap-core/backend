/**
 * ONE body for turning a tool's execution approval on or off, after the door
 * has decided who may ask (`tools.setApproved`: the proof of presence for an
 * ON, the agent refusal; `capabilities.enableMany`: one proof for a set).
 * Owner-gated: a workspace tool needs the workspace OWNER or a pod admin (as
 * an MCP server does), a pod-wide (null-workspace) tool pod admin. An
 * unapproved tool is refused by the dispatcher (`external-dispatch.ts`).
 */
import { TRPCError } from "@trpc/server";
import { db, eq, tools } from "@synap/database";
import type { Tool } from "@synap/database/schema";
import {
  getWorkspaceRole,
  isPodAdmin,
  requirePodAdmin,
} from "../../utils/workspace-role.js";
import { lockTools } from "../tools/lock-tools.js";
import { fillEmptyMarks } from "./shared-key-marks.js";
import { marksOfTurningOn } from "./shared-key-target.js";
import { isFormToolMetadata } from "../forms/form-definition.js";

/**
 * A PUBLIC FORM is a `tools` row whose `metadata.form` holds its definition,
 * token hash and actor (Sites W4). `update` below edits metadata with NO
 * governance check (the config-only carve-out), so a generic door could swap a
 * form's kind, actor or token hash. Every mutating door here refuses a form
 * row — and refuses to CREATE one — the forms door
 * (`services/forms/form-service.ts`) is its only writer.
 */
export function refuseFormRow(metadata: unknown): void {
  if (isFormToolMetadata(metadata)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This tool is a public form. Manage it through the forms door (forms.*), not the generic tool doors.",
    });
  }
}

export async function setToolApproved(input: {
  userId: string;
  toolId: string;
  approved: boolean;
  /**
   * Turning it on: where it sends its key, as the person saw it. They stand
   * behind that. Without it the tool goes on and nobody new stands behind it.
   */
  digest?: string;
}): Promise<Tool> {
  const existing = await db.query.tools.findFirst({
    where: eq(tools.id, input.toolId),
  });
  if (!existing)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Tool ${input.toolId} not found`,
    });
  refuseFormRow(existing.metadata);
  // A way to connect of a tool (0491) is turned on through its anchor, never
  // alone: an approved method row would be a credentialed tool outside the
  // anchor's governance (the dispatcher's method pick is slice M2). Turning
  // one OFF stays allowed.
  if (existing.methodOf && input.approved) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `"${existing.name}" is a way to connect of another tool, not a tool of its own: turn on that tool instead.`,
    });
  }
  if (existing.workspaceId) {
    const role = await getWorkspaceRole(input.userId, existing.workspaceId);
    if (role !== "owner" && !(await isPodAdmin(input.userId))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only workspace owners and pod admins can approve tool execution.",
      });
    }
  } else {
    // Pod-wide (null-workspace) tool — pod-level privileged action.
    await requirePodAdmin(input.userId);
  }

  return db.transaction(async (tx) => {
    // The tool and its ways to connect, as they stand until this commits.
    const rows = await lockTools(tx, [input.toolId]);
    const ids = rows.map((r) => r.id);
    // Whoever saw where it sends its key, ways included, stands behind it.
    const marks =
      input.approved && input.digest
        ? await marksOfTurningOn(tx, input.userId, rows, input.digest)
        : [];
    // Read while the tool is still off: an empty mark is written as it goes on.
    if (input.approved) await fillEmptyMarks(tx, { tools: ids, servers: [] });
    for (const [id, targetVouchedBy] of marks)
      await tx.update(tools).set({ targetVouchedBy }).where(eq(tools.id, id));
    const [tool] = await tx
      .update(tools)
      .set({ approved: input.approved, updatedAt: new Date() })
      .where(eq(tools.id, input.toolId))
      .returning();
    return tool as Tool;
  });
}
