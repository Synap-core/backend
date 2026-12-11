/**
 * The guided install's model (design b6e873ea, slice S1): the steps a
 * package needs, what each folds into, the ONE review list, the setup need
 * read off the pod's typed refusal, and Ready's first door.
 */
import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { en, fr } from "./install-copy";
import {
  connectPlanOf,
  firstRunArgs,
  firstSessionOf,
  installSteps,
  nextStep,
  readyNextOf,
  reviewHeadline,
  reviewLines,
  setupNeedFromPreview,
  setupNeedOf,
  tryAnswerOf,
  updateSteps,
  wayLines,
  wayName,
  type ConnectWay,
  type FlowFacts,
} from "./install-flow-model";
import type { MarketPreflight, PreflightReport } from "./types";

const t = createT("en", { en, fr });

const NO_RISKS = {
  code: [],
  networkHosts: [],
  connectors: [],
  connections: [],
} as MarketPreflight["risks"];

const GITHUB_VERBS = [
  "github_pr_get",
  "github_pr_list",
  "github_pr_files",
  "github_issue_get",
  "github_issue_list",
  "github_repo_get",
  "github_commit_get",
  "github_check_pr_merged",
  "github_job_log_tail",
];

/** The preview the pod gives for `github` (backend#1816: one tool + its actions). */
function githubPreview(
  over: Partial<MarketPreflight> = {}
): Pick<MarketPreflight, "blockers" | "report" | "adds" | "risks" | "notices"> {
  return {
    blockers: [],
    report: null,
    adds: [
      { kind: "capability", names: ["GitHub"] },
      { kind: "verb", names: GITHUB_VERBS },
    ],
    risks: NO_RISKS,
    notices: ["Connect GitHub after install: it is not connected yet."],
    ...over,
  };
}

function report(over: Partial<PreflightReport> = {}): PreflightReport {
  return {
    ok: true,
    validationErrors: [],
    profiles: {
      create: ["deal", "pipeline_stage"],
      reused: ["contact"],
      conflicts: [],
      deferred: [],
      scopeConflicts: [],
    },
    entityLinks: { unresolved: [] },
    views: { wouldOrphan: [] },
    ...over,
  } as unknown as PreflightReport;
}

describe("reviewLines — the ONE review list", () => {
  it("says a capability as ONE tool with its actions, never three tools", () => {
    const lines = reviewLines(t, githubPreview());
    const adds = lines.filter((l) => l.key.startsWith("adds:"));
    expect(adds).toHaveLength(1);
    expect(adds[0]!.text).toBe("Adds the tool GitHub with 9 actions");
    const all = lines.map((l) => l.text).join("\n");
    expect(all).not.toMatch(/\b\d+ tools?\b/);
  });

  it("names each action in words behind the line, never by its id", () => {
    const [line] = reviewLines(t, githubPreview());
    expect(line!.items).toHaveLength(9);
    for (const item of line!.items) expect(item).not.toMatch(/_/);
  });

  it("is the folded answer of What you get", () => {
    expect(reviewHeadline(reviewLines(t, githubPreview()))).toBe(
      "Adds the tool GitHub with 9 actions"
    );
  });

  it("holds what stops it, what it adds, what it reaches and what to know, in that order", () => {
    const lines = reviewLines(
      t,
      githubPreview({
        blockers: ["Your plan does not include this package."],
        risks: { ...NO_RISKS, networkHosts: ["api.github.com"] },
      }),
      { dependencies: ["git-helpers"] }
    );
    expect(lines.map((l) => l.key)).toEqual([
      "blocker:0",
      "adds:capability",
      "dependencies",
      "reach:0",
      "notice:0",
    ]);
    expect(lines[0]!.tone).toBe("down");
    expect(lines[2]!.text).toBe("Also adds what it needs: git-helpers");
    expect(lines[4]!.tone).toBe("stale");
  });

  it("says a tool with no actions without a count", () => {
    const [line] = reviewLines(
      t,
      githubPreview({ adds: [{ kind: "capability", names: ["Weather"] }] })
    );
    expect(line!.text).toBe("Adds the tool Weather");
  });

  it("counts any other part with its own noun", () => {
    const lines = reviewLines(
      t,
      githubPreview({
        adds: [{ kind: "automation", names: ["Daily digest", "Weekly"] }],
      })
    );
    expect(lines[0]!.text).toBe("Adds 2 automations");
    expect(lines[0]!.items).toEqual(["Daily digest", "Weekly"]);
  });

  it("says a space template's kinds in the same list, conflicts first in tone", () => {
    const lines = reviewLines(
      t,
      githubPreview({
        adds: [],
        notices: [],
        report: report({
          profiles: {
            create: ["deal", "pipeline_stage"],
            reused: ["contact"],
            conflicts: [
              { slug: "invoice", declaredKind: "kind", existingKind: "role" },
            ],
            deferred: [],
            scopeConflicts: [],
          } as unknown as PreflightReport["profiles"],
        }),
      })
    );
    const byKey = Object.fromEntries(lines.map((l) => [l.key, l]));
    expect(byKey["report:create"]!.text).toBe("Creates 2 kinds");
    expect(byKey["report:create"]!.items).not.toContain("pipeline_stage");
    expect(byKey["report:reused"]!.text).toBe("Reuses 1 kind you already have");
    expect(byKey["report:conflicts"]!.tone).toBe("down");
    expect(byKey["report:conflicts"]!.text).toBe(
      "1 kind conflicts and would be skipped"
    );
    expect(reviewHeadline(lines)).toBe("Creates 2 kinds");
  });

  it("speaks French with the vocabulary's nouns", () => {
    const fr_ = createT("fr", { en, fr });
    const [line] = reviewLines(fr_, githubPreview(), { locale: "fr" });
    expect(line!.text).toMatch(/^Ajoute l’outil GitHub avec 9 actions$/i);
  });
});

