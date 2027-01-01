/**
 * The `retire_playbook_starts` effect (`builtin:left-playbook-retires-its-starts`):
 * a playbook left `active` (archived, paused, draft), so the rules that START
 * it are switched off, with their automations.
 *
 * It RETIRES and nothing else: the pass is `applyPlaybookActivators` with
 * `retireOnly`, as the playbook's owner and no agent (the boot pass does the
 * same), so it never creates, changes or re-activates a start. The starts it
 * may touch are the playbook's own seed namespaces, and it remembers them as
 * retired, so activating the playbook later brings them back as it does today.
 * It acts only while some start still has an ACTIVE automation. It reads the playbook's STORED status at plan time and again in the pass: one
 * active again by then keeps its starts. A second run finds nothing to retire.
 */
import { db, eq, playbooks, workspaces } from "@synap/database";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  applyPlaybookActivators,
  hasActiveStart,
} from "../playbooks/playbook-activators.js";

export const retirePlaybookStartsReactionEffect: ReactionEffect = {
  key: "retire_playbook_starts",
  // A fact rule only: a move asks for nothing.
  async plan() {
    return [];
  },
  async planFact(fact) {
    const [pb] = await db
      .select({
        name: playbooks.name,
        status: playbooks.status,
        createdBy: playbooks.createdBy,
        ownerId: workspaces.ownerId,
      })
      .from(playbooks)
      .leftJoin(workspaces, eq(workspaces.id, playbooks.workspaceId))
      .where(eq(playbooks.id, fact.subjectId))
      .limit(1);
    if (!pb || pb.status === "active") return [];
    // Nothing would start it (a switched-off extension paused its automations
    // in its own write): leave every rule exactly as it is, so the switch-on
    // finds what it paused.
    if (!(await hasActiveStart(fact.subjectId))) return [];
    return [
      {
        kind: "act",
        target: { subjectType: "playbook", subjectId: fact.subjectId },
        to: "retire_playbook_starts",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: pb.ownerId ?? pb.createdBy,
        detail: {},
        say: {
          name: pb.name,
          applied: `Switched off what started “${pb.name}”, as it is no longer active.`,
        },
      },
    ];
  },
  async apply(write) {
    const res = await applyPlaybookActivators({
      playbookId: write.target.subjectId,
      userId: write.ownerUserId,
      retireOnly: true,
    });
    // A failed pass throws, so the job is retried.
    const failed = res.outcomes.find((o) => o.status === "failed");
    if (failed) {
      throw new Error(
        `A start of the playbook was not switched off: ${failed.reason ?? failed.key}`
      );
    }
    const refused = res.outcomes.find(
      (o) => o.status === "denied" || o.status === "offered"
    );
    if (refused) {
      return {
        status: "refused",
        detail: `A start of the playbook could not be switched off (${refused.status}).`,
      };
    }
    return res.outcomes.some((o) => o.status === "retired")
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
