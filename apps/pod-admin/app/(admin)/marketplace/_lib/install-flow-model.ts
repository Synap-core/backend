/**
 * The guided install (design b6e873ea, founder-validated 10 Dec 2026, slice
 * S1): which steps a package's page draws, what each folded step answers, and
 * the ONE review list. Pure, so every sentence and every step is tested.
 *
 * The steps are derived from the package, never a fixed strip:
 *   - "Where it applies" folds to its answer when the package declares one
 *     (`preflight.workspace`: `creates` builds its own space, `optional` is
 *     the whole pod unless a space is picked); only `required` asks.
 *   - "One thing to set up first" exists only when the pod refused the
 *     install for a setup need (a missing field or account), never before.
 *   - S1 draws no Connect step before the install: the preview carries no
 *     structured "needs an account" yet (S2's `preflight.connect`), and a tool
 *     with ways to connect installs first and connects from its page. Ready
 *     leads with "Connect <service>" when the installed tool still needs it.
 *
 * Every count is said with the vocabulary's own nouns (`countNoun`): a
 * capability is the "tool" a person adds, its verbs are its "actions". The
 * preview names them (backend#1816); this page never re-derives them.
 */

import type { Locale, TFunction } from "@synap-core/types/i18n";
import {
  resolveObjectNoun,
  resolveToolLabel,
} from "@synap-core/types/vocabulary";
import { countNoun } from "./catalog-model";
import { riskLines } from "./sources-model";
import type { en } from "./install-copy";
import type { MarketPreflight, PreflightReport } from "./types";

export type InstallT = TFunction<typeof en>;

export type StepKey = "what" | "where" | "setup" | "review" | "ready";
export type StepState = "done" | "current" | "upcoming" | "attention";
export type WorkspaceNeed = MarketPreflight["workspace"];

export interface FlowStep {
  key: StepKey;
  state: StepState;
  /** What a done step folded into; null for a step not done. */
  answer: string | null;
  /** A done step whose answer is a choice the person may reopen. */
  canChange: boolean;
}

export interface FlowFacts {
  /** The step the person is on. */
  at: StepKey;
  /** Where the package lands, once the pod has checked it; null before. */
  need: WorkspaceNeed | null;
  /** The name of the space picked, if any. */
  spaceName: string | null;
  /** The pod refused the install for something only a person can set up. */
  setup: boolean;
  /** What "What you get" folds into: the review's headline. */
  headline: string | null;
}

/** The step after `at`, as the package's declarations decide. */
export function nextStep(at: StepKey, need: WorkspaceNeed | null): StepKey {
  switch (at) {
    case "what":
      return need === "required" ? "where" : "review";
    case "where":
    case "setup":
      return "review";
    case "review":
    case "ready":
      return "ready";
  }
}

/** The rail: every step this package needs, in order, each in its state. */
export function installSteps(t: InstallT, facts: FlowFacts): FlowStep[] {
  const keys: StepKey[] = [
    "what",
    "where",
    ...(facts.setup ? (["setup"] as const) : []),
    "review",
    "ready",
  ];
  const at = Math.max(0, keys.indexOf(facts.at));
  return keys.map((key, i) => {
    const state: StepState =
      i < at
        ? "done"
        : i > at
          ? "upcoming"
          : key === "setup"
            ? "attention"
            : "current";
    const done = state === "done";
    return {
      key,
      state,
      answer: done ? answerOf(t, key, facts) : null,
      canChange:
        done &&
        key === "where" &&
        facts.need !== "creates" &&
        facts.need !== null &&
        facts.at !== "ready",
    };
  });
}

function answerOf(t: InstallT, key: StepKey, facts: FlowFacts): string | null {
  switch (key) {
    case "what":
      return facts.headline;
    case "where":
      if (facts.need === "creates") return t("where.creates");
      return (
        facts.spaceName ??
        (facts.need === "optional" ? t("where.podWide") : null)
      );
    case "review":
      return t("rail.done");
    default:
      return null;
  }
}

/**
 * The update variant in the same frame (design b6e873ea §6, on today's update
 * data): What's new → Review the update → Updated. What's new folds into the
 * versions it moves between; there is no choice to reopen in it (the keep /
 * replace choices are made in Review).
 */
export type UpdateStepKey = "news" | "reviewUpdate" | "updated";

export interface UpdateStep {
  key: UpdateStepKey;
  state: StepState;
  answer: string | null;
}

export function updateSteps(
  t: InstallT,
  facts: { at: UpdateStepKey; from: string | null; to: string | null }
): UpdateStep[] {
  const keys: UpdateStepKey[] = ["news", "reviewUpdate", "updated"];
  const at = keys.indexOf(facts.at);
  return keys.map((key, i) => {
    const state: StepState = i < at ? "done" : i > at ? "upcoming" : "current";
    let answer: string | null = null;
    if (state === "done") {
      answer =
        key === "news"
          ? facts.from && facts.to
            ? t("update.version", { from: facts.from, to: facts.to })
            : null
          : t("rail.done");
    }
    return { key, state, answer };
  });
}

