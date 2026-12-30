/**
 * What ONE confirm says before an "Approve all" runs (Review's page, one of
 * its jobs, a session's changes, a review set), as pure functions so the
 * counts are a test. It reads the SAME plan the press sends (`sweepPlan`), so
 * the words and the run cannot disagree: what you say yes to by kind, what
 * cannot be undone by name, and everything in scope that stays, each with
 * its own true reason (founder, 30 Dec 2026, decision 46d7b423).
 */

import type { PresenceSensitivityChoice } from "@synap-core/types/presence";
import {
  changeSentence,
  proposalSubjectKind,
} from "@synap-core/types/proposals/readings";
import { DEV_DEPLOY_APPROVAL_TYPE } from "@synap-core/types/proposals/dev-deploy";
import {
  isRemoval,
  requestReading,
  sweepMarkOf,
  sweepPlan,
  type SweepHold,
  type SweepPlan,
  type SweepRow,
} from "./proposed-sweep";

/** What approving a request does to the thing it is about. */
export type RequestAct = "create" | "change" | "remove" | "release";

const CREATE_VERBS: ReadonlySet<string> = new Set([
  "create",
  "add",
  "propose",
  "graph",
]);

export function requestActOf(
  row: Pick<SweepRow, "proposalType" | "data">
): RequestAct {
  if (row.proposalType === DEV_DEPLOY_APPROVAL_TYPE) return "release";
  if (isRemoval(row)) return "remove";
  const verb = row.proposalType.slice(row.proposalType.lastIndexOf(".") + 1);
  return CREATE_VERBS.has(verb) ? "create" : "change";
}

/** Requests that do the same thing to the same kind of thing. */
export interface ChangeGroup {
  /** `<act>:<kind>`; every release is one kind of change. */
  key: string;
  act: RequestAct;
  /** The kind token its noun and its icon are resolved from. */
  kind: string;
  rows: SweepRow[];
}

export function changeKeyOf(row: SweepRow): Omit<ChangeGroup, "rows"> {
  const act = requestActOf(row);
  const kind =
    act === "release"
      ? "release"
      : proposalSubjectKind(row, row.request?.data ?? row.data) || "proposal";
  return { key: `${act}:${kind}`, act, kind };
}

/** A set of requests by act and kind, the largest first. */
export function changeGroups(rows: readonly SweepRow[]): ChangeGroup[] {
  const by = new Map<string, ChangeGroup>();
  for (const row of rows) {
    const k = changeKeyOf(row);
    const seen = by.get(k.key);
    if (seen) seen.rows.push(row);
    else by.set(k.key, { ...k, rows: [row] });
  }
  return [...by.values()].sort((a, b) => b.rows.length - a.rows.length);
}

/**
 * What approving ALL of these requests does, in one sentence with no full
 * stop: the shared reading every page says it with (`changeSentence`), never
 * the asking agent's own summary. THE one place these pages ask for it.
 */
export function whatChanges(rows: readonly SweepRow[]): string {
  return rows.length === 0 ? "" : changeSentence(rows);
}

/**
 * One request in a list of its job: what it changes, when that says more than
 * its title ("Changes the phone of the supplier “Acme”" over "Update “Acme”"),
 * else the title. In place of it, never beside it: the name is said once. A
 * request the list cut keeps its title: its own mark says to open it.
 */
export function requestLine(row: SweepRow, title: string): string {
  if (row.listOmitted !== undefined || requestActOf(row) !== "change")
    return title;
  const name = row.targetName?.trim();
  const said = whatChanges([row]);
  return name && said.includes(name) ? said : title;
}

/** Its sentence already says it can't be undone (the pod measured it). */
export function sentenceSaysFinal(row: SweepRow): boolean {
  const removal = (
    row.review as { removal?: { recoverable?: unknown } } | null | undefined
  )?.removal;
  return isRemoval(row) && removal?.recoverable === false;
}

export interface SweepStay {
  id: string;
  title: string;
  reason: SweepHold;
  /** The request itself: what "you can't decide this" reads who can from. */
  row: SweepRow | null;
}

/** `R`: the caller's own row, kept whole through the plan. */
export interface SweepConfirm<R extends SweepRow = SweepRow> {
  /** What the press approves: the requests the plan sends. */
  total: number;
  /** The same but the long ones (`long`), by act and kind, largest first. */
  changes: ChangeGroup[];
  /** Taken, and cannot be undone once approved: each by its title. */
  irreversible: string[];
  /**
   * Taken, and longer than the list carries (`listOmitted`): each named with
   * a door, since what the page shows of it is not all of it.
   */
  long: Array<{ id: string; title: string }>;
  /** Taken, and removes something or changes a rule. */
  highRisk: number;
  /** Taken, and a release: only the yes is recorded. */
  releases: number;
  /** In scope and not taken, each with why. */
  stays: SweepStay[];
  /** In scope and never approvable: questions the person answers. */
  questions: number;
  /** In scope, neither a request nor a question (a notice, a review). */
  others: number;
  /** In scope and not taken: the page could not read them. */
  unread: number;
  /**
   * The plan the counts were read from, sent as is: a request edited while
   * the confirm is open goes out with the revision the person was told about,
   * so the pod refuses it instead of approving a version nobody saw.
   */
  plan: SweepPlan<R>;
}

/** What an "Approve all" is pressed over. */
export interface SweepScopeInput<R extends SweepRow = SweepRow> {
  requests: readonly R[];
  /** Access asked outside a request (an app, an issuer, a key): decided alone. */
  access?: ReadonlyArray<{ id: string; title: string }>;
  questions?: number;
  others?: number;
  unread?: number;
}

export function sweepConfirmOf<R extends SweepRow>(
  scope: SweepScopeInput<R>,
  sensitivity: PresenceSensitivityChoice | null
): SweepConfirm<R> {
  const plan = sweepPlan(scope.requests, sensitivity);
  const irreversible: string[] = [];
  let highRisk = 0;
  for (const row of plan.sweep) {
    const mark = sweepMarkOf(row);
    if (mark === "irreversible") irreversible.push(requestReading(row).heading);
    else if (mark === "high_risk") highRisk += 1;
  }
  return {
    total: plan.sweep.length,
    changes: changeGroups(
      plan.sweep.filter((r) => r.listOmitted === undefined)
    ),
    irreversible,
    long: plan.sweep
      .filter((r) => r.listOmitted !== undefined)
      .map((r) => ({ id: r.id, title: requestReading(r).heading })),
    highRisk,
    releases: plan.sweep.filter((r) => requestActOf(r) === "release").length,
    stays: [
      ...plan.apart.map(({ row, reason }) => ({
        id: row.id,
        title: requestReading(row).heading,
        reason,
        row,
      })),
      ...(scope.access ?? []).map((a) => ({
        ...a,
        reason: "access" as const,
        row: null,
      })),
    ],
    questions: scope.questions ?? 0,
    others: scope.others ?? 0,
    unread: scope.unread ?? 0,
    plan,
  };
}

/** How many things a press leaves for the person, whatever the reason. */
export function staysCount(c: SweepConfirm): number {
  return c.stays.length + c.questions + c.others + c.unread;
}
