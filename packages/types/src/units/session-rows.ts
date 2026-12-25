/**
 * A session's declared outputs and criteria, read as the rows every surface
 * draws: the session page and a pending session update drawn on the session
 * (`sessionLayer`, `@synap-core/types/proposals/readings`) read them through
 * these two readers, never a second parser. Pure.
 *
 * Moved from pod admin (`app/_lib/object/session-status.ts`) on 4 Dec 2026
 * (wave 7 slice 6a), so the session layer could move with them.
 */

import {
  isDeliverableDelivered,
  type DeliverableFacts,
} from "./deliverable.js";
import { heldGradeKeys, readHeldGrade } from "../focus-sessions/held-grade.js";
import { deriveSlotKeys } from "./outcome.js";

/**
 * Where a deliverable lives: its declared `ref` (`OutputRef` in
 * `@synap/playbooks`: ONE union, two arms): a page outside the pod (a pull
 * request, a deploy) or an object in it.
 */
export type DeliverableDoor = { url: string } | { kind: string; id: string };

export interface DeliverableRow {
  key: string;
  label: string;
  done: boolean;
  /** Its `ref`, a door; null when it declares none. */
  door: DeliverableDoor | null;
}

function deliverableDoor(ref: unknown): DeliverableDoor | null {
  if (!ref || typeof ref !== "object") return null;
  const r = ref as { url?: unknown; kind?: unknown; id?: unknown };
  if (typeof r.url === "string" && r.url.trim()) return { url: r.url.trim() };
  if (typeof r.kind === "string" && r.kind && typeof r.id === "string" && r.id)
    return { kind: r.kind, id: r.id };
  return null;
}

/**
 * The session's declared deliverables (`expectedOutputs`, a JSONB list whose
 * SSOT is `ExpectedOutput` in `@synap/playbooks`). `done` is THE delivered
 * rule (`isDeliverableDelivered`): the pod's own stamp (`status: "done"`), or a
 * confirm / choose the person answered whose decision the pod filed. An
 * agent's `claimedDone` is NOT delivery. `key` is THE slot key
 * (`deriveSlotKeys`: the stored one, else the one the pod would stamp), so a
 * lane's `forOutput` and a criterion's `outputKey` find their row by it.
 */
export function deliverableRows(raw: unknown): DeliverableRow[] {
  if (!Array.isArray(raw)) return [];
  const keys = deriveSlotKeys(raw);
  const rows: DeliverableRow[] = [];
  raw.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const o = item as DeliverableFacts & {
      key?: unknown;
      label?: unknown;
      ref?: unknown;
    };
    if (typeof o.label !== "string" || !o.label.trim()) return;
    rows.push({
      key: keys[i] ?? `${i}`,
      label: o.label.trim(),
      done: isDeliverableDelivered(o),
      door: deliverableDoor(o.ref),
    });
  });
  return rows;
}

export type CriterionVerdict = "pass" | "fail" | "unmeasured" | null;

export interface CriterionRow {
  key: string;
  statement: string;
  /** The CURRENT verdict (the pod picks it: a person's wins); null = not checked yet. */
  verdict: CriterionVerdict;
  required: boolean;
  /** Its AI judge could not run (`readHeldGrade`): never read as "not checked". */
  held?: "ai" | "no_service" | "no_other_judge" | "stopped";
}

/** Criteria + the current evaluation per criterion → one row each. */
export function criterionRows(
  criteria: ReadonlyArray<{
    key: string;
    statement: string;
    required?: boolean;
    check?: { kind?: string } | null;
  }>,
  evaluations: ReadonlyArray<{
    criterionKey: string;
    verdict: "pass" | "fail" | "unmeasured";
  }>,
  /** The session's metadata: which checks wait for the AI. */
  metadata?: unknown
): CriterionRow[] {
  const waits = readHeldGrade(metadata);
  const waiting = heldGradeKeys(metadata, criteria);
  const byKey = new Map(evaluations.map((e) => [e.criterionKey, e.verdict]));
  return criteria.map((c) => ({
    key: c.key,
    statement: c.statement,
    verdict: byKey.get(c.key) ?? null,
    required: c.required !== false,
    ...(waits && waiting.has(c.key) && !byKey.has(c.key)
      ? {
          held: waits.noOtherJudge
            ? ("no_other_judge" as const)
            : waits.stopped
              ? ("stopped" as const)
              : waits.noService
                ? ("no_service" as const)
                : ("ai" as const),
        }
      : {}),
  }));
}
