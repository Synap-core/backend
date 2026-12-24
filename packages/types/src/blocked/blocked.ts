/**
 * THE BLOCKED FACT — every refusal that stops a session, as one typed thing:
 * what happened, why, the fix, and who can lift it (decision ff90e1a7). The
 * needs-you card, the session page and the board read this, never a chat line.
 *
 * A held cannot-run reason's door and words come from `CANNOT_RUN_REASONS`; a
 * transient one is never a block.
 *
 * Pure; its only runtime import is the dependency-free cannot-run leaf.
 */

import type { NeedsYouDoor } from "../needs-you/action.js";
import {
  cannotRunDoor,
  resolveCannotRunLine,
  type CannotRunCode,
  type CannotRunDoor,
} from "../vocabulary/cannot-run-words.js";

export const BLOCKED_WHATS = [
  "run_refused",
  "access_refused",
  "ai_unavailable",
  "never_started",
  "protocol_not_taken",
] as const;

export type BlockedWhat = (typeof BLOCKED_WHATS)[number];

export const BLOCK_LIFTERS = [
  "person",
  "pod_admin",
  "payer",
  "operator",
] as const;

export type BlockLifter = (typeof BLOCK_LIFTERS)[number];

/** How a block stopped holding. */
export const BLOCK_LIFT_CAUSES = [
  "door_used",
  "run_started",
  "run_done",
  "handed_elsewhere",
  "session_ended",
  "cleared_by_fact",
] as const;

export type BlockLiftCause = (typeof BLOCK_LIFT_CAUSES)[number];

export interface SessionBlock {
  what: BlockedWhat;
  /** A code of the cannot-run vocabulary, else words already written. */
  why: { code: CannotRunCode } | { reason: string };
  /** The one thing that lifts it; null when there is no door to open. */
  /** `ref` = what the door opens when the session is not it (a request's id, `credits`). */
  fix: { door: NeedsYouDoor; label: string; ref?: string } | null;
  liftedBy: BlockLifter;
}

type Locale = "en" | "fr";

/** For each cannot-run door: who opens it, and what its button says. */
const DOOR_FIXES: Record<
  CannotRunDoor,
  { liftedBy: BlockLifter; en: string; fr: string }
> = {
  "pod-admin:settings/review#github-push": {
    liftedBy: "pod_admin",
    en: "Open the setting",
    fr: "Ouvrir le réglage",
  },
  "pod-admin:code-host/connect": {
    liftedBy: "person",
    en: "Connect your code host",
    fr: "Connecter votre hébergeur de code",
  },
  "pod-admin:settings/control-plane": {
    liftedBy: "pod_admin",
    en: "Open the setting",
    fr: "Ouvrir le réglage",
  },
  "pod-admin:settings/updates": {
    liftedBy: "pod_admin",
    en: "Update the pod",
    fr: "Mettre le pod à jour",
  },
  "cp:mint-enabled": {
    liftedBy: "operator",
    en: "Open the setting",
    fr: "Ouvrir le réglage",
  },
  "session:hand-off": {
    liftedBy: "person",
    en: "Hand to another agent",
    fr: "Confier à un autre agent",
  },
};

/**
 * The block a cannot-run code makes; null for a transient code (no block).
 * `what` is the caller's: the same code can end a run (`run_refused`) or
 * refuse an access (`access_refused`); only a worker's protocol refusal is
 * always `protocol_not_taken`.
 */
export function blockOfCannotRun(
  code: CannotRunCode,
  what: BlockedWhat,
  locale: Locale = "en"
): SessionBlock | null {
  const door = cannotRunDoor(code);
  if (!door) return null;
  const fix = DOOR_FIXES[door];
  return {
    what: code === "WORKER_PROTOCOL_NOT_TAKEN" ? "protocol_not_taken" : what,
    why: { code },
    fix: { door, label: fix[locale] },
    liftedBy: fix.liftedBy,
  };
}

/** The fix of a session no run can take: hand it to another agent. */
export function handOffFix(locale: Locale = "en") {
  const door = "session:hand-off" as const;
  return { door, label: DOOR_FIXES[door][locale] };
}

/** The plain-words line of a block. */
export function blockLine(block: SessionBlock, locale: Locale): string {
  return "code" in block.why
    ? resolveCannotRunLine({ code: block.why.code, locale })
    : block.why.reason;
}
