/**
 * Home's "Get set up" card, as pure facts (founder, 29 Dec 2026). It decides
 * no step itself: the owner's come from the pod's start journey
 * (`onboarding.startState`, `@synap-core/types/onboarding/start`), a person's
 * own from the member setup (`welcome/_lib/welcome-model.ts`). This file only
 * says whose list it is, how each step stands, and when there is no card.
 *
 *   owner     setup is due on this pod: tools, a ready-made space, your AI,
 *             your access (the first question alone while it is open);
 *   admin     an admin who joined a pod already set up: your AI, your access;
 *   member    connect your accounts, the trusted apps, your AI, your access;
 *   none      setup finished or dismissed, the owner of a pod that already
 *             had spaces, or an admin or owner viewing as a member (their
 *             own setup is not a member's: nothing offered, nothing recorded).
 */
import { deriveStartSteps } from "@synap-core/types/onboarding/start";
import type { ConsoleRole, ViewAs } from "../../../lib/route-policy";
import type { StartState } from "../../start/_lib/start-model";
import type {
  MemberSetup,
  WelcomeStepId,
} from "../../welcome/_lib/welcome-model";

const OWNER_STEP_IDS = ["tools", "projects", "ai", "access"] as const;
export type SetupStepId =
  "intent" | (typeof OWNER_STEP_IDS)[number] | WelcomeStepId;

export interface SetupStep {
  id: SetupStepId;
  state:
    | "open"
    | "checking"
    /** The pod could not say how it stands: never read as done. */
    | "failed"
    /** The person chose "Later": settled, but not ticked as done. */
    | "later"
    | "done";
}

export type SetupView =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "failed" }
  | {
      kind: "steps";
      steps: SetupStep[];
      /** The step that carries the filled button and "Later". */
      current: SetupStepId | null;
      settled: number;
    }
  /**
   * Every step settled. `record`: the pod still has to be told. `later`: the
   * steps left for later, still offered, each with its own button; with one,
   * the person is not told they are set up.
   */
  | { kind: "finished"; record: boolean; later: SetupStepId[] };

// ─── Whose setup ────────────────────────────────────────────────────────────

/** `onboarding.startState` as this page life knows it. */
export interface StartRead {
  data: StartState | undefined;
  /** The pod answered since this page opened (not a copy kept from before). */
  answered: boolean;
  isError: boolean;
}

export type SetupAudience =
  | { who: "none" | "failed" | "admin" | "member" }
  /** Not known yet; `expected`: a card is coming, keep its place. */
  | { who: "pending"; expected: boolean }
  | { who: "owner"; state: StartState };

export function setupAudience(input: {
  /** The console shown. */
  role: ConsoleRole;
  /**
   * Who they are: the owner set the pod up, an admin joined it, null is a
   * member.
   */
  podRole: ViewAs["podRole"];
  read: StartRead;
  /** The gate sent the person here knowing that setup is under way. */
  expected: boolean;
}): SetupAudience {
  const { read } = input;
  if (input.role === "member") {
    return { who: input.podRole ? "none" : "member" };
  }
  if (!read.data) {
    return read.isError
      ? { who: "failed" }
      : { who: "pending", expected: input.expected };
  }
  if (read.data.due) {
    if (read.isError) return { who: "failed" };
    // A kept copy may be from before setup was finished: it holds the card's
    // place, it never draws a step.
    return read.answered
      ? { who: "owner", state: read.data }
      : { who: "pending", expected: true };
  }
  const status = read.data.journey?.status;
  const over = status === "completed" || status === "dismissed";
  return { who: over || input.podRole === "owner" ? "none" : "admin" };
}

// ─── The steps ──────────────────────────────────────────────────────────────

/**
 * The owner's steps. Settled is the pod's own word (`steps`). The same rule
 * read over the facts alone, without what the person went past, tells a step
 * that was done from one left for later.
 */
