import { describe, it, expect } from "vitest";
import {
  buildGetStartedPrompt,
  completedStartPrefix,
  deriveStartSteps,
  nextStartStep,
  resolveKindView,
  START_STEP_IDS,
  type StartFacts,
} from "./start.js";
import { UIPreferencesSchema } from "../preferences/schemas.js";

const T = "2026-10-28T10:00:00.000Z";

const base: StartFacts = {
  values: null,
  waysIn: 0,
  toolsInstalled: 0,
  projectsCount: 0,
  spacesCount: 0,
  agentsConnected: 0,
  journeyStatus: null,
};
const f = (o: Partial<StartFacts>): StartFacts => ({ ...base, ...o });
const done = (facts: StartFacts) =>
  deriveStartSteps(facts)
    .filter((s) => s.done)
    .map((s) => s.id);

const intent = { slug: "sales", source: "here" as const, at: T };
const past = { at: T };

describe("deriveStartSteps (§2.2 table)", () => {
  it("pod admin's journey is intent, tools, projects, apps, ai, access, done (founder plan, 22 Dec 2026: security last)", () => {
    expect([...START_STEP_IDS]).toEqual([
      "start:intent",
      "start:tools",
      "start:projects",
      "start:apps",
      "start:ai",
      "start:access",
      "start:done",
    ]);
  });

  it("1. empty facts: nothing done, next is intent", () => {
    const s = deriveStartSteps(base);
    expect(s.map((x) => x.id)).toEqual([...START_STEP_IDS]);
    expect(done(base)).toEqual([]);
    expect(nextStartStep(s)).toBe("start:intent");
  });

  it("2. intent set marks intent only; next is tools", () => {
    const facts = f({ values: { v: 1, intent } });
    expect(done(facts)).toEqual(["start:intent"]);
    expect(nextStartStep(deriveStartSteps(facts))).toBe("start:tools");
  });

  it("3. tools: an installed tool marks it, with nothing recorded; going past it marks it too", () => {
    expect(done(f({ toolsInstalled: 1 }))).toContain("start:tools");
    expect(done(f({ values: { v: 1, tools: past } }))).toContain("start:tools");
    expect(done(f({ toolsInstalled: 0 }))).not.toContain("start:tools");
  });

  it("4. projects: an owned project marks it; going past it marks it too", () => {
    expect(done(f({ projectsCount: 2 }))).toContain("start:projects");
    expect(done(f({ values: { v: 1, projects: past } }))).toContain(
      "start:projects"
    );
    expect(done(f({ projectsCount: 0 }))).not.toContain("start:projects");
  });

  it("4b. projects: a space alone marks it (a ready-made one may bring no project); a failed count never does", () => {
    expect(done(f({ spacesCount: 1 }))).toEqual(["start:projects"]);
    expect(done(f({ spacesCount: 0 }))).toEqual([]);
    expect(done(f({ spacesCount: null }))).toEqual([]);
  });

  it("5. a failed read (null) NEVER marks tools or projects done; an empty one (0) is another fact", () => {
    const failed = f({ toolsInstalled: null, projectsCount: null });
    expect(done(failed)).not.toContain("start:tools");
    expect(done(failed)).not.toContain("start:projects");
    // null differs from 0 only in what the page may say; both leave it open.
    expect(done(f({ toolsInstalled: 0, projectsCount: 0 }))).toEqual([]);
    // ...but going past the step still counts when the read failed.
    expect(
      done(f({ toolsInstalled: null, values: { v: 1, tools: past } }))
    ).toContain("start:tools");
  });

  it("6. apps: only going past it marks it; no fact does", () => {
    expect(
      done(f({ toolsInstalled: 9, projectsCount: 9, waysIn: 9 }))
    ).not.toContain("start:apps");
    expect(done(f({ values: { v: 1, apps: past } }))).toContain("start:apps");
  });

  it("6b. ai: going past it marks it; a connected AI marks it with nothing recorded", () => {
    expect(done(f({ values: { v: 1, ai: past } }))).toContain("start:ai");
    expect(done(f({ agentsConnected: 1 }))).toContain("start:ai");
    expect(done(f({ agentsConnected: 0 }))).not.toContain("start:ai");
  });

  it("6c. ai: a failed read (null) NEVER marks it done; going past it still counts", () => {
    expect(done(f({ agentsConnected: null }))).not.toContain("start:ai");
    expect(
      done(f({ agentsConnected: null, values: { v: 1, ai: past } }))
    ).toContain("start:ai");
  });

  it("6d. ai sits between apps and access: next after apps is ai, next after ai is access", () => {
    const upToApps = f({
      values: { v: 1, intent, tools: past, projects: past, apps: past },
      waysIn: 1,
    });
    expect(nextStartStep(deriveStartSteps(upToApps))).toBe("start:ai");
    const upToAi = f({
      values: {
        v: 1,
        intent,
        tools: past,
        projects: past,
        apps: past,
        ai: past,
      },
      waysIn: 1,
    });
    expect(nextStartStep(deriveStartSteps(upToAi))).toBe("start:access");
  });

  it("7. access: one way in is not enough; two are, with nothing recorded; next after ai", () => {
    const one = f({ waysIn: 1 });
    expect(done(one)).not.toContain("start:access");
    expect(done(f({ waysIn: 2 }))).toContain("start:access");
    const upToAi = f({
      values: {
        v: 1,
        intent,
        tools: past,
        projects: past,
        apps: past,
        ai: past,
      },
      waysIn: 1,
    });
    expect(nextStartStep(deriveStartSteps(upToAi))).toBe("start:access");
  });

  it("8. access: going past it (Skip for now) marks it, whatever the count", () => {
    expect(done(f({ values: { v: 1, access: past }, waysIn: 0 }))).toContain(
      "start:access"
    );
  });

  it("9. access: a failed count (null) never marks it done", () => {
    expect(done(f({ waysIn: null }))).not.toContain("start:access");
  });

  it("10. access is last: with every step before it done, next is done", () => {
    const facts = f({
      values: {
        v: 1,
        intent,
        tools: past,
        projects: past,
        apps: past,
        ai: past,
        access: past,
      },
    });
    expect(done(facts)).toEqual([
      "start:intent",
      "start:tools",
      "start:projects",
      "start:apps",
      "start:ai",
      "start:access",
    ]);
    expect(nextStartStep(deriveStartSteps(facts))).toBe("start:done");
  });

  it("11. done follows the journey's status", () => {
    const all = f({
      values: {
        v: 1,
        intent,
        tools: past,
        projects: past,
        apps: past,
        ai: past,
        access: past,
      },
      journeyStatus: "completed",
    });
    expect(done(all)).toEqual([...START_STEP_IDS]);
    expect(nextStartStep(deriveStartSteps(all))).toBeNull();
  });

  it.each(["completed", "dismissed"])(
    "11b. a %s journey has every step done and no next, whatever values it holds",
    (journeyStatus) => {
      const facts = f({ values: { v: 1, intent }, journeyStatus });
      expect(done(facts)).toEqual([...START_STEP_IDS]);
      expect(nextStartStep(deriveStartSteps(facts))).toBeNull();
    }
  );

  it("11c. an active journey with nothing done still starts at intent", () => {
    const facts = f({ journeyStatus: "active" });
    expect(done(facts)).toEqual([]);
    expect(nextStartStep(deriveStartSteps(facts))).toBe("start:intent");
  });

  it("12. a journey stored by the old model (defaults, intent, access) resolves from facts: next is tools, no unknown id leaks", () => {
    const legacy = f({
      values: { v: 1, intent, access: past, defaults: past },
      waysIn: 0,
    });
    const steps = deriveStartSteps(legacy);
    expect(steps.map((x) => x.id)).not.toContain("start:defaults" as never);
    expect(nextStartStep(steps)).toBe("start:tools");
    // The old model's `completedActionIds` is never an input: only facts are.
    expect(completedStartPrefix(steps)).toEqual(["start:intent"]);
  });

  it("completedStartPrefix stops at the first gap", () => {
    const steps = deriveStartSteps(
      f({ values: { v: 1, intent, apps: past }, waysIn: 1 })
    );
    expect(completedStartPrefix(steps)).toEqual(["start:intent"]);
  });
});

