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

import {
  type StartStepId,
  type StartValues,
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
 * The one-flow order (plan 07f25702): the work question, the tools, the first
 * projects, the apps now approved, secure access, done. The pod's start model
 * (`START_STEP_IDS`, lane MODEL) carries the same ids; until it is in this
 * tree they are named here by their literal strings. SWAP POINT: when
 * `@synap-core/types/onboarding/start` exports them, `OneFlowStepId` becomes
 * `StartStepId`, and `ONE_FLOW_STEP_IDS` is `START_STEP_IDS`; nothing else in
 * pod admin changes.
 */
export const ONE_FLOW_STEP_IDS = [
  "start:intent",
  "start:tools",
  "start:projects",
  "start:apps",
  "start:access",
  "start:done",
] as const;
export type OneFlowStepId = (typeof ONE_FLOW_STEP_IDS)[number];

/**
 * Every step id this pod admin can be told about: the one-flow ids, plus the
 * ids a pod older than the one-flow still answers (`defaults`, whose page
 * stays reachable but which is no longer on the trail).
 */
export type StepId = StartStepId | OneFlowStepId;

/** `onboarding.startState`, the fields pod-admin reads. */
export interface StartState {
  due: boolean;
  journey: {
    status: string;
    progress?: { values?: { start?: StartValues } };
  } | null;
  next: StepId | null;
  /** Tools on the pod (a fact the pod derives); null = it could not count. */
  toolsInstalled?: number | null;
  /** Projects on the pod (a fact the pod derives); null = it could not count. */
  projectsCount?: number | null;
  cloud: CloudState | null;
  starts?: StartCard[];
}

// ── Pages ───────────────────────────────────────────────────────────────────

/**
 * Each step's page, in the order the trail shows them: the work question
 * (`/start`), the tools, the first projects, the apps now approved, then
 * secure access (`/start/access`), then done (plan 07f25702, one flow).
 * `start:done` is never a page: an open journey whose next step is `done`
 * goes Home. The defaults page (`/start/defaults`) stays reachable but is no
 * longer a step on the trail. Add a step to `STEPS_WITH_PAGE` only together
 * with its page: the guard in `start-shell.test.tsx` derives the existing
 * pages from `app/`.
 */
export const STEPS_WITH_PAGE: readonly StepId[] = [
  "start:intent",
  "start:tools",
  "start:projects",
  "start:apps",
  "start:access",
];

/** The page the defaults step lives on: reachable, off the trail. */
const DEFAULTS_HREF = "/start/defaults";

export function startStepHref(step: StepId): string {
  if (step === "start:intent") return "/start";
  if (step === "start:done") return navHref("home");
  if (step === "start:defaults") return DEFAULTS_HREF;
  if (STEPS_WITH_PAGE.includes(step)) {
    return `/start/${step.slice("start:".length)}`;
  }
  return navHref("home", { start: step.slice("start:".length) });
}

/** Home's band reads `?start=<step>`: the step id, or null for anything else. */
export function startBandStep(param: string | null): StepId | null {
  if (!param) return null;
  return ONE_FLOW_STEP_IDS.find((id) => id === `start:${param}`) ?? null;
}

/** "Step N of M" — the trail every `/start` page shows. */
export function startStepNumber(step: StepId): {
  n: number;
  of: number;
} {
  // `done` is not a step the person takes: the trail counts the pages. The
  // defaults page is off the trail: it reads as the last step.
  const of = STEPS_WITH_PAGE.length;
  const at = STEPS_WITH_PAGE.indexOf(step);
  return { n: at === -1 ? of : at + 1, of };
}

/**
 * Where Home sends the person after a FAILED `startState` read: Home, with
 * the failure shown (never onboarding forced on a guess, never a calm Home
 * that hides the failure).
 */
export const START_UNAVAILABLE_HREF = navHref("home", { start: "unavailable" });

const HOME = navHref("home");

/**
 * The root gate (`/`). A non-admin is never sent to onboarding (members are
 * not onboarded in v1): the read is not even consulted. An admin goes to
 * `/start` only when the pod says it is due.
 */
export function rootDestination(input: {
  role: ConsoleRole | null;
  read: PodCallResult<StartState> | null;
}): string {
  if (input.role !== "admin" || !input.read) return HOME;
  if (!input.read.ok) return START_UNAVAILABLE_HREF;
  return input.read.data.due ? "/start" : HOME;
}

/**
 * `/start` itself: reopen the step the person is at (reload, Home's
 * "Continue setup"), unless they came BACK to the first step to change it.
 */
export function startPageDestination(input: {
  read: PodCallResult<StartState>;
  /** `?step=intent`: the Back door from a later step. */
  backToIntent: boolean;
}): { kind: "redirect"; href: string } | { kind: "render"; state: StartState } {
  const { read } = input;
  if (!read.ok) return { kind: "redirect", href: START_UNAVAILABLE_HREF };
  const { next } = read.data;
  if (next === null || next === "start:done") {
    return { kind: "redirect", href: HOME };
  }
  if (next !== "start:intent" && !input.backToIntent) {
    return { kind: "redirect", href: startStepHref(next) };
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
  if (!read.ok) return { kind: "redirect", href: START_UNAVAILABLE_HREF };
  if (read.data.next === null || read.data.next === "start:done") {
    return { kind: "redirect", href: HOME };
  }
  // The work question comes first: a step past it waits until it is answered.
  if (read.data.next === "start:intent") {
    return { kind: "redirect", href: startStepHref("start:intent") };
  }
  return { kind: "render", state: read.data };
}

// ── The "Continue setup" line ───────────────────────────────────────────────

/**
 * Where the line is never drawn: the journey's own pages (they ARE the
 * setup) and sign-in. The console shell is not mounted on them today; the
 * model still refuses them, so a shell mounted wider never nags a person
 * about the step they are on.
 */
const NO_SETUP_LINE_PATHS = ["/start", "/login"] as const;

/** The console's "Continue setup" line: the step it names and where it leads. */
export interface ContinueSetupLine {
  step: StepId;
  /** "Step n of of", the same count the `/start` trail shows. */
  n: number;
  of: number;
  href: string;
}

/**
 * The line every console page shows while onboarding is due for this
 * person (founder, 19 Dec 2026: "we don't forget the user when they move
 * away from it"). Only `/` sent a person back to `/start`; a deep link, Home
 * included, said nothing. It reads the same `onboarding.startState` the root
 * gate reads, and the same rule: a pod admin, and the pod says `due`.
 *
 * `read` is null while the pod has not answered in this page life, and when
 * the read FAILED: the line is a nudge, never the door, and a failed read is
 * never drawn as "setup is done" nor guessed as "setup is due" (Home's band
 * says the failure where the root gate lands). A journey whose next step is
 * `done` (or none) has nothing left the person can do: no line.
 */
export function continueSetupLine(input: {
  role: ConsoleRole | null;
  pathname: string;
  read: Pick<StartState, "due" | "next"> | null;
}): ContinueSetupLine | null {
  const { role, pathname, read } = input;
  if (role !== "admin" || !read || !read.due) return null;
  if (
    NO_SETUP_LINE_PATHS.some(
      (p) => pathname === p || pathname.startsWith(`${p}/`)
    )
  ) {
    return null;
  }
  const step = read.next;
  if (step === null || !STEPS_WITH_PAGE.includes(step)) return null;
  return { step, ...startStepNumber(step), href: startStepHref(step) };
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