function facts(over: Partial<FlowFacts>): FlowFacts {
  return {
    at: "what",
    need: "optional",
    spaceName: null,
    setup: false,
    headline: "Adds the tool GitHub with 9 actions",
    ...over,
  };
}

describe("installSteps — derived from the package, one at a time", () => {
  it("skips Where to its declared answer for a pod-wide tool", () => {
    expect(nextStep("what", "optional")).toBe("review");
    const steps = installSteps(t, facts({ at: "review" }));
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["what", "done"],
      ["where", "done"],
      ["review", "current"],
      ["ready", "upcoming"],
    ]);
    const where = steps[1]!;
    expect(where.answer).toBe("The whole pod");
    expect(where.canChange).toBe(true);
    expect(steps[0]!.answer).toBe("Adds the tool GitHub with 9 actions");
  });

  it("folds a template's Where to the space it creates, with no Change", () => {
    expect(nextStep("what", "creates")).toBe("review");
    const where = installSteps(t, facts({ at: "review", need: "creates" }))[1]!;
    expect(where.answer).toBe("Creates its own space");
    expect(where.canChange).toBe(false);
  });

  it("asks Where when the package needs a space", () => {
    expect(nextStep("what", "required")).toBe("where");
    const steps = installSteps(t, facts({ at: "where", need: "required" }));
    expect(steps[1]!.state).toBe("current");
    expect(steps[1]!.answer).toBeNull();
  });

  it("shows only the name of a step not reached", () => {
    const steps = installSteps(t, facts({ at: "what" }));
    expect(steps.filter((s) => s.state === "current")).toHaveLength(1);
    for (const s of steps.slice(1)) {
      expect(s.state).toBe("upcoming");
      expect(s.answer).toBeNull();
    }
  });

  it("inserts the setup step only when the pod refused for a setup need", () => {
    expect(installSteps(t, facts({})).map((s) => s.key)).not.toContain("setup");
    const steps = installSteps(t, facts({ at: "setup", setup: true }));
    expect(steps.map((s) => s.key)).toEqual([
      "what",
      "where",
      "setup",
      "review",
      "ready",
    ]);
    expect(steps[2]!.state).toBe("attention");
  });

  it("closes every door once it is added", () => {
    const steps = installSteps(t, facts({ at: "ready", spaceName: "Sales" }));
    expect(steps.map((s) => s.state)).toEqual([
      "done",
      "done",
      "done",
      "current",
    ]);
    expect(steps[1]!.answer).toBe("Sales");
    expect(steps.some((s) => s.canChange)).toBe(false);
  });
});

