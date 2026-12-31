/**
 * The `/start` journey in pod-admin: where a request goes, and what S1 shows.
 *
 * Pure: the server pages read the pod (`onboarding.startState`,
 * `onboarding.listStarts`) and hand the answers here. The step ids and their
 * order are the ONE start model's (`@synap-core/types/onboarding/start`); this
 * file only maps them to pages and decides the S1 defaults (plan v1 §1 "The
 * gate", "Resume", S1).
 *
 * The reads go through the raw pod caller (`lib/pod-trpc.ts`), so the wire
 * shapes the pages read are declared here.
 */

import type {
  StartStepId,
  StartStepState,
  StartValues,
} from "@synap-core/types/onboarding/start";
import { navHref } from "../../../lib/console-nav";
import type { PodCallResult } from "../../../lib/pod-trpc";
import type { ConsoleRole } from "../../../lib/route-policy";

/** One start card (`onboarding.listStarts`: the bundled templates' `meta.start`). */
export interface StartCard {
  slug: string;
  icon: string;
  order: number;
  label: string;
  promise: string;
}

/** The cloud answers, as the pod pulled them. EMPTY and FAILED are never folded. */
export type CloudState =
  | {
      status: "ok";
      answers: { start?: string; workingOn?: string };
    }
  | { status: "empty" }
  | { status: "not-linked" }
  | { status: "failed"; reason: string };

// ── Step ids (one-flow onboarding) ─────────────────────────────────────────

/**
 * Every step id a page here is drawn for: the pod's ids, plus `defaults`,
 * whose page stays reachable but is no longer a step of the journey.
 */
export type StepId = StartStepId | "start:defaults";

/** `onboarding.startState`, the fields pod-admin reads. */
export interface StartState {
  due: boolean;
  journey: {
    status: string;
    progress?: { values?: { start?: StartValues } };
  } | null;
  next: StartStepId | null;
  /** Every step and whether it is done (the pod derives it); [] for a member. */
  steps?: readonly StartStepState[];
  /**
   * What the pod counted (a fact it derives); null = it could not count. The
   * whole object is null for a member, who is not onboarded.
   */
  facts?: {
    agentsConnected: number | null;
    toolsInstalled: number | null;
    projectsCount: number | null;
    /** Spaces someone made or installed on this pod. */
    spacesCount?: number | null;
    waysIn: number | null;
  } | null;
  cloud: CloudState | null;
  starts?: StartCard[];
}

/** The counts a step page shows; null = unmeasured, never 0. */
export function stepCountsOf(state: StartState): {
  toolsInstalled: number | null;
  projectsCount: number | null;
  agentsConnected: number | null;
} {
  return {
    agentsConnected: state.facts?.agentsConnected ?? null,
    toolsInstalled: state.facts?.toolsInstalled ?? null,
    projectsCount: state.facts?.projectsCount ?? null,
  };
}

// ── Pages ───────────────────────────────────────────────────────────────────

/**
 * Each step's page, in the order the trail shows them: the work question
 * (`/start`), the tools, the first projects, the person's AI, then secure
 * access (`/start/access`), then done (plan 07f25702, one flow).
 * `start:done` is never a page: an open journey whose next step is `done`
 * goes Home. The apps and defaults pages (`/start/apps`, `/start/defaults`)
 * stay reachable but are no longer steps on the trail. Add a step to `STEPS_WITH_PAGE` only together
 * with its page: the guard in `start-shell.test.tsx` derives the existing
 * pages from `app/`.
 */
export const STEPS_WITH_PAGE: readonly StartStepId[] = [
  "start:intent",
  "start:tools",
  "start:projects",
  "start:ai",
  "start:access",
];

export function startStepHref(step: StepId): string {
  if (step === "start:intent") return "/start";
  if (step === "start:done") return navHref("home");
  return `/start/${step.slice("start:".length)}`;
}

/** "Step N of M" — the trail every `/start` page shows. */
export function startStepNumber(step: StepId): {
  n: number;
  of: number;
} {
  // `done` is not a step the person takes: the trail counts the pages. The
  // apps and defaults pages are off the trail: they read as the last step.
  const of = STEPS_WITH_PAGE.length;
  const pages: readonly StepId[] = STEPS_WITH_PAGE;
  const at = pages.indexOf(step);
  return { n: at === -1 ? of : at + 1, of };
}

/**
 * Home while setup is under way: its "Get set up" card holds the steps. The
 * param only says the card is coming, so Home keeps its place while the pod
 * is asked; what the card shows is always the pod's answer.
 */
export const HOME_SETUP_HREF = navHref("home", { start: "setup" });

const HOME = navHref("home");

/**
 * The root gate (`/`). A non-admin is never sent to onboarding (members are
 * not onboarded in v1): the read is not even consulted. An admin goes to
 * `/start` only for the first question; the steps after it are on Home
 * (founder, 29 Dec 2026).
 */
export function rootDestination(input: {
  role: ConsoleRole | null;
  read: PodCallResult<StartState> | null;
}): string {
  if (input.role !== "admin" || !input.read) return HOME;
  if (!input.read.ok) return navHref("home");
  if (!input.read.data.due) return HOME;
  return input.read.data.next === "start:intent" ? "/start" : HOME_SETUP_HREF;
}

