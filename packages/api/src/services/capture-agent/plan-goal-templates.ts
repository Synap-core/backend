/**
 * A plan's goal step that names a goal template (`playbookId`, `params`):
 * filled in BEFORE the plan is filed, so the person reviews the goal's own
 * end state and checks, and the apply starts exactly that text. The same
 * copy `startTrack` makes, carried the same way (`goalOrigin`, the goal's
 * id), so the approval never reads the template again.
 *
 * What makes it worth a step: a new project and its first goal are one wish
 * ("I'm starting a business, I need my first clients") and one request. Apart,
 * the goal waits until the project is approved, and is often never started.
 */
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import type { TrackActor } from "../tracks/tracks-service.js";

export async function fillPlanGoalTemplates(
  operations: CompositeProposalOperation[],
  actor: TrackActor
): Promise<void> {
  const refuse = (index: number, reason: string): never => {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Step ${index + 1} (create_track): ${reason} Nothing was filed.`,
    });
  };
  for (const [index, op] of operations.entries()) {
    if (op.op !== "create_track" || index >= 0) continue;
    if (!op.playbookId) {
      if (op.params)
        refuse(index, "params answer a template: name playbookId.");
      continue;
    }
    const { loadTrackMethod, resolveTrackParams, buildTrackSnapshot } =
      await import("../tracks/tracks-service.js");
    const { goalContentFromTemplate, isGoalTemplate, readGoalOrigin } =
      await import("../tracks/goal-template.js");
    const { readGoalTemplate } = await import("../../schemas/goal-template.js");
    const template = await loadTrackMethod(op.playbookId, actor);
    if (!isGoalTemplate(template))
      refuse(
        index,
        `"${template.name}" has stages: it is not a goal template.`
      );
    const read = readGoalTemplate(template.metadata);
    if ("goal" in read && read.goal?.subProject)
      refuse(
        index,
        `"${template.name}" opens its own sub-project: start it with start_track on the project it belongs to.`
      );
    const params = resolveTrackParams(template.params, op.params ?? {});
    const id = randomUUID();
    const content = goalContentFromTemplate(template, params, id);
    const origin = readGoalOrigin(buildTrackSnapshot(template));
    if (!origin)
      refuse(index, `"${template.name}" cannot be read as a template.`);
    op.id = id;
    op.goalOrigin = origin as unknown as Record<string, unknown>;
    op.params = params;
    op.name = op.name?.trim() || template.name;
    op.endState ??= content.endState;
    if (!op.criteria && content.criteria)
      op.criteria = content.criteria as unknown as Array<
        Record<string, unknown>
      >;
    if (!op.workKind && content.workKind) op.workKind = content.workKind;
  }
}