describe("updateSteps — the update in the same frame", () => {
  it("folds What's new into the versions it moves between", () => {
    const steps = updateSteps(t, {
      at: "reviewUpdate",
      from: "1.3.0",
      to: "2.0.0",
    });
    expect(steps.map((s) => [s.key, s.state, s.answer])).toEqual([
      ["news", "done", "1.3.0 → 2.0.0"],
      ["reviewUpdate", "current", null],
      ["updated", "upcoming", null],
    ]);
  });

  it("says no version it does not have, and closes on Updated", () => {
    const steps = updateSteps(t, { at: "updated", from: null, to: "2.0.0" });
    expect(steps.map((s) => s.state)).toEqual(["done", "done", "current"]);
    expect(steps[0]!.answer).toBeNull();
    expect(steps[1]!.answer).toBe("Done");
  });
});

describe("setupNeedOf — the pod's typed refusal, never its message", () => {
  it("reads a missing field", () => {
    expect(
      setupNeedOf({
        data: { failureClass: "missing_field", missingFields: ["token"] },
      })
    ).toEqual({ kind: "fields", fields: ["token"] });
  });

  it("reads a missing account and its provider", () => {
    expect(
      setupNeedOf({
        data: {
          code: "PRECONDITION_FAILED",
          failureClass: "no_connection",
          missingFields: [],
          connection: { provider: "github", state: "missing" },
        },
      })
    ).toEqual({ kind: "connection", provider: "github" });
  });

  it("is null for any other failure, whatever its message says", () => {
    expect(setupNeedOf({ data: { code: "CONFLICT" } })).toBeNull();
    expect(
      setupNeedOf(new Error("No connection for github: connect it first"))
    ).toBeNull();
    expect(setupNeedOf(null)).toBeNull();
  });
});

describe("readyNextOf — Ready's first door for a tool just added", () => {
  const card = (connection?: object) => ({
    id: "c-1",
    key: "github",
    name: "GitHub",
    ...(connection ? { connection } : {}),
  });

  it("leads with Connect when its account is not connected yet", () => {
    expect(
      readyNextOf(
        [
          card({
            required: true,
            kind: "provider",
            provider: "github",
            state: "missing",
          }),
        ],
        "github"
      )
    ).toEqual({
      kind: "connect",
      id: "c-1",
      provider: "github",
      name: "GitHub",
    });
  });

  it("opens the tool when it is connected, needs nothing, or cannot be offered", () => {
    for (const connection of [
      {
        required: true,
        kind: "provider",
        provider: "github",
        state: "connected",
      },
      {
        required: true,
        kind: "provider",
        provider: "github",
        state: "unavailable",
      },
      {
        required: true,
        kind: "provider",
        provider: "github",
        state: "missing",
        unverified: { reason: "broker", message: "down" },
      },
      undefined,
    ]) {
      expect(readyNextOf([card(connection)], "github")?.kind).toBe("open");
    }
  });

  it("is null when the tool is not found", () => {
    expect(readyNextOf([card()], "gmail")).toBeNull();
    expect(readyNextOf([{ ...card(), id: null }], "github")).toBeNull();
    expect(readyNextOf([card()], null)).toBeNull();
  });
});

describe("firstSessionOf", () => {
  it("reads a template's declared first job", () => {
    expect(
      firstSessionOf({
        meta: {
          start: {
            firstSession: { title: "Your live deals", goal: "List them" },
          },
        },
      })
    ).toEqual({ title: "Your live deals", goal: "List them" });
  });

  it("is null when none is declared", () => {
    expect(firstSessionOf({ meta: { start: {} } })).toBeNull();
    expect(firstSessionOf(null)).toBeNull();
  });
});

const APP_WAY: ConnectWay = {
  key: "synap_app",
  label: "Synap's GitHub App",
  kind: "provider",
  provider: "github",
  acts: "bot",
  gives: ["events"],
  podWide: false,
  verbs: ["github_pr_get"],
};
const TOKEN_WAY: ConnectWay = {
  key: "token",
  label: null,
  kind: "vault",
  provider: null,
  acts: "person",
  gives: [],
  podWide: false,
  verbs: [],
};

