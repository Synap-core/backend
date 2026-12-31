/**
 * WAIT COVERAGE (reconciler slice 1): for every kind of open thing, does it
 * get a Wait, and why not. A kind that is not declared here fails the
 * tripwire (`coverage.tripwire.test.ts`), so a new proposal class or
 * transition subject cannot be added without answering.
 *
 * `waits: true` carries the rollout `mode` (off | shadow | on); `waits: false`
 * carries the reason the thing never ages on a condition. A proposal's own
 * kind is its class (`proposal-class.ts`), with the awaited gate split out.
 */
import type { TransitionSubjectType } from "../lifecycle/index.js";

export const OPEN_THING_KINDS = [
  "proposal.ephemeral",
  "proposal.curatorial",
  "proposal.objectWork",
  "proposal.governance",
  "proposal.access",
  "proposal.gate",
  "task",
  "goal",
  "focus_session",
  "playbook_run",
  "slot",
  "link",
] as const;
export type OpenThingKind = (typeof OPEN_THING_KINDS)[number];

export type WaitCoverage =
  | { waits: true; mode: "off" | "shadow" | "on" }
  | { waits: false; reason: string };

export const WAIT_COVERAGE: Record<OpenThingKind, WaitCoverage> = {
  "proposal.ephemeral": { waits: true, mode: "off" },
  "proposal.objectWork": { waits: true, mode: "shadow" },
  "proposal.curatorial": {
    waits: false,
    reason: "A merge (are these the same record) is unhurried and never ages.",
  },
  "proposal.governance": {
    waits: false,
    reason: "A change to a rule is a decision for a person and never ages.",
  },
  "proposal.access": {
    waits: false,
    reason:
      "An access request never silently expires (app and agent asks keep their own 7-day lapse).",
  },
  "proposal.gate": {
    waits: false,
    reason: "A stage, plan or deploy gate is answered by a person.",
  },
  task: {
    waits: false,
    reason: "A task has no real condition yet; it gets a Wait when it has one.",
  },
  goal: {
    waits: false,
    reason: "A goal has no real condition yet; it gets a Wait when it has one.",
  },
  focus_session: { waits: true, mode: "off" },
  playbook_run: { waits: true, mode: "off" },
  slot: { waits: true, mode: "off" },
  link: { waits: true, mode: "off" },
};

/** The `origin` of every Wait the reconciler makes (`moot:` proposals, stale sessions). */
export const RECONCILER_WAIT_ORIGIN = "reconciler";

/** The `origin` of the Wait on an event's end, while a session is bound to it. */
export const EVENT_END_WAIT_ORIGIN = "event_end";

/** The `origin` of the Wait on a record's declared date (`record_date`). */
export const DATE_REACHED_WAIT_ORIGIN = "date_reached";

/** The `origin` of the Wait before a person is asked about an unverified fact. */
export const UNVERIFIED_FACT_WAIT_ORIGIN = "unverified_fact";

/**
 * The rollout mode of an open-thing kind: `off` for one declared without a
 * Wait. `coverage` is a seam for tests; production reads {@link WAIT_COVERAGE}.
 */
export function waitCoverageMode(
  kind: OpenThingKind,
  coverage: Readonly<Record<OpenThingKind, WaitCoverage>> = WAIT_COVERAGE
): "off" | "shadow" | "on" {
  const c = coverage[kind];
  return c.waits ? c.mode : "off";
}

/** The open-thing kinds each transition subject type is covered by. */
export const OPEN_THINGS_OF_SUBJECT: Record<
  TransitionSubjectType,
  readonly OpenThingKind[]
> = {
  entity: ["task"],
  track: ["goal"],
  focus_session: ["focus_session"],
  playbook_run: ["playbook_run"],
  slot: ["slot"],
  link: ["link"],
  proposal: [
    "proposal.ephemeral",
    "proposal.curatorial",
    "proposal.objectWork",
    "proposal.governance",
    "proposal.access",
    "proposal.gate",
  ],
};

/**
 * PURE: what is not declared. `proposalClasses` are the proposal classes
 * (`PROPOSAL_CLASSES`), `subjectTypes` the transition subject types; each
 * must map to at least one declared kind. Empty = complete.
 */
export function undeclaredOpenThings(input: {
  proposalClasses: readonly string[];
  subjectTypes: readonly string[];
  coverage?: Readonly<Record<string, WaitCoverage | undefined>>;
  subjectKinds?: Readonly<Record<string, readonly string[] | undefined>>;
}): string[] {
  const coverage: Readonly<Record<string, WaitCoverage | undefined>> =
    input.coverage ?? WAIT_COVERAGE;
  const subjectKinds: Readonly<Record<string, readonly string[] | undefined>> =
    input.subjectKinds ?? OPEN_THINGS_OF_SUBJECT;
  const out: string[] = [];
  for (const c of input.proposalClasses) {
    if (!coverage[`proposal.${c}`]) out.push(`proposal.${c}`);
  }
  for (const s of input.subjectTypes) {
    const kinds = subjectKinds[s];
    if (!kinds || kinds.length === 0) out.push(`subject:${s}`);
    else for (const k of kinds) if (!coverage[k]) out.push(k);
  }
  return out;
}