/** One line of the review list, with what it names behind "See them". */
export interface ReviewLine {
  key: string;
  tone: "neutral" | "stale" | "down";
  text: string;
  /** The names behind the line; drawn open when the line blocks. */
  items: string[];
}

/** The words a review line is said in: the catalog and the nouns' language. */
interface Words {
  t: InstallT;
  locale?: Locale;
}

/** A part's names in a person's words: an action by its label, not its id. */
function partNames(kind: string, names: string[]): string[] {
  return kind === "verb"
    ? names.map((n) => resolveToolLabel(n, "imperative"))
    : names;
}

/**
 * What the install adds, read off the pod's preview: a capability is ONE tool
 * WITH its actions, said in one line ("Adds the tool GitHub with 9 actions");
 * every other part is its own line.
 */
function addLines(
  { t, locale }: Words,
  adds: MarketPreflight["adds"]
): ReviewLine[] {
  const capability = adds.find((p) => p.kind === "capability");
  const verbs = adds.find((p) => p.kind === "verb");
  const lines: ReviewLine[] = [];
  const rest = adds.filter((p) => p !== capability && p !== verbs);
  if (capability && capability.names.length === 1) {
    const noun = resolveObjectNoun("capability", locale).toLowerCase();
    const name = capability.names[0]!;
    lines.push({
      key: "adds:capability",
      tone: "neutral",
      text:
        verbs && verbs.names.length > 0
          ? t("review.addsWith", {
              noun,
              name,
              count: countNoun("verb", verbs.names.length, locale),
            })
          : t("review.adds", { noun, name }),
      items: verbs ? partNames("verb", verbs.names) : [],
    });
  } else {
    if (capability) rest.unshift(capability);
    if (verbs) rest.push(verbs);
  }
  for (const part of rest) {
    if (part.names.length === 0) continue;
    lines.push({
      key: `adds:${part.kind}`,
      tone: "neutral",
      text: t("review.addsMany", {
        count: countNoun(part.kind, part.names.length, locale),
      }),
      items: partNames(part.kind, part.names),
    });
  }
  return lines;
}

/** A space template's plan: the kinds it creates, reuses or cannot apply. */
function reportLines(
  { t, locale }: Words,
  report: PreflightReport
): ReviewLine[] {
  const { profiles, entityLinks, validationErrors } = report;
  const kindName = (slug: string) => resolveObjectNoun(slug, locale);
  const scopeConflicts = profiles.scopeConflicts ?? [];
  const orphaned = report.views?.wouldOrphan ?? [];
  const lines: ReviewLine[] = [];
  if (validationErrors.length > 0) {
    lines.push({
      key: "report:errors",
      tone: "down",
      text: t("review.errors", { n: validationErrors.length }),
      items: validationErrors,
    });
  }
  if (profiles.create.length > 0) {
    lines.push({
      key: "report:create",
      tone: "neutral",
      text: t("review.creates", {
        count: countNoun("profile", profiles.create.length, locale),
      }),
      items: profiles.create.map(kindName),
    });
  }
  if (profiles.reused.length > 0) {
    lines.push({
      key: "report:reused",
      tone: "neutral",
      text: t("review.reuses", {
        count: countNoun("profile", profiles.reused.length, locale),
      }),
      items: profiles.reused.map(kindName),
    });
  }
  if (profiles.conflicts.length > 0) {
    lines.push({
      key: "report:conflicts",
      tone: "down",
      text: t("review.conflicts", { n: profiles.conflicts.length }),
      items: profiles.conflicts.map((c) =>
        t("review.conflict.item", {
          name: kindName(c.slug),
          declared: c.declaredKind,
          existing: c.existingKind,
        })
      ),
    });
  }
  if (profiles.deferred.length > 0) {
    lines.push({
      key: "report:deferred",
      tone: "stale",
      text: t("review.deferred", { n: profiles.deferred.length }),
      items: profiles.deferred.map((d) => `${kindName(d.slug)}: ${d.reason}`),
    });
  }
  if (scopeConflicts.length > 0) {
    lines.push({
      key: "report:scope",
      tone: "stale",
      text: t("review.scope", { n: scopeConflicts.length }),
      items: scopeConflicts.map((c) => kindName(c.slug)),
    });
  }
  if (entityLinks.unresolved.length > 0) {
    lines.push({
      key: "report:links",
      tone: "stale",
      text: t("review.links", { n: entityLinks.unresolved.length }),
      items: entityLinks.unresolved,
    });
  }
  if (orphaned.length > 0) {
    lines.push({
      key: "report:orphans",
      tone: "stale",
      text: t("review.orphans", { n: orphaned.length }),
      items: orphaned,
    });
  }
  if (
    report.ok &&
    profiles.create.length === 0 &&
    profiles.reused.length === 0 &&
    scopeConflicts.length === 0
  ) {
    lines.push({
      key: "report:none",
      tone: "neutral",
      text: t("review.noKinds"),
      items: [],
    });
  }
  return lines;
}