describe("connect first, install last (S2)", () => {
  it("puts Connect before Review, after a setup the preview names", () => {
    expect(nextStep("what", "optional", { connect: true })).toBe("connect");
    expect(nextStep("connect", "optional", { connect: true })).toBe("review");
    expect(nextStep("what", "optional", { setup: true, connect: true })).toBe(
      "setup"
    );
    expect(nextStep("setup", "optional", { setup: true, connect: true })).toBe(
      "connect"
    );
    expect(nextStep("where", "required", { connect: true })).toBe("connect");
    const steps = installSteps(
      t,
      facts({
        at: "review",
        connect: true,
        connectAnswer: "Synap's GitHub App",
      })
    );
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["what", "done"],
      ["where", "done"],
      ["connect", "done"],
      ["review", "current"],
      ["ready", "upcoming"],
    ]);
    expect(steps[2]!.answer).toBe("Synap's GitHub App");
  });

  it("a tool with no account has no Connect step", () => {
    expect(installSteps(t, facts({})).map((s) => s.key)).not.toContain(
      "connect"
    );
  });

  it("offers the recommended way that signs in to a service, the rest behind a disclosure", () => {
    const plan = connectPlanOf({
      ways: [TOKEN_WAY, APP_WAY],
      recommended: "token",
      connected: false,
      connectedWay: null,
    });
    expect(plan?.way.key).toBe("synap_app");
    expect(plan?.others.map((w) => w.key)).toEqual(["token"]);
    expect(
      connectPlanOf({
        ways: [TOKEN_WAY],
        recommended: "token",
        connected: false,
        connectedWay: null,
      })
    ).toBeNull();
    expect(connectPlanOf(null)).toBeNull();
  });

  it("says each way as what it means for the person", () => {
    expect(wayName(t, APP_WAY, "GitHub")).toBe("Synap's GitHub App");
    expect(wayName(t, TOKEN_WAY, "GitHub")).toBe("A key");
    expect(wayLines(t, APP_WAY, "GitHub")).toEqual([
      "Acts as GitHub's app, not as you.",
      "Also tells your pod when something happens there.",
    ]);
    expect(wayLines(t, TOKEN_WAY, "GitHub")).toEqual([
      "Acts as you on GitHub.",
    ]);
  });

  it("reads the preview's setup need as a step before anything is tried", () => {
    expect(
      setupNeedFromPreview([
        { need: "not_offered", provider: "github", who: "admin" },
      ])
    ).toEqual({ kind: "connection", provider: "github" });
    expect(setupNeedFromPreview([])).toBeNull();
  });
});

describe("Try it (S2)", () => {
  it("builds the first run's arguments from its fixed ones and what the person typed", () => {
    const run = {
      verb: "github_pr_list",
      params: { state: "open" },
      ask: [{ name: "owner" }, { name: "repo" }],
    };
    expect(firstRunArgs(run, { owner: " Synap-core " })).toEqual({
      args: { state: "open", owner: "Synap-core" },
      missing: ["repo"],
    });
  });

  it("says what it read: a count and the first rows, named", () => {
    const a = tryAnswerOf({
      kind: "run",
      result: {
        count: 7,
        pullRequests: Array.from({ length: 7 }, (_, i) => ({
          number: i + 1,
          title: `PR ${i + 1}`,
        })),
      },
    });
    expect(a).toEqual({
      kind: "ran",
      count: 7,
      items: ["#1 PR 1", "#2 PR 2", "#3 PR 3", "#4 PR 4", "#5 PR 5"],
      raw: null,
    });
  });

  it("an answer with no list is shown as it came; a proposal and a refusal are their own", () => {
    const raw = tryAnswerOf({ kind: "run", result: { tag: "v1.2" } });
    expect(raw.kind === "ran" && raw.raw).toContain('"tag": "v1.2"');
    expect(tryAnswerOf({ kind: "proposed", proposalId: "p1" })).toEqual({
      kind: "proposed",
      proposalId: "p1",
    });
    expect(tryAnswerOf({ kind: "deny", reason: "Not allowed." })).toEqual({
      kind: "refused",
      message: "Not allowed.",
    });
  });
});
