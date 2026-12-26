/**
 * The guided install's model (design b6e873ea; S2 after the founder's dogfood
 * of 13 Dec 2026): the steps a package needs (typically Add → Ready), what
 * each folds into, the ONE review list, Add's one filled button, the setup
 * need read off the pod's typed refusal, and the truth Ready says about a
 * tool's connection.
 */
import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { en, fr } from "./install-copy";
import {
  addActionOf,
  cardStateOf,
  connectPlanOf,
  firstRunArgs,
  firstSessionOf,
  firstStep,
  installedCardOf,
  installSteps,
  installTruthOf,
  nextStep,
  reviewHeadline,
  reviewLines,
  setupNeedFromPreview,
  setupNeedOf,
  tryAnswerOf,
  updateSteps,
  wayLines,
  wayName,
  whereLine,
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

  it("is the folded answer of Add", () => {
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

  it("names what needs the person's own account, and says the rest is added without it", () => {
    const line = (needsAccounts?: string[]) =>
      reviewLines(t, githubPreview({ needsAccounts })).find(
        (l) => l.key === "accounts"
      );
    expect(line(["Apify", "Unipile"])).toMatchObject({
      tone: "stale",
      text: "Needs your own account: Apify, Unipile. Without them, the rest is added and you can set them up later.",
    });
    expect(line(["Apify"])!.text).toContain("Without it,");
    expect(line([])).toBeUndefined();
    expect(line()).toBeUndefined();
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
    at: "add",
    need: "optional",
    spaceName: null,
    setup: false,
    headline: "Adds the tool GitHub with 9 actions",
    ...over,
  };
}

describe("installSteps — derived from the package, one at a time", () => {
  it("is Add then Ready for a pod-wide tool: no What, no Review, no Where", () => {
    expect(firstStep("optional")).toBe("add");
    expect(nextStep("add")).toBe("ready");
    const steps = installSteps(t, facts({ at: "add" }));
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["add", "current"],
      ["ready", "upcoming"],
    ]);
  });

  it("says a declared Where as one line of Add's review list, with Change", () => {
    expect(whereLine(t, "optional", null)).toEqual({
      text: "Applies to: The whole pod",
      canChange: true,
    });
    expect(whereLine(t, "optional", "Sales")).toEqual({
      text: "Applies to: Sales",
      canChange: true,
    });
    expect(whereLine(t, "creates", null)).toEqual({
      text: "Creates its own space",
      canChange: false,
    });
    expect(
      installSteps(t, facts({ need: "creates" })).map((s) => s.key)
    ).toEqual(["add", "ready"]);
  });

  it("asks Where first, as a step, only when the package needs a space", () => {
    expect(whereLine(t, "required", null)).toBeNull();
    expect(firstStep("required")).toBe("where");
    expect(nextStep("where")).toBe("add");
    const steps = installSteps(t, facts({ at: "where", need: "required" }));
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["where", "current"],
      ["add", "upcoming"],
      ["ready", "upcoming"],
    ]);
    expect(steps[0]!.answer).toBeNull();
    const after = installSteps(
      t,
      facts({ at: "add", need: "required", spaceName: "Sales" })
    );
    expect(after[0]).toMatchObject({
      key: "where",
      state: "done",
      answer: "Sales",
      canChange: true,
    });
  });

  it("puts Where on the rail while the person reopened it from the list", () => {
    expect(installSteps(t, facts({ at: "where" })).map((s) => s.key)).toEqual([
      "where",
      "add",
      "ready",
    ]);
  });

  it("shows only the name of a step not reached", () => {
    const steps = installSteps(t, facts({ at: "add" }));
    expect(steps.filter((s) => s.state === "current")).toHaveLength(1);
    expect(steps[1]!.state).toBe("upcoming");
    expect(steps[1]!.answer).toBeNull();
  });

  it("inserts the setup step only when one is needed, before Add", () => {
    expect(installSteps(t, facts({})).map((s) => s.key)).not.toContain("setup");
    expect(firstStep("optional", { setup: true })).toBe("setup");
    expect(firstStep("required", { setup: true })).toBe("where");
    expect(nextStep("where", { setup: true })).toBe("setup");
    expect(nextStep("setup", { setup: true })).toBe("add");
    const steps = installSteps(t, facts({ at: "setup", setup: true }));
    expect(steps.map((s) => s.key)).toEqual(["setup", "add", "ready"]);
    expect(steps[0]!.state).toBe("attention");
  });

  it("folds Add into what it added, and closes every door once added", () => {
    const steps = installSteps(
      t,
      facts({ at: "ready", need: "required", spaceName: "Sales" })
    );
    expect(steps.map((s) => s.state)).toEqual(["done", "done", "current"]);
    expect(steps[0]!.answer).toBe("Sales");
    expect(steps[1]!.answer).toBe("Adds the tool GitHub with 9 actions");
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

  it("does not draw What's new when there is none", () => {
    const steps = updateSteps(t, {
      at: "reviewUpdate",
      from: null,
      to: null,
      news: false,
    });
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["reviewUpdate", "current"],
      ["updated", "upcoming"],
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

describe("the tool's card on this page", () => {
  const cards = [
    {
      id: "c-1",
      key: "github",
      name: "GitHub",
      connection: {
        required: true,
        kind: "provider",
        provider: "github",
        state: "expired",
      },
    },
    { id: null, key: "gmail", name: "Gmail" },
  ];

  it("finds the installed card to open, by key", () => {
    expect(installedCardOf(cards, "github")?.id).toBe("c-1");
    expect(installedCardOf(cards, "gmail")).toBeNull();
    expect(installedCardOf(cards, null)).toBeNull();
  });

  it("hands the card's word on the account to the connect (expired is only the card's)", () => {
    expect(cardStateOf(cards, "github")).toBe("expired");
    expect(cardStateOf(cards, "github", "github")).toBe("expired");
    // Another provider's connect never reads this card.
    expect(cardStateOf(cards, "github", "google")).toBeNull();
    expect(cardStateOf(cards, "gmail")).toBeNull();
    expect(cardStateOf(undefined, "github")).toBeNull();
  });
});

describe("installTruthOf — Ready never says it works unless it can", () => {
  const truth = (
    connection: Parameters<typeof installTruthOf>[1]["connection"],
    client: string | null,
    over: {
      startFailed?: boolean;
      canTry?: boolean;
      viewerIsPodAdmin?: boolean;
    } = {}
  ) =>
    installTruthOf(t, {
      connection,
      client,
      name: "GitHub",
      service: "GitHub",
      canTry: true,
      ...over,
    });
  const MISSING = { required: true, state: "missing" } as const;

  it("not connected: says so, and the connect section's Connect is the move", () => {
    expect(truth(MISSING, "not_connected")).toEqual({
      status: "not_connected",
      tone: "stale",
      headline: "Installed · not connected yet",
      why: "Connect your GitHub account so its actions can run.",
      primary: "connect",
    });
    // The live view still loading: the install result decides.
    expect(truth(MISSING, "loading")).toMatchObject({
      status: "not_connected",
      primary: "connect",
    });
    // A key, set on the tool's page: Open is the move.
    expect(truth(MISSING, null)).toMatchObject({
      status: "not_connected",
      primary: "open",
    });
  });

  it("connecting: waits for the service, with nothing filled", () => {
    expect(truth(MISSING, "waiting")).toMatchObject({
      status: "waiting",
      headline: "Waiting for GitHub…",
      primary: null,
    });
  });

  it("connected: ready, with Try it; a connect just made flips it", () => {
    expect(truth({ required: true, state: "connected" }, null)).toEqual({
      status: "ready",
      tone: "healthy",
      headline: "GitHub is ready",
      why: null,
      primary: "try",
    });
    expect(truth(MISSING, "connected")).toMatchObject({
      status: "ready",
      primary: "try",
    });
    const CONNECTED = { required: true, state: "connected" } as const;
    expect(truth(CONNECTED, null, { canTry: false }).primary).toBe("open");
  });

  it("needs re-auth: says so, and Reconnect is the move", () => {
    const EXPIRED = { required: true, state: "expired" } as const;
    expect(truth(EXPIRED, "loading")).toMatchObject({
      status: "reconnect",
      headline: "Needs you to reconnect",
    });
    expect(truth(MISSING, "reconnect")).toMatchObject({
      status: "reconnect",
      tone: "down",
      primary: "reconnect",
    });
  });

  it("connect failed: says it did not go through, and Connect again", () => {
    const failed = truth(MISSING, "not_connected", { startFailed: true });
    expect(failed).toMatchObject({
      status: "connect_failed",
      tone: "down",
      headline: "Connecting GitHub didn't go through",
      primary: "connect",
    });
  });

  it("could not check: never works, Try again", () => {
    for (const [connection, client] of [
      [{ required: true, state: "unverified" }, null],
      [{ required: true, state: "unverified" }, "loading"],
      [MISSING, "failed"],
      // The pod reported nothing (an older pod): nothing is claimed.
      [null, null],
    ] as const) {
      expect(truth(connection, client)).toMatchObject({
        status: "unchecked",
        headline: "Could not check the connection",
        primary: "retry",
      });
    }
  });

  it("this pod cannot offer it: says so, opens the tool", () => {
    const UNAVAILABLE = { required: true, state: "unavailable" } as const;
    expect(truth(UNAVAILABLE, null)).toMatchObject({
      status: "unavailable",
      tone: "down",
      primary: "open",
    });
    expect(truth(MISSING, "no_broker").status).toBe("unavailable");
  });

  it("the connection service does not offer it: says who does what", () => {
    expect(truth(MISSING, "not_offered")).toEqual({
      status: "unavailable",
      tone: "down",
      headline:
        "Installed · GitHub isn't set up on this pod's connection service yet",
      why: "Ask a pod admin to add it.",
      primary: "open",
    });
    expect(truth(MISSING, "not_offered", { viewerIsPodAdmin: true }).why).toBe(
      "Add the GitHub integration to this pod's connection service (Nango), then come back."
    );
    // No connection service at all is another fact, said its own way.
    expect(truth(MISSING, "no_broker").why).toBeNull();
  });

  it("no connection needed: ready", () => {
    expect(truth({ required: false, state: null }, null)).toMatchObject({
      status: "ready",
      headline: "GitHub is ready",
    });
  });

  it("speaks French", () => {
    const fr_ = createT("fr", { en, fr });
    expect(
      installTruthOf(fr_, {
        connection: MISSING,
        client: "not_connected",
        name: "GitHub",
        service: "GitHub",
        canTry: true,
      }).headline
    ).toBe("Installé · pas encore connecté");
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

describe("connect first, install last (S2), inline in Add", () => {
  it("one filled button: Connect while it can be connected and is not", () => {
    expect(addActionOf("not_connected")).toEqual({
      install: "quiet",
      label: "addWithout",
    });
    expect(addActionOf("reconnect")).toEqual({
      install: "quiet",
      label: "addWithout",
    });
    expect(addActionOf("connected")).toEqual({
      install: "primary",
      label: "add",
    });
    // No way to connect: Install is the move.
    expect(addActionOf(null)).toEqual({ install: "primary", label: "add" });
  });

  it("nothing filled while a sign-in or the account's read is in flight", () => {
    expect(addActionOf("waiting").install).toBe("quiet");
    expect(addActionOf("loading").install).toBe("quiet");
  });

  it("nothing to connect here: adding is the move, said truthfully", () => {
    const views = ["no_broker", "not_offered", "failed", "pending_install"];
    for (const view of views) {
      expect(addActionOf(view)).toEqual({
        install: "primary",
        label: "addWithout",
      });
    }
  });

  it("connecting is never a step of its own", () => {
    expect(installSteps(t, facts({})).map((s) => s.key)).toEqual([
      "add",
      "ready",
    ]);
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
