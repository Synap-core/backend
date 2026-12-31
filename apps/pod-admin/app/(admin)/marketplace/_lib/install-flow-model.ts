/**
 * The guided install (design b6e873ea, founder-validated 10 Dec 2026; slice
 * S2 after the founder's dogfood of 13 Dec 2026: fewer steps, and the truth
 * about the connection): which steps a package's page draws, what each folded
 * step answers, the ONE review list, and what Ready says about a tool just
 * added. Pure, so every sentence and every step is tested.
 *
 * The steps are derived from the package, never a fixed strip. Typically
 * two: Add (what you get, the ONE review list, the connect inline when the
 * tool signs in to a service: connect first, install last) → Ready. Inserted
 * only when needed:
 *   - "Where it applies", first, only when the package needs a space picked
 *     (`preflight.workspace` is `required`); any other answer is one line of
 *     the review list (`whereLine`), its Change opening the step on demand;
 *   - "One thing to set up first", when the pod's preview names what only a
 *     pod admin can set up for its way to connect (`preflight.setup`), or the
 *     pod refused the install for a setup need (a missing field or account).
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
import { countNoun, type InstallConnection } from "./catalog-model";
import { riskLines } from "./sources-model";
import type { en } from "./install-copy";
import type { MarketPreflight, PreflightReport } from "./types";
import { readableError } from "../../../../lib/format";

export type InstallT = TFunction<typeof en>;

export type StepKey = "where" | "setup" | "add" | "ready";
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
  /** Something only a person can set up comes first (the preview's, or a refusal's). */
  setup: boolean;
  /** What Add folds into once done: the review's headline. */
  headline: string | null;
}

/** The step a package's page opens on, as its declarations decide. */
export function firstStep(
  need: WorkspaceNeed | null,
  ahead: { setup?: boolean } = {}
): StepKey {
  if (need === "required") return "where";
  return ahead.setup ? "setup" : "add";
}

/** The step after `at`, as the package's declarations decide. */
export function nextStep(
  at: StepKey,
  ahead: { setup?: boolean } = {}
): StepKey {
  switch (at) {
    case "where":
      return ahead.setup ? "setup" : "add";
    case "setup":
      return "add";
    case "add":
    case "ready":
      return "ready";
  }
}

/**
 * The rail: every step this package needs, in order, each in its state.
 * "Where it applies" is on it only when the package needs a space picked,
 * or while the person reopened it from the review list.
 */
export function installSteps(t: InstallT, facts: FlowFacts): FlowStep[] {
  const keys: StepKey[] = [
    ...(facts.need === "required" || facts.at === "where"
      ? (["where"] as const)
      : []),
    ...(facts.setup ? (["setup"] as const) : []),
    "add",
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
    case "where":
      return whereAnswer(t, facts.need, facts.spaceName);
    case "add":
      return facts.headline ?? t("rail.done");
    default:
      return null;
  }
}

function whereAnswer(
  t: InstallT,
  need: WorkspaceNeed | null,
  spaceName: string | null
): string | null {
  if (need === "creates") return t("where.creates");
  return spaceName ?? (need === "optional" ? t("where.podWide") : null);
}

/**
 * Where it applies, as one line of Add's review list when it is not a step
 * (the package builds its own space, or is the whole pod unless a space is
 * picked). `canChange`: the person may pick a space (the step opens on
 * demand). Null when it is a step (`required`) or not known yet.
 */
export function whereLine(
  t: InstallT,
  need: WorkspaceNeed | null,
  spaceName: string | null
): { text: string; canChange: boolean } | null {
  if (need === null || need === "required") return null;
  const where = whereAnswer(t, need, spaceName);
  if (!where) return null;
  return need === "creates"
    ? { text: where, canChange: false }
    : { text: t("add.where", { where }), canChange: true };
}

/**
 * Add's one filled button (connect first, install last): while the
 * recommended way to connect can be connected here and is not, the filled
 * move is the connect section's "Connect <service>" and Install is the quiet
 * "Add without connecting"; once connected, or when there is no way to
 * connect, Install is the filled move. While a sign-in or the account's read
 * is in flight, nothing is filled (Install stays quiet). `view` is the connect
 * view's kind (`ProviderConnectView`), null when the tool connects to nothing
 * here.
 */
