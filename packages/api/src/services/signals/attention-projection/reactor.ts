/**
 * Every fact that changes a needs-you row queues a projection of each session
 * and person it may move. Events close together share one
 * (`sendNeedsYouProjection`): 300 approvals are not 300 reads. Off unless the pod setting `needsYouProjection` is `true`
 * (`pod_settings.settings`, read at each fact, so it flips without a restart):
 * nothing reads the table yet (C3 backfills and compares, C4 cuts over).
 */
import { createLogger } from "@synap-core/core";
import { getBoss, registerReactor, type Reactor } from "@synap/events";
import { sendNeedsYouProjection } from "@synap/jobs/workers/needs-you-projection.js";
import { readPodSettingsKey } from "../../media-copy/backfill-media-copy.js";
import { isProjectedFactType } from "./fact-types.js";

const logger = createLogger({ module: "needs-you-projection" });

/** The pod setting that turns the projector on. Absent = off. */
export const NEEDS_YOU_PROJECTION_SETTING = "needsYouProjection";

/**
 * A failed read is off, and said: a throw here would stop the reactors after
 * this one, for a projection nothing reads yet.
 */
async function projectionOn(): Promise<boolean> {
  try {
    return (await readPodSettingsKey(NEEDS_YOU_PROJECTION_SETTING)) === true;
  } catch (err) {
    logger.warn({ err }, "needs-you projection setting unreadable: skipped");
    return false;
  }
}

const factTypeOf = (p: { subjectType: string; action: string }) =>
  `${p.subjectType}.${p.action}.completed`;

export const needsYouProjectionReactor: Reactor = {
  id: "needs-you-projection",
  match: (payload) => isProjectedFactType(factTypeOf(payload)),
  async handler(payload, { boss }) {
    if (!(await projectionOn())) return;
    const factId = payload.eventId ?? null;
    try {
      // Lazy: the reads behind it load only once a pod turns this on.
      const { targetsMovedBy } = await import("./project-subject.js");
      const targets = await targetsMovedBy({
        factType: factTypeOf(payload),
        subjectId: payload.subjectId,
        userId: payload.userId,
      });
      for (const target of targets)
        await sendNeedsYouProjection(boss, { ...target, factId });
    } catch (err) {
      // The 5-minute tick finds what this event moved, and reports it missed.
      logger.warn({ err, factId }, "needs-you projection not queued");
    }
  },
};

/**
 * A request whose person was written after it was filed: its cards move, for
 * its session and these people, with no fact of its own to queue them.
 */
export async function projectRequestNow(
  proposalId: string,
  userIds: readonly string[]
): Promise<void> {
  if (!(await projectionOn())) return;
  const { targetsMovedBy } = await import("./project-subject.js");
  const factType = "proposal.transition.completed";
  const boss = getBoss();
  for (const userId of userIds)
    for (const target of await targetsMovedBy({
      factType,
      subjectId: proposalId,
      userId,
    }))
      await sendNeedsYouProjection(boss, { ...target, factId: null });
}

let registered = false;

/** Register the reactor, in every process role. Idempotent. */
export function registerNeedsYouProjectionReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(needsYouProjectionReactor);
}
