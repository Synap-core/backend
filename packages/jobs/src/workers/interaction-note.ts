/**
 * "When did we last speak to them" — the daily sweep (CRM recall C-W2, 0359),
 * queue `interaction-sweep`. A meeting linked BEFORE it happened was not an
 * interaction then; once its date has passed it is. Re-reads the edges whose
 * record date falls in the last week (a missed day or two is caught; the door
 * is forward-only, so a re-read is a no-op). A link made or an outreach sent
 * is read at once by the built-in rules (`note_interaction`).
 *
 * What counts and the write live in `@synap/database`
 * (`interaction-evidence.ts`, `note-interaction.ts`); this is the queue and
 * the clock. Failures THROW so pg-boss retries.
 */
import { createLogger } from "@synap-core/core";
import { db, noteInteractionsFrom } from "@synap/database";

const logger = createLogger({ module: "interaction-note" });

export const INTERACTION_SWEEP_QUEUE = "interaction-sweep";
/** Daily at 03:40 UTC. */
export const INTERACTION_SWEEP_CRON = "40 3 * * *";
/** How far back the sweep re-reads record dates. */
export const INTERACTION_SWEEP_LOOKBACK_DAYS = 7;

export async function handleInteractionSweep(
  now: Date = new Date()
): Promise<void> {
  const from = new Date(
    now.getTime() - INTERACTION_SWEEP_LOOKBACK_DAYS * 86_400_000
  );
  const r = await noteInteractionsFrom(db, { recordDatesFrom: from }, now);
  logger.info(
    { evidence: r.evidence, moved: r.moved.length },
    "Interaction sweep done"
  );
}
