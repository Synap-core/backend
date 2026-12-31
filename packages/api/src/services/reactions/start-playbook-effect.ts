/**
 * The `start_playbook` effect (R3, an explicit-target effect): a playbook is
 * started on the target thing through THE run door (`runPlaybook`): its
 * run choice, its filing, its session, its params (a required one the rule
 * cannot give is OWED on the session, `onMissingRequired: "owe"`, as the
 * automation step does: nobody is there to fill a form).
 *
 * An ACT (`kind: "act"`): it opens a run and moves no status itself. At most
 * one live run of the playbook per thing (`idempotentBySubject`, the
 * automation path's flag, with its cooldown after a failed run): a second
 * rule starting the same playbook on the same thing finds the live run and
 * starts nothing (`unchanged`). A run that already ended is no longer live, so
 * a move delivered again is held by its own claim (`once-per-fact.ts`). The
 * target must be a THING (an entity): a playbook runs on a subject.
 *
 * Runs as the thing's owner, in the playbook's space, else the thing's.
 * KNOWN LIMIT: the session it opens does not carry the move's chain (the
 * session stamp, `run-session-chain.ts`, holds only an automation's link), so
 * a write made inside that session starts a new chain; the one-live-run rule
 * is what bounds a loop through it. Unifying the stamp is the R2 follow-up
 * named there.
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import { db, eq, playbooks } from "@synap/database";
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { refusalCodeInCause } from "../../utils/trpc-cause-code.js";
import { runPlaybook } from "../playbooks/run-playbook.js";
import { readEffectTarget } from "./effect-targets.js";
import { oncePerFact } from "./once-per-fact.js";

async function readPlaybook(id: string) {
  const [row] = await db
    .select({
      id: playbooks.id,
      name: playbooks.name,
      workspaceId: playbooks.workspaceId,
    })
    .from(playbooks)
    .where(eq(playbooks.id, id))
    .limit(1);
  return row ?? null;
}

export const startPlaybookEffect: TargetedEffect<"start_playbook"> = {
  key: "start_playbook",
  async planFor(target, { playbookId }) {
    // A playbook runs on a thing: any other target has nothing to start.
    if (target.subjectType !== "entity") return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    const playbook = await readPlaybook(playbookId);
    if (!playbook) return null;
    const it = facts.name ? `“${facts.name}”` : "it";
    return {
      kind: "act",
      target,
      to: `start_playbook:${playbookId}`,
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: {
        playbookId,
        workspaceId: playbook.workspaceId ?? facts.workspaceId,
      },
      say: {
        name: facts.name ?? "",
        applied: `Started “${playbook.name}” on ${it}.`,
      },
    };
  },
  async apply(write, ctx) {
    const workspaceId =
      (write.detail.workspaceId as string | null) ??
      ctx.transition.workspaceId ??
      null;
    if (!workspaceId) {
      return {
        status: "refused",
        detail: "no space to run in: the playbook and its thing are pod-wide",
      };
    }
    return oncePerFact(write, ctx, async () => {
      try {
        const result = await runPlaybook({
          playbookId: String(write.detail.playbookId),
          workspaceId,
          userId: write.ownerUserId,
          subjectId: write.target.subjectId,
          onMissingRequired: "owe",
          idempotentBySubject: true,
        });
        if (result.run === null && "skipped" in result && result.skipped) {
          return { status: "refused", detail: `skipped: ${result.skipped}` };
        }
        if ("reused" in result && result.reused) return { status: "unchanged" };
        if ("alreadyRunning" in result && result.alreadyRunning) {
          return { status: "unchanged" };
        }
        return { status: "applied", transitionIds: [] };
      } catch (err) {
        // The run door's refusal: said, never retried. A server fault it
        // wrapped is not one.
        if (refusalCodeInCause(err)) {
          return {
            status: "refused",
            detail: err instanceof Error ? err.message : String(err),
          };
        }
        throw err;
      }
    });
  },
};

export const startPlaybookReactionEffect =
  targetedReactionEffect(startPlaybookEffect);
