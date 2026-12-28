/**
 * THE trigger hop: every emitted event an automation could start on is sent to
 * the `automation-trigger-match` queue, where the matcher
 * (`@synap/jobs` `workers/automation-trigger-matcher.ts`) decides which
 * automation fires. Load-bearing and byte-identical to the reactor it was
 * moved from.
 *
 * Its own file (reactions plan R0) so the reactions lane can change the
 * trigger hop without editing `side-effects.ts`, which lane E owns. It is
 * still REGISTERED in `side-effects.ts`, in its place in the reactor order
 * (5th): the order is the fan-out's order, and this move does not change it.
 */
import { chainCauseOf } from "@synap-core/types/lifecycle";
import type { Reactor } from "./reactors.js";

export const automationTriggerMatchReactor: Reactor = {
  id: "automation-trigger-match",
  // No `match`: every event reaches the matcher, a thing that belongs to no
  // space included (a synced email, an AI's decision saved with no space).
  // WHICH automations it may start is the matcher's one rule
  // (`noSpaceEventReachesEverySpace`).
  async handler(payload, { boss }) {
    // The chain, as THE cause record whichever form the emit carried it in:
    // the job carries only `cause` (R2).
    const cause = chainCauseOf(payload);
    await boss.send("automation-trigger-match", {
      eventType: `${payload.subjectType}.${payload.action}.completed`,
      subjectId: payload.subjectId,
      userId: payload.userId,
      workspaceId: payload.workspaceId,
      data: payload.data,
      // Provenance: WHICH `events` row this is. Top-level, never inside `data`
      // — see the fingerprint warning on `SideEffectPayload.eventId`. Null for
      // an emit with no log row, which is the honest answer, not a loss.
      eventId: payload.eventId ?? null,
      // A durable event's id IS its fingerprint (the matcher reads it).
      ...(payload.durable && payload.eventId ? { durable: true } : {}),
      ...(cause ? { cause } : {}),
      sessionId: payload.sessionId ?? null,
      // Sync-origin payloads reach the matcher (so an opted-in automation can
      // still fire); the matcher, not this reactor, decides who skips.
      ...(payload.origin ? { origin: payload.origin } : {}),
      // A pod-wide subject announced from a space (a shared role attached
      // from the CRM): the matcher fans it out beyond that space.
      ...(payload.podWideSubject ? { podWideSubject: true } : {}),
      // CONFUSED-DEPUTY GUARD: carry the event's ACTOR as the causal-chain
      // producer. Agent-authored governed writes emit with `userId = agentUserId`
      // (the Hub write door collapses the two), so this IS the producing agent
      // for an agent write and the human for a human write. The trigger matcher
      // threads it to the executor, which governs the fired automation's
      // THEN-actions against this producer — confirming agent-ness first, so a
      // human producer is a no-op (owner path unchanged).
      producerAgentUserId: payload.userId,
    });
  },
};
