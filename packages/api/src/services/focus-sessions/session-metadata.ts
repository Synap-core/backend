import {
  drizzleSql,
  focusSessions,
  SESSION_HANDED_AT_KEY,
  SESSION_HANDED_ROLE_KEY,
  SESSION_STARTED_BY_AGENT_KEY,
  SESSION_WORKSPACE_PLACEMENT_KEY,
} from "@synap/database";
import type { SQL } from "@synap/database";
import {
  CHECK_GATE_METADATA_KEY,
  HELD_GRADE_METADATA_KEY,
} from "@synap-core/types/focus-sessions";

/**
 * Merge a sub-object into `focus_sessions.metadata` without clobbering the
 * rest of the bag — ONE helper for every session-lifecycle stamp (triage,
 * conversion receipts). JSONB `||` is a shallow merge: pass the whole
 * sub-object you want stored under its key.
 */
export function mergeSessionMetadata(patch: Record<string, unknown>): SQL {
  return drizzleSql`${focusSessions.metadata} || ${JSON.stringify(patch)}::jsonb`;
}

/** The connect-and-answer intents (`provide-connect.ts`). */
export const PROVIDE_CONNECT_META_KEY = "provideConnect";

/** The vault reads a provide answer granted for this session (`provide-secret-grant.ts`). */
export const PROVIDE_GRANTS_META_KEY = "provideGrants";

/**
 * Which vault grant answered each secret slot, by slot label
 * (`provide-secret-grant.ts`): `{ grantId, secretId, agentUserId, uses }`.
 * Server-owned: a forged one would point the card's use line and its Take
 * back at another grant.
 */
export const PROVIDE_SECRET_SLOT_GRANTS_META_KEY = "provideSecretGrantBySlot";

/** The dev-loop gates' approval receipt (`dev-approval.ts` executor). */
export const DEV_LOOP_METADATA_KEY = "devLoop";

/**
 * A playbook run's turn ledger (`services/runs/run-turn-end.ts`): how each IS
 * turn ended, and the automatic-continuation count. Server-owned: an agent that
 * could reset the count could make a run continue itself forever.
 */
export const RUN_TURNS_META_KEY = "runTurns";

/**
 * The run an agent started directly, HELD until the person accepts the draft
 * (`run-playbook.ts` `startHeldRun`, B6 founder default 2026-10-21): what to
 * dispatch then. Server-owned: an agent that could write it could change what
 * the person's acceptance runs.
 */
export const HELD_RUN_META_KEY = "heldRun";
/**
 * Where the subject stood when the run left it there: at the start, past its
 * first stage, or at a step a person's answer no longer covered
 * (`keepHeldMove`). A sentence the next kickoff renders.
 */
export const START_STANDING_META_KEY = "startStanding";

/**
 * The object conversation a session was started from, which is not its room
 * (`session-room.ts`). Server-owned: it decides which turns find the session.
 */
export const ORIGIN_CHANNEL_META_KEY = "originChannelId";

/**
 * When the owner's message last woke the session's agent (`session-answer.ts`
 * `takeMessageWakeWindow`): `{ at }`. Server-owned: a forged future date would
 * keep the agent from ever being woken by a message.
 */
export const MESSAGE_WAKE_META_KEY = "messageWake";

/**
 * The wakes a resumed hold gave the session's holder in the current window
 * (`wake-session-holder.ts`): `{ since, count }`. Server-owned: a forged
 * count would mute the holder, a forged window would lift the cap.
 */
export const HOLDER_WAKE_META_KEY = "holderWake";

/**
 * The answers the slot's agent already has (`session-wake-waits.ts`
 * `recordAnswerReached`): `{ [slot name]: answeredAt }`. Server-owned: a
 * forged one would keep a blocked run from being woken on the answer.
 */
export const ANSWER_REACHED_META_KEY = "answerReached";

/**
 * The `focus_sessions.metadata` keys ONLY the server writes, because the
 * server decides on them: an intent that answers an ask by itself, the reads
 * revoked at close, the propose-only governance of a playbook run, the client
 * a session is bound to, the automation chain the depth floor reads, and the
 * run manifest (`run`: the sources a rerun replays, the rerun lineage, the
 * cancel record — written by `recordSessionRunManifest` and the cancel door
 * only), and the triage receipt (`triage`: the person's accept or discard of
 * an agent's draft, written by `triage.ts` only — a forged `acceptedAt` would
 * read as accepted, so the held run could never start). And a gate's own
 * record: `devLoop`, the dev-approval executor's receipt (who approved the
 * plan / the deploy, when, under which proposal — a forged one reads exactly
 * like a real approval), and `checkGate`, a check gate's HOLD
 * (`stage-gate.ts`, cleared only by `resumeCheckGateIfMet` — clearing it
 * un-holds the gate). And the provenance stamps, written only by the door that
 * did the thing: `triage` (also `acceptedBy`), `conversion` (the session →
 * object receipt), `recalled` (what the recall door posted) and the agent that
 * started it (`SESSION_STARTED_BY_AGENT_KEY` — a forged one hides handed work
 * from that agent's `handedToYou`, or shows it its own), and the rung that
 * placed it in its space (`SESSION_WORKSPACE_PLACEMENT_KEY` — a forged one
 * would widen an app grant's reach over the session), and when each agent
 * was put on the roster (`SESSION_HANDED_AT_KEY`, `markHandedAtSql` only — a
 * forged time fakes a hand-back to the worker or hides a session nobody runs
 * from the person), and the role each was handed in (`SESSION_HANDED_ROLE_KEY`,
 * written with its hand time only — a forged one dresses the worker in a role
 * nobody gave it). A client or
 * agent metadata write never carries them
 * ({@link withoutServerOwnedSessionMetadata}).
 */
export const SERVER_OWNED_SESSION_METADATA_KEYS = [
  PROVIDE_CONNECT_META_KEY,
  PROVIDE_GRANTS_META_KEY,
  PROVIDE_SECRET_SLOT_GRANTS_META_KEY,
  "governance",
  "clientKey",
  // A standing session no sweep ends (`standing-sessions.ts`): a forged one
  // would exempt any session from the reaper.
  "standing",
  "automationChainContext",
  RUN_TURNS_META_KEY,
  HELD_RUN_META_KEY,
  START_STANDING_META_KEY,
  ORIGIN_CHANNEL_META_KEY,
  MESSAGE_WAKE_META_KEY,
  HOLDER_WAKE_META_KEY,
  ANSWER_REACHED_META_KEY,
  "run",
  DEV_LOOP_METADATA_KEY,
  CHECK_GATE_METADATA_KEY,
  // A forged one would take a check off the agent's close.
  HELD_GRADE_METADATA_KEY,
  "triage",
  "conversion",
  "recalled",
  SESSION_STARTED_BY_AGENT_KEY,
  SESSION_HANDED_AT_KEY,
  SESSION_HANDED_ROLE_KEY,
  SESSION_WORKSPACE_PLACEMENT_KEY,
] as const;

/** A client/agent metadata bag with every server-owned key dropped. Pure. */
export function withoutServerOwnedSessionMetadata(
  metadata: Record<string, unknown>
): Record<string, unknown> {
  const out = { ...metadata };
  for (const key of SERVER_OWNED_SESSION_METADATA_KEYS) delete out[key];
  return out;
}
