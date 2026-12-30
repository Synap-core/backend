/**
 * What ONE confirm says before an "Approve all" runs (Review's page, one of
 * its jobs, a session's changes, a review set), as pure functions so the
 * counts are a test. It reads the SAME plan the press sends (`sweepPlan`), so
 * the words and the run cannot disagree: what you say yes to by kind, what
 * cannot be undone by name, and everything in scope that stays, each with
 * its own true reason (founder, 30 Dec 2026, decision 46d7b423).
 */

import type { PresenceSensitivityChoice } from "@synap-core/types/presence";
import { proposalSubjectKind } from "@synap-core/types/proposals/readings";
import { DEV_DEPLOY_APPROVAL_TYPE } from "@synap-core/types/proposals/dev-deploy";
import { ambientCatalogLocale, type Locale } from "@synap-core/types/i18n";
import {
  nounInSentence,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import {
  isRemoval,
  requestReading,
  sweepMarkOf,
  sweepPlan,
  type SweepHold,
  type SweepPlan,
  type SweepRow,
} from "./proposed-sweep";
import { objectViewsT } from "./copy";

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
export interface ChangeCount {
  /** `<act>:<kind>`; every release is one kind of change. */
  key: string;
  act: RequestAct;
  /** The kind token its noun is resolved from (`note`, `document`). */
  kind: string;
  n: number;
}

export function changeKeyOf(row: SweepRow): Omit<ChangeCount, "n"> {
  const act = requestActOf(row);
  const kind =
    act === "release"
      ? "release"
      : proposalSubjectKind(row, row.request?.data ?? row.data) || "proposal";
  return { key: `${act}:${kind}`, act, kind };
}

/** The changes of a set of requests, by act and kind, most of them first. */
export function changeCounts(rows: readonly SweepRow[]): ChangeCount[] {
  const by = new Map<string, ChangeCount>();
  for (const row of rows) {
    const k = changeKeyOf(row);
    const seen = by.get(k.key);
    if (seen) seen.n += 1;
    else by.set(k.key, { ...k, n: 1 });
  }
  return [...by.values()].sort((a, b) => b.n - a.n);
}

/** "14 new notes", "5 documents to change", "3 releases". */
export function changeWords(
  c: Pick<ChangeCount, "act" | "kind" | "n">,
  t: ReturnType<typeof objectViewsT>,
  locale: Locale
): string {
  if (c.act === "release") return t("sweep.act.release", { n: c.n });
  const noun = nounInSentence(
    c.n === 1
      ? resolveObjectNoun(c.kind, locale)
      : resolveObjectNounPlural(c.kind, locale)
  );
  return t(`sweep.act.${c.act}`, { n: c.n, noun });
}

/**
 * What approving ALL of these requests does, in one sentence with no full
 * stop, in the app's language: THE one place a page asks for it, so its words
 * can change in one place (the shared reader, `changeSentence` of
 * `@synap-core/types/proposals`, takes these same rows). Here it says kinds
 * and counts: "14 new notes and 1 task to remove". Read off what a request
 * would write, never off the asking agent's own summary of it.
 */
export function whatChanges(rows: readonly SweepRow[]): string {
  const t = objectViewsT();
  const words = changeCounts(rows).map((c) =>
    changeWords(c, t, ambientCatalogLocale())
  );
  const last = words.pop();
  if (last === undefined) return "";
  return words.length === 0
    ? last
    : t("sweep.list.and", { first: words.join(", "), last });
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
  /** The same, by act and kind, most of them first. */
  changes: ChangeCount[];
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
    changes: changeCounts(plan.sweep),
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