/**
 * The ONE review list (it replaces "What's in this package" and "What this
 * will do to your pod", which said the same facts twice): what stops it
 * first, then what it adds or changes, what it pulls in, what it reaches, and
 * what is worth knowing. Every line is the pod's preview, worded.
 */
export function reviewLines(
  t: InstallT,
  preflight: Pick<
    MarketPreflight,
    "blockers" | "report" | "adds" | "risks" | "notices"
  >,
  options: { dependencies?: readonly string[]; locale?: Locale } = {}
): ReviewLine[] {
  const words: Words = { t, locale: options.locale };
  const dependencies = options.dependencies ?? [];
  const lines: ReviewLine[] = preflight.blockers.map((b, i) => ({
    key: `blocker:${i}`,
    tone: "down" as const,
    text: b,
    items: [],
  }));
  lines.push(...addLines(words, preflight.adds));
  if (preflight.report) lines.push(...reportLines(words, preflight.report));
  if (dependencies.length > 0) {
    lines.push({
      key: "dependencies",
      tone: "neutral",
      text: t("review.pullsIn", { names: dependencies.join(", ") }),
      items: [],
    });
  }
  riskLines(preflight.risks).forEach((text, i) =>
    lines.push({ key: `reach:${i}`, tone: "neutral", text, items: [] })
  );
  preflight.notices.forEach((text, i) =>
    lines.push({ key: `notice:${i}`, tone: "stale", text, items: [] })
  );
  return lines;
}

/** What "What you get" folds into: the first line that says what it adds. */
export function reviewHeadline(lines: readonly ReviewLine[]): string | null {
  return (
    lines.find((l) => l.key.startsWith("adds:") || l.key === "report:create")
      ?.text ?? null
  );
}

/**
 * Something only a person can set up before the pod installs it, read off the
 * pod's typed refusal (`error.data.failureClass`, the setup-required contract
 * every door forwards), never off its message. Null for any other failure.
 */
export type SetupNeed =
  | { kind: "fields"; fields: string[] }
  | { kind: "connection"; provider: string | null };

export function setupNeedOf(error: unknown): SetupNeed | null {
  const data = (error as { data?: Record<string, unknown> } | null)?.data;
  if (!data) return null;
  if (data.failureClass === "missing_field") {
    const fields = Array.isArray(data.missingFields)
      ? data.missingFields.filter((f): f is string => typeof f === "string")
      : [];
    return { kind: "fields", fields };
  }
  if (data.failureClass === "no_connection") {
    const connection = data.connection as { provider?: unknown } | undefined;
    const provider =
      typeof connection?.provider === "string" && connection.provider.trim()
        ? connection.provider.trim()
        : null;
    return { kind: "connection", provider };
  }
  return null;
}

/** An installed tool's card, as `capabilities.catalog` reads it. */
export interface InstalledCard {
  id: string | null;
  key: string;
  name: string;
  connection?: {
    required?: boolean;
    kind?: string;
    provider?: string | null;
    state?: string | null;
    unverified?: unknown;
  };
}

/**
 * What Ready offers first for a tool just added: connect its account when the
 * tool needs one that is not connected yet, else open it. Null while the card
 * is not found (another source's tool, a proposal): the page then offers the
 * Tools list.
 */
export type ReadyNext =
  | { kind: "connect"; id: string; provider: string; name: string }
  | { kind: "open"; id: string; name: string };

export function readyNextOf(
  cards: readonly InstalledCard[],
  key: string | null
): ReadyNext | null {
  if (!key) return null;
  const card = cards.find((c) => c.key === key && c.id);
  if (!card?.id) return null;
  const account = card.connection;
  // `missing` and `expired` are connectable; `unavailable` (the pod cannot
  // offer it) and an unverified read open the tool, whose page says why.
  if (
    account?.required &&
    account.kind === "provider" &&
    account.provider &&
    !account.unverified &&
    (account.state === "missing" || account.state === "expired")
  ) {
    return {
      kind: "connect",
      id: card.id,
      provider: account.provider,
      name: card.name,
    };
  }
  return { kind: "open", id: card.id, name: card.name };
}

/** A template's declared first job (`meta.start.firstSession`), or null. */
export function firstSessionOf(
  definition: unknown
): { title: string; goal: string } | null {
  const meta = (definition as { meta?: { start?: unknown } } | null)?.meta;
  const first = (meta?.start as { firstSession?: unknown } | undefined)
    ?.firstSession as { title?: unknown; goal?: unknown } | undefined;
  const title = typeof first?.title === "string" ? first.title.trim() : "";
  const goal = typeof first?.goal === "string" ? first.goal.trim() : "";
  return title && goal ? { title, goal } : null;
}