describe("resolveKindView (pref, then space default, then template first)", () => {
  const templateViews = [
    { slug: "deal-pipeline", type: "kanban" },
    { slug: "deals-table", type: "table" },
  ];
  const pref = {
    view: "deals-table",
    type: "table",
    at: T,
    source: "settings" as const,
  };

  it("pref wins", () => {
    expect(
      resolveKindView({ pref, templateViews, spaceDefault: "deal-pipeline" })
    ).toEqual({ view: "deals-table", type: "table", from: "pref" });
  });
  it("space default beats template first", () => {
    expect(
      resolveKindView({
        pref: null,
        templateViews,
        spaceDefault: "deals-table",
      })
    ).toMatchObject({ view: "deals-table", from: "space-default" });
  });
  it("template first is the last resort", () => {
    expect(
      resolveKindView({ pref: undefined, templateViews, spaceDefault: null })
    ).toMatchObject({ view: "deal-pipeline", from: "template-first" });
  });
  it("a stale pref falls through; no views gives null", () => {
    expect(
      resolveKindView({
        pref: { ...pref, view: "gone" },
        templateViews,
        spaceDefault: null,
      })
    ).toMatchObject({ from: "template-first" });
    expect(
      resolveKindView({ pref: null, templateViews: [], spaceDefault: null })
    ).toBeNull();
  });
});

describe("buildGetStartedPrompt", () => {
  it("returns the exact spec string", () => {
    expect(
      buildGetStartedPrompt({
        sessionTitle: "Your live deals",
        sessionId: "a1b2c3d4-0000-4000-8000-000000000000",
      })
    ).toBe(
      'Use Synap. Get started with Synap: open my session "Your live deals" (a1b2c3d4) and do its first step. Ask me before you keep anything.'
    );
  });
});

describe("UIPreferencesSchema", () => {
  it("keeps kindViews (a zod object strips unknown keys)", () => {
    const kindViews = {
      deal: {
        view: "deal-pipeline",
        type: "kanban",
        at: T,
        source: "onboarding",
      },
    };
    expect(UIPreferencesSchema.parse({ kindViews })?.kindViews).toEqual(
      kindViews
    );
  });
});
