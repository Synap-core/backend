/**
 * The "Get set up" card's rule. Each row rules out a wrong outcome: a card for
 * someone who finished long ago, a failed read shown as "all done", a step left
 * for later ticked as done, a kept copy drawn as the pod's answer.
 */
import { describe, expect, it } from "vitest";
import type { StartState } from "../../start/_lib/start-model";
import {
  memberSetupSteps,
  PERSONAL_STEP_IDS,
  type MemberSetupFacts,
} from "../../welcome/_lib/welcome-model";
import {
  invitesToASpace,
  ownerSteps,
  setupAudience,
  setupView,
  type SetupView,
  type StartRead,
} from "./setup-model";

const FACTS = {
  toolsInstalled: 0,
  projectsCount: 0,
  spacesCount: 0,
  agentsConnected: 0,
  waysIn: 1,
};
const start = (over: Partial<StartState> = {}): StartState => ({
  due: true,
  journey: { status: "active" },
  next: "start:tools",
  steps: [{ id: "start:intent", done: true }],
  facts: FACTS,
  cloud: null,
  ...over,
});
const answered = (data: StartState): StartRead => ({
  data,
  answered: true,
  isError: false,
});
const audience = (
  read: StartRead,
  over: Partial<Parameters<typeof setupAudience>[0]> = {}
) =>
  setupAudience({
    role: "admin",
    podRole: "owner",
    expected: false,
    read,
    ...over,
  });

const read = <T>(data: T) => ({ state: "read" as const, data });
const facts = (over: Partial<MemberSetupFacts> = {}): MemberSetupFacts => ({
  accounts: read({ kind: "read" as const, offered: [] }),
  apps: read({ offered: 0, connected: 0 }),
  ai: read({ connected: 1 }),
  access: read({ passkeys: 1 }),
  ...over,
});
const nothing = memberSetupSteps(facts(), { ids: [] });
const ownerView = (state: StartState, seen = false) =>
  setupView({ audience: audience(answered(state)), personal: nothing, seen });
const states = (view: SetupView) =>
  view.kind === "steps" ? view.steps.map((s) => `${s.id}:${s.state}`) : view;

describe("whose setup", () => {
  it("a due journey is the owner's; a finished or dismissed one is nobody's", () => {
    expect(audience(answered(start())).who).toBe("owner");
    for (const status of ["completed", "dismissed"]) {
      const over = answered(start({ due: false, journey: { status } }));
      expect(audience(over).who).toBe("none");
      expect(audience(over, { podRole: "admin" }).who).toBe("none");
    }
  });

  it("a pod that already had spaces: nothing for its owner, the personal steps for an admin who joined", () => {
    const settled = answered(start({ due: false, journey: null }));
    expect(audience(settled).who).toBe("none");
    expect(audience(settled, { podRole: "admin" }).who).toBe("admin");
  });

  it("a member is never read from the start journey", () => {
    const none = { data: undefined, answered: false, isError: false };
    expect(audience(none, { role: "member", podRole: null }).who).toBe(
      "member"
    );
    // Viewing as a member is not being one: no steps offered.
    for (const podRole of ["owner", "admin"] as const) {
      expect(audience(none, { role: "member", podRole }).who).toBe("none");
    }
  });

  it("a copy kept from before holds the place, and draws no step", () => {
    const kept = { data: start(), answered: false, isError: false };
    expect(audience(kept)).toEqual({ who: "pending", expected: true });
  });

  it("while the pod is asked, the place is kept only when setup is known to be under way", () => {
    const asking = { data: undefined, answered: false, isError: false };
    expect(audience(asking)).toEqual({ who: "pending", expected: false });
    expect(audience(asking, { expected: true })).toEqual({
      who: "pending",
      expected: true,
    });
  });

  it("a failed read says so; over a copy that says setup is over, nothing", () => {
    const failed = { data: undefined, answered: true, isError: true };
    expect(audience(failed).who).toBe("failed");
    const over = start({ due: false, journey: { status: "completed" } });
    expect(audience({ ...failed, data: over }).who).toBe("none");
  });
});

describe("the owner's steps", () => {
  it("lists tools, a space, AI and access; the trusted apps are not asked", () => {
    expect(states(ownerView(start()))).toEqual([
      "tools:open",
      "projects:open",
      "ai:open",
      "access:open",
    ]);
  });

  it("tells a step that happened from one left for later", () => {
    const steps = ownerSteps(
      start({
        steps: [
          { id: "start:tools", done: true },
          { id: "start:projects", done: true },
          { id: "start:ai", done: true },
        ],
        // A template brought a space and no project.
        facts: { ...FACTS, toolsInstalled: 2, spacesCount: 1 },
      })
    );
    expect(steps.map((s) => s.state)).toEqual([
      "done",
      "done",
      "later",
      "open",
    ]);
  });

  it("a count the pod could not make is said, never done nor plain open", () => {
    const view = ownerView(start({ facts: { ...FACTS, waysIn: null } }));
    expect(states(view)).toContain("access:failed");
  });

  it("the first question stands alone until it is answered", () => {
    expect(states(ownerView(start({ next: "start:intent" })))).toEqual([
      "intent:open",
    ]);
  });

  it("everything settled: the closing line, and the pod is still to be told", () => {
    const all = (["tools", "projects", "ai", "access"] as const).map((id) => ({
      id: `start:${id}` as const,
      done: true,
    }));
    expect(ownerView(start({ next: "start:done", steps: all }))).toEqual({
      kind: "finished",
      record: true,
      later: ["tools", "projects", "ai", "access"],
    });
  });
});

describe("a person's own steps", () => {
  const view = (
    f: MemberSetupFacts,
    seen = false,
    ids?: typeof PERSONAL_STEP_IDS
  ) =>
    setupView({
      audience: { who: ids ? "admin" : "member" },
      personal: memberSetupSteps(f, { ids }),
      seen,
    });
  const noAi = { ai: read({ connected: 0 }) };

  it("draws what is open, without the steps this pod has nothing for", () => {
    expect(states(view(facts(noAi)))).toEqual(["ai:open", "access:done"]);
  });

  it("an admin's list is the AI and the access, whatever the pod offers", () => {
    const f = facts({ ...noAi, apps: read({ offered: 3, connected: 0 }) });
    expect(states(view(f, false, PERSONAL_STEP_IDS))).toEqual([
      "ai:open",
      "access:done",
    ]);
  });

  it("someone set up long ago, or who set it all aside, sees nothing", () => {
    expect(view(facts())).toEqual({ kind: "none" });
    expect(view(facts({ ...noAi, skipped: new Set(["ai" as const]) }))).toEqual(
      { kind: "none" }
    );
  });

  it("a last step settled under their eyes gets the closing line", () => {
    expect(view(facts(), true)).toEqual({
      kind: "finished",
      record: false,
      later: [],
    });
  });

  it("a failed read alone opens no card, and is never the closing line", () => {
    const f = facts({ access: { state: "failed" } });
    expect(view(f)).toEqual({ kind: "none" });
    expect(states(view(f, true))).toContain("access:failed");
  });
});

describe("one invitation to a ready-made space, not two", () => {
  it("while the card offers one, and only for the owner's list", () => {
    expect(invitesToASpace(ownerView(start()), "admin")).toBe(true);
    expect(invitesToASpace({ kind: "none" }, "admin")).toBe(false);
    expect(invitesToASpace({ kind: "loading" }, "member")).toBe(false);
  });
});