export function ownerSteps(state: StartState): SetupStep[] {
  if (state.next === "start:intent") return [{ id: "intent", state: "open" }];
  const settled = new Set(
    (state.steps ?? []).filter((s) => s.done).map((s) => s.id)
  );
  const facts = state.facts ?? null;
  const happened = new Set(
    deriveStartSteps({
      values: null,
      journeyStatus: null,
      waysIn: facts?.waysIn ?? null,
      toolsInstalled: facts?.toolsInstalled ?? null,
      projectsCount: facts?.projectsCount ?? null,
      spacesCount: facts?.spacesCount ?? null,
      agentsConnected: facts?.agentsConnected ?? null,
    })
      .filter((s) => s.done)
      .map((s) => s.id)
  );
  const count = {
    tools: facts?.toolsInstalled,
    projects: facts?.projectsCount,
    ai: facts?.agentsConnected,
    access: facts?.waysIn,
  };
  return OWNER_STEP_IDS.map((id): SetupStep => {
    if (settled.has(`start:${id}`)) {
      return { id, state: happened.has(`start:${id}`) ? "done" : "later" };
    }
    return { id, state: (count[id] ?? null) === null ? "failed" : "open" };
  });
}

/** A person's own steps; one with nothing to do on this pod is left out. */
export function personalSteps(setup: MemberSetup): SetupStep[] {
  return setup.steps
    .filter((s) => !s.nothingToDo)
    .map((s) => ({
      id: s.id,
      state: s.state === "skipped" ? "later" : s.state,
    }));
}

const isSettled = (s: SetupStep) => s.state === "done" || s.state === "later";

export function setupView(input: {
  audience: SetupAudience;
  personal: MemberSetup;
  /** The card drew a step to do since this page opened. */
  seen: boolean;
  /** The steps set aside since this page opened: the pod may stop listing them. */
  setAside?: readonly SetupStepId[];
}): SetupView {
  const { audience, seen } = input;
  const finished = (record: boolean, steps: SetupStep[] = []): SetupView => {
    const done = new Set(
      steps.filter((s) => s.state === "done").map((s) => s.id)
    );
    const later = [
      ...steps.filter((s) => s.state === "later").map((s) => s.id),
      ...(input.setAside ?? []).filter((id) => !done.has(id)),
    ];
    return { kind: "finished", record, later: [...new Set(later)] };
  };
  switch (audience.who) {
    case "failed":
      return { kind: "failed" };
    case "pending":
      return { kind: audience.expected ? "loading" : "none" };
    case "none":
      // The last "Later" finished the journey under the person's eyes.
      return seen ? finished(false) : { kind: "none" };
    case "owner": {
      const steps = ownerSteps(audience.state);
      return steps.every(isSettled) ? finished(true, steps) : stepsView(steps);
    }
    case "admin":
    case "member": {
      const steps = personalSteps(input.personal);
      if (steps.every(isSettled)) {
        // Someone set up long ago is told nothing.
        return seen ? finished(false, steps) : { kind: "none" };
      }
      // A step being checked or that failed never opens the card by itself:
      // it would greet someone who has nothing left to do.
      return seen || steps.some((s) => s.state === "open")
        ? stepsView(steps)
        : { kind: "none" };
    }
  }
}

function stepsView(steps: SetupStep[]): SetupView {
  const current =
    steps.find((s) => s.state === "open") ??
    steps.find((s) => s.state === "failed");
  return {
    kind: "steps",
    steps,
    current: current?.id ?? null,
    settled: steps.filter(isSettled).length,
  };
}

/**
 * The card already invites the owner to start from a ready-made space (or will
 * in a moment): "No project yet" under it would be a second invitation.
 */
export function invitesToASpace(view: SetupView, role: ConsoleRole): boolean {
  if (role !== "admin") return false;
  if (view.kind === "loading") return true;
  return (
    view.kind === "steps" &&
    view.steps.some(
      (s) => s.id === "intent" || (s.id === "projects" && s.state !== "done")
    )
  );
}

/** The card already offers "Connect your AI" (or will in a moment). */
export function invitesToConnectAI(view: SetupView): boolean {
  if (view.kind === "loading") return true;
  if (view.kind === "finished") return view.later.includes("ai");
  return (
    view.kind === "steps" &&
    view.steps.some(
      (s) => s.id === "ai" && (s.state === "open" || s.state === "later")
    )
  );
}