/**
 * `/start` itself: the first question, while it is open or when the person
 * came BACK to change it. Past it, Home, whose card holds the other steps: a
 * step page that records and reopens `/start` lands there too.
 */
export function startPageDestination(input: {
  read: PodCallResult<StartState>;
  /** `?step=intent`: the Back door from a later step. */
  backToIntent: boolean;
}): { kind: "redirect"; href: string } | { kind: "render"; state: StartState } {
  const { read } = input;
  if (!read.ok) return { kind: "redirect", href: navHref("home") };
  const { next } = read.data;
  if (next === null || next === "start:done") {
    return { kind: "redirect", href: HOME };
  }
  if (next !== "start:intent" && !input.backToIntent) {
    return { kind: "redirect", href: HOME_SETUP_HREF };
  }
  return { kind: "render", state: read.data };
}

/**
 * A step's own page (`/start/<step>`): drawn while the journey is open, so
 * the owner may come back to it; a finished journey goes Home, a FAILED read
 * goes Home with the failure shown (never a step drawn on a guess).
 */
export function stepPageDestination(
  read: PodCallResult<StartState>
): { kind: "redirect"; href: string } | { kind: "render"; state: StartState } {
  if (!read.ok) return { kind: "redirect", href: navHref("home") };
  if (read.data.next === null || read.data.next === "start:done") {
    return { kind: "redirect", href: HOME };
  }
  // The work question comes first: a step past it waits until it is answered.
  if (read.data.next === "start:intent") {
    return { kind: "redirect", href: startStepHref("start:intent") };
  }
  return { kind: "render", state: read.data };
}

// ── The step still due ──────────────────────────────────────────────────────

/**
 * Where no step is reported: the journey's own pages (they ARE the setup)
 * and sign-in.
 */
const NO_DUE_STEP_PATHS = ["/start", "/login"] as const;

/** The setup step still due. */
export interface DueSetupStep {
  step: StartStepId;
}

/**
 * The step a person still has due, from the same `onboarding.startState`
 * the root gate reads, by the same rule: a pod admin, and the pod says
 * `due`. The top bar's ⚠ and the security nudge wait on it.
 *
 * `read` is null while the pod has not answered in this page life, and when
 * the read FAILED: a failed read is never taken as "setup is done" nor
 * guessed as "setup is due". A journey whose next step is `done` (or none)
 * has nothing left the person can do: null.
 */
export function dueSetupStep(input: {
  role: ConsoleRole | null;
  pathname: string;
  read: Pick<StartState, "due" | "next"> | null;
}): DueSetupStep | null {
  const { role, pathname, read } = input;
  if (role !== "admin" || !read || !read.due) return null;
  if (
    NO_DUE_STEP_PATHS.some(
      (p) => pathname === p || pathname.startsWith(`${p}/`)
    )
  ) {
    return null;
  }
  const step = read.next;
  if (step === null || !STEPS_WITH_PAGE.includes(step)) return null;
  return { step };
}

// ── S1 ──────────────────────────────────────────────────────────────────────

export interface IntentModel {
  cards: StartCard[];
  /** The card selected when the page opens, or null (no default). */
  selected: string | null;
  /** The card that carries the "From synap.live" mark. */
  fromCloud: string | null;
  /** The person's own sentence from synap.live, quoted under the cards. */
  said: string | null;
  /** The cloud read FAILED: shown as a warning, and nothing is pre-selected. */
  cloudFailed: boolean;
}

/**
 * S1's defaults. In order: a start already recorded (Back) → the cloud pick,
 * when it names a listed card → the first card (the self-hosted / empty
 * path, an Island default). A FAILED cloud read pre-selects nothing: the
 * person's synap.live answer may exist, so no card is guessed over it.
 */
export function intentModel(input: {
  starts: StartCard[];
  cloud: CloudState | null;
  recorded: StartValues["intent"] | undefined;
}): IntentModel {
  const cards = [...input.starts].sort((a, b) => a.order - b.order);
  const listed = (slug: string | undefined) =>
    slug !== undefined && cards.some((c) => c.slug === slug) ? slug : null;
  const cloud = input.cloud;
  const cloudPick = cloud?.status === "ok" ? listed(cloud.answers.start) : null;
  const said =
    cloud?.status === "ok" && cloud.answers.workingOn?.trim()
      ? cloud.answers.workingOn.trim()
      : null;
  const cloudFailed = cloud?.status === "failed";

  const recorded = listed(input.recorded?.slug);
  if (recorded) {
    return {
      cards,
      selected: recorded,
      fromCloud: input.recorded?.source === "cloud" ? recorded : null,
      said,
      cloudFailed,
    };
  }
  return {
    cards,
    selected: cloudFailed ? null : (cloudPick ?? cards[0]?.slug ?? null),
    fromCloud: cloudPick,
    said,
    cloudFailed,
  };
}

/** What Continue records: `cloud` only when the card IS the synap.live pick. */
export function intentPatch(
  slug: string,
  model: Pick<IntentModel, "fromCloud">
): { slug: string; source: "cloud" | "here" } {
  return { slug, source: slug === model.fromCloud ? "cloud" : "here" };
}
