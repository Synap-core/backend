/**
 * work.open_without_wait — open things that should have a Wait and have none
 * (reconciler slice 1).
 *
 * Measures: the pending proposals whose kind is declared `waits: true` in
 *   `WAIT_COVERAGE` (`@synap-core/types/waits`) that have no WAITING Wait on
 *   them. Today only proposals are read; the other kinds join as their slice
 *   lands. Kinds declared `waits: false` are never counted.
 * Population: the whole pod. Window: now. Cadence: daily.
 * Marks: neutral (a measure to drive down, not yet a fault).
 * A failed read throws: "none" and "could not tell" are different facts.
 */

import {
  db,
  proposals,
  waits,
  and,
  eq,
  inArray,
  drizzleSql,
  not,
  personalRequestReadableWhere,
  personalRequestSql,
} from "@synap/database";
import { podAdminRolesOf } from "../../../../utils/workspace-role.js";
import { GATE_PROPOSAL_TYPES } from "@synap-core/types/proposals/fate";
import { WAIT_COVERAGE, type OpenThingKind } from "@synap-core/types/waits";
import {
  capabilityRunVerbId,
  classifyProposal,
} from "../../../proposals/proposal-class.js";
import type {
  MetricContext,
  MetricDefinition,
  MetricSampleRef,
  MetricValue,
} from "../types.js";

const SAMPLE_MAX = 10;

export interface OpenProposal {
  id: string;
  proposalType: string;
  targetType: string;
  data: unknown;
}

/** PURE: the open-thing kind of a proposal. */
export function openThingKindOfProposal(p: OpenProposal): OpenThingKind {
  if ((GATE_PROPOSAL_TYPES as readonly string[]).includes(p.proposalType))
    return "proposal.gate";
  return `proposal.${classifyProposal(
    p.proposalType,
    p.targetType,
    capabilityRunVerbId(p.data)
  )}` as OpenThingKind;
}

/** PURE: the reading from the open proposals and the ids a Wait covers. */
export function shapeOpenWithoutWait(input: {
  open: readonly OpenProposal[];
  covered: ReadonlySet<string>;
}): MetricValue {
  const expected = input.open.filter(
    (p) => WAIT_COVERAGE[openThingKindOfProposal(p)].waits
  );
  const bare = expected.filter((p) => !input.covered.has(p.id));
  const breakdown: Record<string, number> = {};
  for (const p of bare) {
    const k = openThingKindOfProposal(p);
    breakdown[k] = (breakdown[k] ?? 0) + 1;
  }
  const sample: MetricSampleRef[] = bare.slice(0, SAMPLE_MAX).map((p) => ({
    kind: "proposal",
    id: p.id,
    label: `A pending ${p.proposalType} request`,
    note: "open with no Wait",
  }));
  return {
    value: bare.length,
    breakdown,
    ...(sample.length > 0 ? { sample } : {}),
    mark: "neutral",
    reason:
      expected.length === 0
        ? "No open request is of a kind that gets a Wait."
        : `${bare.length} of ${expected.length} open requests that should have a Wait have none.`,
  };
}

export async function readOpenWithoutWait(
  _ctx: MetricContext
): Promise<MetricValue> {
  // Pod admins read this: a personal request is its person's alone, so it is
  // counted only on a pod whose one admin is that person.
  const admins = [...(await podAdminRolesOf()).keys()];
  const open = await db
    .select({
      id: proposals.id,
      proposalType: proposals.proposalType,
      targetType: proposals.targetType,
      // Only the key the class reads.
      data: drizzleSql<unknown>`jsonb_build_object('verbId', ${proposals.data} -> 'verbId')`,
    })
    .from(proposals)
    .where(
      and(
        eq(proposals.status, "pending"),
        admins.length === 1
          ? personalRequestReadableWhere(admins[0]!)
          : not(personalRequestSql())
      )
    );
  const ids = open.map((p) => p.id);
  const rows = ids.length
    ? await db
        .select({ subjectId: waits.subjectId })
        .from(waits)
        .where(
          and(
            eq(waits.subjectType, "proposal"),
            eq(waits.state, "waiting"),
            inArray(waits.subjectId, ids)
          )
        )
    : [];
  return shapeOpenWithoutWait({
    open,
    covered: new Set(rows.map((r) => r.subjectId)),
  });
}

export const openWithoutWaitMetric: MetricDefinition = {
  key: "work.open_without_wait",
  section: "work",
  label: "Open things with no Wait",
  unit: "count",
  cadence: "daily",
  windowDays: 0,
  subject: "proposal",
  read: readOpenWithoutWait,
};