export function addActionOf(view: string | null): {
  install: "primary" | "quiet";
  label: "add" | "addWithout";
} {
  if (view === null || view === "connected")
    return { install: "primary", label: "add" };
  if (view === "not_connected" || view === "reconnect")
    return { install: "quiet", label: "addWithout" };
  if (view === "waiting" || view === "loading")
    return { install: "quiet", label: "addWithout" };
  // Nothing to connect here (no connection service, not offered, an approval
  // pending, a failed read): adding is the move, said truthfully.
  return { install: "primary", label: "addWithout" };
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
  facts: {
    at: UpdateStepKey;
    from: string | null;
    to: string | null;
    /** Nothing to say before the review (`hasNews`): the step is not drawn. */
    news?: boolean;
  }
): UpdateStep[] {
  const keys: UpdateStepKey[] =
    facts.news === false
      ? ["reviewUpdate", "updated"]
      : ["news", "reviewUpdate", "updated"];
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
    "blockers" | "report" | "adds" | "risks" | "notices" | "needsAccounts"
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
  const accounts = preflight.needsAccounts ?? [];
  if (accounts.length > 0) {
    lines.push({
      key: "accounts",
      tone: "stale",
      text: t("review.accounts", {
        n: accounts.length,
        names: accounts.join(", "),
      }),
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

/** What Add folds into once done: the first line that says what it adds. */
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

/**
 * The setup the preview names before anything is tried: what only a pod
 * admin can do for the recommended way to connect (no connection service, or
 * one that does not offer this provider). Null when nothing is needed.
 */
export function setupNeedFromPreview(
  setup: MarketPreflight["setup"] | undefined
): SetupNeed | null {
  const first = setup?.[0];
  return first ? { kind: "connection", provider: first.provider } : null;
}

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

/** The card of the tool `key` (its id, to open it), or null when not found. */
export function installedCardOf(
  cards: readonly InstalledCard[],
  key: string | null
): (InstalledCard & { id: string }) | null {
  if (!key) return null;
  const card = cards.find((c) => c.key === key && c.id);
  return card?.id ? (card as InstalledCard & { id: string }) : null;
}

/**
 * The card's own word on the account (`card.connection.state`), handed to the
 * connect hook as `cardState`: the providers door lists a connection whose
 * access died as still listed, and only the card says `expired`. Null when
 * the card is not found, says nothing, or is about another provider than
 * the one being connected (`provider`, when given).
 */
export function cardStateOf(
  cards: readonly InstalledCard[] | undefined,
  key: string | null,
  provider?: string | null
): "connected" | "missing" | "expired" | "unavailable" | null {
  const connection = cards?.find((c) => c.key === key)?.connection;
  if (provider && connection?.provider !== provider) return null;
  const state = connection?.state;
  return state === "connected" ||
    state === "missing" ||
    state === "expired" ||
    state === "unavailable"
    ? state
    : null;
}

/**
 * What Ready says about a tool just added: one status, its tone, its words
 * and its ONE next move. Never "it works" unless the connection is connected
 * or the tool needs none.
 */
export type TruthStatus =
  | "ready"
  | "not_connected"
  | "waiting"
  | "reconnect"
  | "connect_failed"
  | "unchecked"
  | "unavailable";

export interface InstallTruth {
  status: TruthStatus;
  tone: "healthy" | "stale" | "down" | "unknown";
  headline: string;
  /** A second line, when the headline needs its why. */
  why: string | null;
  /**
   * The ONE filled move: try its first read, open the tool, the connect
   * section's own Connect / Reconnect, or read the connection again. Null
   * while the sign-in runs in the other tab (nothing to do here).
   */
  primary: "try" | "open" | "connect" | "reconnect" | "retry" | null;
}

/**
 * The truth about a tool just added (founder dogfood, 13 Dec 2026).
 * `connection` is the install result's; `client` is the live connect view's
 * kind on this page (`ProviderConnectView`), null when the tool has no
 * account to connect here (a key, set on the tool's page). While that view
 * is loading, or when there is none, the install result decides; a live view
 * that answered wins (a connect just made, an account disconnected since).
 * `startFailed`: the last sign-in could not start.
 */
export function installTruthOf(
  t: InstallT,
  input: {
    connection: InstallConnection | null;
    client: string | null;
    startFailed?: boolean;
    name: string;
    service: string;
    canTry: boolean;
    /**
     * The viewer is a pod admin (the console role): a service the pod's
     * connection service does not offer tells an admin what to add, and a
     * member who does.
     */
    viewerIsPodAdmin?: boolean;
  }
): InstallTruth {
  const { name, service, canTry } = input;
  // An account to connect here, even while its read is in flight.
  const connectable = input.client !== null;
  const client = input.client === "loading" ? null : input.client;
  const ready = (): InstallTruth => ({
    status: "ready",
    tone: "healthy",
    headline: t("truth.ready", { name }),
    why: null,
    primary: canTry ? "try" : "open",
  });
  const notConnected = (): InstallTruth => ({
    status: "not_connected",
    tone: "stale",
    headline: t("truth.notConnected"),
    why: t("truth.notConnectedWhy", { service }),
    // With no account to connect here (a key), the tool's page takes it.
    primary: connectable ? "connect" : "open",
  });
  const reconnect = (): InstallTruth => ({
    status: "reconnect",
    tone: "down",
    headline: t("truth.reconnect"),
    why: t("truth.reconnectWhy", { service }),
    primary: connectable ? "reconnect" : "open",
  });
  const unchecked = (): InstallTruth => ({
    status: "unchecked",
    tone: "unknown",
    headline: t("truth.unchecked"),
    why: t("truth.uncheckedWhy", { service }),
    primary: "retry",
  });
  const unavailable = (): InstallTruth => ({
    status: "unavailable",
    tone: "down",
    headline: t("truth.unavailable", { service }),
    why: null,
    primary: "open",
  });
  // The pod has a connection service, which does not list this provider:
  // who does what, never a vague "this pod".
  const notOffered = (): InstallTruth => ({
    status: "unavailable",
    tone: "down",
    headline: t("truth.notOffered", { service }),
    why: input.viewerIsPodAdmin
      ? t("truth.notOfferedAdmin", { service })
      : t("truth.notOfferedMember"),
    primary: "open",
  });

  const connection = input.connection;
  // The result says nothing (an older pod): nothing is claimed.
  if (!connection) return unchecked();
  if (!connection.required) return ready();

  if (input.startFailed && client !== "waiting" && client !== "connected") {
    return {
      status: "connect_failed",
      tone: "down",
      headline: t("truth.connectFailed", { service }),
      why: null,
      primary: "connect",
    };
  }
  switch (client) {
    case "connected":
      return ready();
    case "waiting":
      return {
        status: "waiting",
        tone: "stale",
        headline: t("truth.waiting", { service }),
        why: null,
        primary: null,
      };
    case "pending_install":
      return {
        status: "waiting",
        tone: "stale",
        headline: t("truth.pending", { service }),
        why: null,
        primary: null,
      };
    case "not_connected":
      return notConnected();
    case "reconnect":
      return reconnect();
    case "failed":
      return unchecked();
    case "no_broker":
      return unavailable();
    case "not_offered":
      return notOffered();
  }
  switch (connection.state) {
    case "connected":
      return ready();
    case "missing":
      return notConnected();
    case "expired":
      return reconnect();
    case "unavailable":
      return unavailable();
    default:
      return unchecked();
  }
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

/** One way to connect the tool, as the pod's preview lists it. */
export type ConnectWay = NonNullable<
  MarketPreflight["connect"]
>["ways"][number];

/**
 * What Add's connect block offers: the recommended way that signs in to a
 * service (connected inline, connect first, install last), and every other
 * way behind "Other ways to connect". Null when no way signs in to a service
 * (a key is asked among Add's details): then Add has no connect block.
 */
export function connectPlanOf(connect: MarketPreflight["connect"]): {
  way: ConnectWay & { provider: string };
  others: ConnectWay[];
  connected: boolean | null;
} | null {
  if (!connect) return null;
  const way = connect.ways.find(
    (w): w is ConnectWay & { provider: string } =>
      w.kind === "provider" && !!w.provider
  );
  if (!way) return null;
  return {
    way,
    others: connect.ways.filter((w) => w !== way),
    connected: connect.connected,
  };
}

/** A way's name: the author's, else what it is ("Your GitHub account", "A key"). */
export function wayName(t: InstallT, way: ConnectWay, service: string): string {
  if (way.label) return way.label;
  return way.kind === "provider"
    ? t("connect.wayAccount", { service })
    : t("connect.wayKey");
}

/** What a way means for the person: who acts, and what more it gives. */
export function wayLines(
  t: InstallT,
  way: ConnectWay,
  service: string
): string[] {
  const lines: string[] = [];
  if (way.acts === "bot") lines.push(t("connect.actsBot", { service }));
  if (way.acts === "person") lines.push(t("connect.actsPerson", { service }));
  if (way.gives.includes("events")) lines.push(t("connect.givesEvents"));
  const more = way.gives.filter((g) => g !== "events");
  if (more.length > 0)
    lines.push(t("connect.gives", { what: more.join(", ") }));
  if (way.podWide) lines.push(t("connect.podWide"));
  return lines;
}

/** The arguments of a first run: its fixed ones, then what the person typed. */
export function firstRunArgs(
  firstRun: { params?: Record<string, unknown>; ask?: Array<{ name: string }> },
  values: Record<string, string>
): { args: Record<string, unknown>; missing: string[] } {
  const args: Record<string, unknown> = { ...(firstRun.params ?? {}) };
  const missing: string[] = [];
  for (const a of firstRun.ask ?? []) {
    const v = values[a.name]?.trim();
    if (v) args[a.name] = v;
    else missing.push(a.name);
  }
  return { args, missing };
}

/**
 * What "Try it" got back, from `capabilities.execute`'s answer: the rows it
 * read (a count and the first few, named), its raw answer when it has no
 * list, a proposal when the pod asked someone first, or the pod's refusal.
 */
export type TryAnswer =
  | { kind: "ran"; count: number; items: string[]; raw: string | null }
  | { kind: "proposed"; proposalId: string | null }
  | { kind: "refused"; message: string | null };

const TRY_ITEMS = 5;
const TRY_RAW_MAX = 800;

function itemName(item: unknown): string | null {
  if (typeof item === "string") return item;
  const r = item as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return null;
  for (const key of ["title", "name", "full_name", "login", "key", "id"]) {
    const v = r[key];
    if (typeof v === "string" && v.trim()) {
      const n = r.number;
      return typeof n === "number" ? `#${n} ${v}` : v;
    }
    if (typeof v === "number") return String(v);
  }
  return null;
}

export function tryAnswerOf(answer: unknown): TryAnswer {
  const a = (answer ?? {}) as Record<string, unknown>;
  switch (a.kind) {
    case "run": {
      const result = a.result;
      const list = Array.isArray(result)
        ? result
        : result && typeof result === "object"
          ? Object.values(result as Record<string, unknown>).find(Array.isArray)
          : undefined;
      if (Array.isArray(list)) {
        const items = list
          .map(itemName)
          .filter((n): n is string => n !== null)
          .slice(0, TRY_ITEMS);
        return { kind: "ran", count: list.length, items, raw: null };
      }
      const text = JSON.stringify(result ?? null, null, 2);
      return {
        kind: "ran",
        count: 0,
        items: [],
        raw:
          text.length > TRY_RAW_MAX ? `${text.slice(0, TRY_RAW_MAX)}…` : text,
      };
    }
    case "proposed":
      return {
        kind: "proposed",
        proposalId: typeof a.proposalId === "string" ? a.proposalId : null,
      };
    default: {
      const said =
        typeof a.reason === "string"
          ? a.reason
          : typeof a.message === "string"
            ? a.message
            : null;
      return { kind: "refused", message: readableError(said) ?? null };
    }
  }
}
