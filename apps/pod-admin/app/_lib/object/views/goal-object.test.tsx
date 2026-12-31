/**
 * The goal page a goal link lands on: the REAL `GoalObject` over the shared
 * goal model, against a tRPC stub that answers the goal read. What it must
 * show is decided by `@synap-core/types/goal`; these tests pin that the page
 * draws it — Done when first, its count, every criterion — and that the
 * judge's verbs reach the judge only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
const PROJECT = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";

const h = vi.hoisted(() => ({
  goal: null as unknown,
  viewerId: "" as string,
  /** `lifecycle.statusOf` (links, rollup): its answer, or a failed read. */
  statusOf: undefined as unknown,
  statusOfError: null as unknown,
  /** `projects.get` include pillars. */
  pillars: [] as unknown,
  /** `renderers.status`: what the pod's bundle installs. */
  installed: [] as unknown[],
  cellAsked: [] as unknown[],
  /** `projects.outputs({ trackId })`: the goal's sessions' outputs. */
  outputs: [] as unknown[],
  outputsAsked: [] as unknown[],
  /** `focusSessions.list({ trackId, nextMove })`: the goal's sessions. */
  sessions: [] as unknown[],
  sessionsAsked: [] as unknown[],
  /** The address's query. */
  search: "",
  /** The goal's Home (`profiles.getEffectiveRenderers` by target): its look. */
  home: null as unknown,
  homeError: null as unknown,
  homeAsked: [] as unknown[],
  /** `tracks.moveState`: its last move, once it has one. */
  moveState: undefined as unknown,
  /** `tracks.criterionPlaybooks`: what can move an open criterion. */
  playbooks: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => {
  const query = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      isLoading: false,
      isSuccess: true,
      isError: false,
      error: null,
      refetch: () => undefined,
    }),
  });
  const mutation = {
    useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
  return {
    trpc: {
      useUtils: () => ({ client: {} }),
      tracks: {
        get: query(() => h.goal),
        acceptCriterion: mutation,
        setStatus: mutation,
        reopen: mutation,
        moveState: query(() => h.moveState),
        undoMove: mutation,
        rebuildWorkers: mutation,
        setLead: mutation,
        criterionPlaybooks: query(() => ({
          playbooks: h.playbooks,
          subjectId: null,
        })),
      },
      playbooks: { run: mutation },
      // The lead's word: no conversation is said here (`conversationId`
      // absent), so the block draws nothing and asks nothing.
      chat: { getMessages: query(() => undefined) },
      sendLine: { preview: query(() => undefined), send: mutation },
      entities: { create: mutation, attachFacet: mutation },
      users: { me: query(() => ({ id: h.viewerId })) },
      projects: {
        get: query(() => ({
          project: { id: PROJECT, name: "Synap", workspaceId: null },
          pillars: h.pillars,
        })),
        outputs: {
          useQuery: (input: unknown) => {
            h.outputsAsked.push(input);
            return {
              data: { items: h.outputs, nextCursor: null, truncated: false },
              isLoading: false,
              error: null,
              refetch: () => undefined,
            };
          },
        },
      },
      lifecycle: {
        statusOf: {
          useQuery: () => ({
            data: h.statusOfError ? undefined : h.statusOf,
            isLoading: false,
            error: h.statusOfError,
            refetch: () => undefined,
          }),
        },
      },
      renderers: {
        status: query(() => ({
          bundle: {
            slug: "synap-renderers",
            version: "1.0.0",
            setSha256: "abc",
            reactVersion: "19",
          },
          defaults: {},
          installed: h.installed,
        })),
      },
      profiles: {
        getEffectiveRenderers: {
          useQuery: (input: unknown) => {
            h.homeAsked.push(input);
            return {
              data: h.homeError
                ? undefined
                : {
                    attached: { "entity-detail": h.home, "entity-card": null },
                  },
              isLoading: false,
              error: h.homeError,
              refetch: () => undefined,
            };
          },
        },
      },
      workspaces: { list: query(() => []) },
      documents: { get: query(() => null) },
      // The cell's row: a read that is switched off asks nothing, and
      // `cell:gone:page` is installed nowhere.
      widgetDefinitions: {
        get: {
          useQuery: (
            input: { typeKey: string },
            options?: { enabled?: boolean }
          ) => {
            const asks = options?.enabled !== false;
            if (asks) h.cellAsked.push(input);
            return {
              isLoading: asks && input.typeKey !== "cell:gone:page",
              error: null,
              data: undefined,
              refetch: () => {},
            };
          },
        },
      },
      surfaces: {
        attach: mutation,
        create: mutation,
        context: {
          useQuery: () => ({
            data: undefined,
            isError: false,
            refetch: () => {},
          }),
        },
      },
      focusSessions: {
        create: mutation,
        list: {
          useQuery: (input: unknown) => {
            h.sessionsAsked.push(input);
            // As the door: a playbook's run only for a caller that asks for it.
            const { includeTrackedRuns } = input as {
              includeTrackedRuns?: boolean;
            };
            return {
              data: Array.isArray(h.sessions)
                ? h.sessions.filter(
                    (s) =>
                      includeTrackedRuns ||
                      (s as { kind?: string }).kind !== "run"
                  )
                : h.sessions,
              isLoading: false,
              isSuccess: true,
              isError: false,
              error: null,
              refetch: () => undefined,
            };
          },
        },
      },
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => `/open/track/${GOAL}`,
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
// The console's language: English unless a case sets it.
const loc = vi.hoisted(() => ({ value: "en" as "en" | "fr" }));
vi.mock("../../../../lib/i18n/locale-provider", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../lib/i18n/locale-provider")
    >();
  const { createT } = await import("@synap-core/types/i18n");
  return {
    ...actual,
    useConsoleLocale: () => loc.value,
    useT: (catalogs: Parameters<typeof createT>[1]) =>
      createT(loc.value, catalogs),
  };
});
// The media door signs through react-query: drawn as a marker here.
vi.mock("../../media/media-view", () => ({
  MediaView: ({
    media,
    alt,
  }: {
    media: { documentId?: string };
    alt: string;
  }) => <img data-media={media.documentId} alt={alt} />,
}));

// A Home that is a page draws in its own frame: a marker here.
vi.mock("../content/content-block", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../content/content-block")>()),
  DocumentContentSection: () => <div data-home-document="" />,
}));

import { goalCriteriaCount, type GoalLike } from "@synap-core/types/goal";
import { ObjectPage } from "../object-page";
import { GoalObject } from "./goal-object";
import type { ObjectFrame } from "./object-frame";
import { resolveWaitKindLabel } from "@synap-core/types/vocabulary";
import { en as WORK_MAP_EN } from "../../work-map/copy";
import { en as GOAL_WORK_EN } from "./goal-work-copy";
import { en as HOME_EN } from "../../scope-home/copy";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

const criterion = (
  key: string,
  statement: string,
  extra: Record<string, unknown> = {}
) => ({
  key,
  statement,
  check: { kind: "judge" },
  checkKind: "judged",
  acceptance: null,
  mark: "not_started",
  acceptanceState: null,
  meaning: "judged",
  currentValue: null,
  claim: null,
  ...extra,
});

function goalWith(criteria: unknown[]): GoalLike & { projectId: string } {
  return {
    id: GOAL,
    projectId: PROJECT,
    name: "Intent-first work model",
    status: "active",
    verdict: null,
    verdictReason: null,
    direction: "Find the universal shape of intended work.",
    endState: "People and agents run real work as Goals on the founder's pod.",
    criteria: criteria as GoalLike["criteria"],
    dropConditions: ["Two weeks pass with no real goal used"],
    workKind: "project",
    uncertainty: "complicated",
    kindConfirmedBy: OWNER,
    inReview: false,
    waitingOn: [],
    participants: [
      {
        id: "p-1",
        principalKind: "person",
        principalId: OWNER,
        displayName: "Antoine Servant",
        role: "owner",
        commitment: null,
        commitmentState: null,
        counterText: null,
        reportedReason: null,
        reportedAt: null,
        acknowledgedAt: null,
        decidedBy: OWNER,
        decidedAt: "2026-10-23T00:28:58.755Z",
        createdAt: "2026-10-23T00:28:58.755Z",
      },
    ] as unknown as GoalLike["participants"],
    periodReading: null,
  };
}

const OPEN_CRITERIA = [
  criterion(
    "in-users-hands",
    "The goal pages are in the apps the founder runs."
  ),
  criterion(
    "judged-on-phone",
    "At least one real goal was closed by its judge."
  ),
];

const MET_CRITERIA = OPEN_CRITERIA.map((c) => ({
  ...c,
  mark: "met",
  acceptanceState: "accepted",
}));

const CLAIMED = criterion("review-clean", "Every must-fix is merged.", {
  mark: "claimed",
  acceptanceState: "waiting",
  claim: {
    by: "agent-1",
    byName: "Claude Code",
    sessionId: "s-1",
    sessionTitle: "Resolver learns goals",
    evidence: null,
    note: "PR #534 merged",
    at: "2026-10-30T12:00:00.000Z",
  },
});

const render = () =>
  renderToStaticMarkup(<GoalObject id={GOAL} frame={FRAME} />);

const PARENT = "5d0c3b1e-0000-4000-8000-000000000001";
const SPACE = "7a1f0c2e-0000-4000-8000-000000000002";
const WORK_MAP = "cell:synap-renderers:work-map";
/** A root goal with nothing stuck: `statusOf` answers, and has nothing to say. */
const QUIET = [
  {
    id: GOAL,
    type: "goal",
    links: { serves: [], servedBy: [] },
    rollup: {
      stuck: 0,
      waits: {},
      byCategory: {},
      goals: 1,
      sessions: 1,
      children: [],
    },
  },
];

beforeEach(() => {
  loc.value = "en";
  h.viewerId = OWNER;
  h.statusOf = QUIET;
  h.statusOfError = null;
  h.pillars = [];
  h.installed = [];
  h.cellAsked = [];
  h.outputs = [];
  h.sessionsAsked = [];
  h.search = "";
  h.playbooks = [];
  h.moveState = undefined;
  h.home = null;
  h.homeError = null;
  h.homeAsked = [];
  h.sessions = [
    {
      id: "s-1",
      status: "active",
      title: "Resolver learns goals",
      goal: null,
    },
  ];
});

describe("GoalObject — what a goal link lands on", () => {
  it("leads with Done when: the end state, the count and every criterion", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(out).toContain("Intent-first work model");
    expect(out).toContain("Done when");
    expect(out).toContain("People and agents run real work as Goals");
    const count = goalCriteriaCount(h.goal as GoalLike).label;
    expect(count).toBeTruthy();
    expect(out).toContain(count!);
    for (const c of OPEN_CRITERIA) expect(out).toContain(c.statement);
    expect(out).toContain("Two weeks pass with no real goal used");
    expect(out).toContain("Resolver learns goals"); // its session
    expect(out).toContain("Synap"); // its project
  });

  it("offers its owner Declare done as the ONE filled button once every criterion is met, and no judge verb", () => {
    h.goal = goalWith(MET_CRITERIA);
    const out = render();
    expect(out).toContain("Declare done");
    expect(out).not.toContain("Send back");
    // It sits in the page header, above the body.
    expect(out.indexOf("Declare done")).toBeLessThan(
      out.indexOf('data-testid="goal-done-when"')
    );
  });

  it("keeps Declare done behind the ⋯ menu while criteria are open (never at rest)", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(out).not.toContain("Declare done");
    expect(out).toContain(GOAL_WORK_EN["goal.menu.aria"]);
  });

  it("just moved here: one line with Undo; a worker still paused: its line with Try again; else neither", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.moveState = {
      undo: "yes",
      undoUntil: null,
      pausedWorkers: ["Weekly look"],
    };
    h.search = "moved=1";
    let out = render();
    expect(out).toContain("Moved to ");
    expect(out).toContain("Undo");
    expect(out).toContain("Weekly look");
    expect(out).toContain("Try again");
    // Opened again later: only what still needs something.
    h.search = "";
    h.moveState = { undo: "yes", undoUntil: null, pausedWorkers: [] };
    out = render();
    expect(out).not.toContain('data-testid="goal-moved"');
  });

  it("a claimed criterion shows its claim and the judge's Accept / Send back", () => {
    h.goal = goalWith([...OPEN_CRITERIA, CLAIMED]);
    const out = render();
    expect(out).toContain("Claude Code");
    expect(out).toContain("PR #534 merged");
    expect(out).toContain("Accept");
    expect(out).toContain("Send back");
  });

  it("a claim that repeats what was measured says it once", () => {
    const measured = "41 declared rules in 7 files.";
    h.goal = goalWith([
      ...OPEN_CRITERIA,
      {
        ...CLAIMED,
        currentValue: measured,
        claim: {
          ...(CLAIMED as unknown as { claim: object }).claim,
          evidence: measured,
          note: measured,
        },
      },
    ]);
    expect(render().split(measured)).toHaveLength(2);
  });

  it("a decision with a note reads as one sentence from the catalog, in the console's language", () => {
    const sentBack = criterion("ending", "The ending is written.", {
      check: { kind: "human" },
      mark: "not_started",
      acceptanceState: "changes_asked",
      acceptance: {
        decision: "changes_asked",
        by: OWNER,
        at: "2026-12-20T10:00:00.000Z",
        note: "Il manque la fin",
      },
    });
    h.goal = goalWith([...OPEN_CRITERIA, sentBack]);
    expect(render()).toContain("Not yet: Il manque la fin");
    loc.value = "fr";
    const fr = render();
    expect(fr).toContain("Pas encore : Il manque la fin");
    expect(fr).not.toContain("Pas encore: Il manque la fin");
  });

  it("someone who is not its judge sees the claim but no verb and no Declare done", () => {
    h.viewerId = STRANGER;
    h.goal = goalWith([...MET_CRITERIA, CLAIMED]);
    const out = render();
    expect(out).toContain("Claude Code");
    expect(out).not.toContain("Send back");
    expect(out).not.toContain("Declare done");
    expect(out).not.toContain("Open in app");
  });
});

describe("GoalObject — a promise and its progress, in order", () => {
  it("reads the goal's sessions with the needs-you facts, and draws no work map", () => {
    h.installed = [{ key: WORK_MAP, runtime: "frame" }];
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(h.sessionsAsked).toEqual([
      expect.objectContaining({ trackId: GOAL, nextMove: true }),
    ]);
    // The cell is the project's Goals page's, never this page's.
    expect(h.cellAsked).toEqual([]);
    expect(out).not.toContain('data-testid="work-map-frame"');
    expect(out).toContain("Resolver learns goals");
    // A quiet root goal says nothing more: no empty fact, no empty line.
    expect(out).not.toContain(WORK_MAP_EN["goal.parent"]);
    expect(out).not.toContain(GOAL_WORK_EN["goal.progress.title"]);
    expect(out).not.toContain('data-testid="goal-rollup"');
    // No wait-type chip row at rest.
    expect(out).not.toContain("Your answer");
  });

  it("lists the goal's playbook runs with its other work: open ones move or ask, closed ones do not", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    const run = (
      id: string,
      status: string,
      title: string,
      waitKind: string | null = null,
      owedFromYou = 0
    ) => ({
      id,
      kind: "run",
      status,
      title,
      unitFacts: { owedFromYou, pendingDecisions: 0 },
      holder: { status: "ok", holder: { waitKind } },
    });
    h.sessions = [
      run("r-ask", "active", "Bill Brumelle", "answer", 1),
      run("r-paused", "paused", "Bill Arvo", "date"),
      { ...run("s", "active", "Write the reminder"), kind: "work" },
      run("r-closed", "closed", "Bill Corin"),
    ];
    const out = render();
    const needs = out.slice(
      out.indexOf('data-testid="goal-needs-you"'),
      out.indexOf('data-testid="goal-moving"')
    );
    const moving = out.slice(out.indexOf('data-testid="goal-moving"'));
    expect(needs).toContain("Bill Brumelle");
    expect(moving).toContain("Bill Arvo");
    expect(moving).toContain("Paused");
    expect(moving).toContain("Write the reminder");
    // Closed work is what the goal produced, a run's like a session's.
    expect(out).not.toContain("Bill Corin");
  });

  it("orders Done when, Needs you, Moving; only this goal's asks, never twice", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.sessions = [
      {
        id: "s-ask",
        status: "active",
        title: "Pick the pricing",
        unitFacts: { owedFromYou: 1, pendingDecisions: 0 },
        holder: { status: "ok", holder: { waitKind: "answer" } },
      },
      {
        id: "s-ci",
        status: "active",
        title: "Land the resolver",
        unitFacts: { owedFromYou: 0, pendingDecisions: 0 },
        holder: { status: "ok", holder: { waitKind: "ci" } },
      },
      {
        id: "s-done",
        status: "done",
        title: "Old closed work",
        unitFacts: { owedFromYou: 0, pendingDecisions: 0 },
      },
    ];
    const out = render();
    const done = out.indexOf("Done when");
    const needs = out.indexOf('data-testid="goal-needs-you"');
    const moving = out.indexOf('data-testid="goal-moving"');
    expect(done).toBeGreaterThan(-1);
    expect(needs).toBeGreaterThan(done);
    expect(moving).toBeGreaterThan(needs);
    // The ask is under Needs you only; the CI one is Moving, under its wait.
    expect(out.indexOf("Pick the pricing")).toBeGreaterThan(needs);
    expect(out.indexOf("Pick the pricing")).toBeLessThan(moving);
    expect(out.split("Pick the pricing").length - 1).toBe(1);
    expect(out.indexOf("Land the resolver")).toBeGreaterThan(moving);
    // The wait kinds sit behind ONE chip, not as group headings.
    expect(out.split('data-testid="goal-wait-chip"').length - 1).toBe(1);
    expect(out).not.toContain(`${resolveWaitKindLabel("ci")} (1)`);
    // A closed session is neither.
    expect(out).not.toContain("Old closed work");
  });

  it("omits Needs you when nothing waits on the person", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(out).not.toContain('data-testid="goal-needs-you"');
    expect(out).toContain('data-testid="goal-moving"');
  });

  it("shows its KPI as stated, the goal it is part of and its pillars as doors, and the rollup line", () => {
    h.goal = {
      ...goalWith(OPEN_CRITERIA),
      kpi: { label: "Paying clients", target: 3, current: 1, updatedBy: OWNER },
    };
    h.statusOf = [
      {
        ...QUIET[0],
        links: {
          serves: [{ type: "goal", id: PARENT, name: "First three clients" }],
          servedBy: [],
        },
        rollup: { ...QUIET[0]!.rollup, stuck: 2, waits: { approval: 1 } },
      },
    ];
    h.pillars = [
      {
        workspaceId: SPACE,
        workspaceName: "Sales",
        goals: [{ goalId: GOAL, role: "primary" }],
      },
    ];
    const out = render();
    expect(out).toContain("Paying clients");
    expect(out).toContain("1 / 3");
    expect(out).toContain("stated by you, not measured");
    expect(out).toMatch(
      new RegExp(
        `<a[^>]*href="[^"]*${PARENT}[^"]*"[^>]*>First three clients</a>`
      )
    );
    expect(out).toMatch(
      new RegExp(`<a[^>]*href="[^"]*${SPACE}[^"]*"[^>]*>Sales</a>`)
    );
    expect(out).toContain("2 sessions stuck");
    expect(out).toContain(WORK_MAP_EN["goal.rollup.waits"]);
    expect(out).toContain(`${resolveWaitKindLabel("approval")} (1)`);
  });

  it("a failed read of where it sits says so with Try again, never as a quiet root goal", () => {
    h.statusOfError = new Error("500");
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(out).toContain(WORK_MAP_EN["goal.rollup.failed"]);
    expect(out).toContain(">Try again<");
    // The page itself still stands.
    expect(out).toContain("Done when");
  });

  it("pillars the pod could not read say so, never as no pillar", () => {
    h.pillars = { status: "unavailable" };
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(out).toContain(GOAL_WORK_EN["goal.progress.title"]);
    expect(out).toContain(WORK_MAP_EN["goal.pillars.failed"]);
    expect(out).toContain(">Try again<");
  });
});

describe("GoalObject — its versions side by side (decision 79eb0b7b, L3)", () => {
  const image = (
    sessionId: string,
    sessionTitle: string,
    documentId: string,
    createdAt: string
  ) => ({
    id: `${sessionId}|entity:${documentId}`,
    kind: "entity",
    title: `${sessionTitle} sheet`,
    ref: { kind: "entity", id: `e-${documentId}` },
    sessionId,
    sessionTitle,
    createdAt,
    media: { mimeType: "image/png", documentId },
  });

  it("draws the newest image of each session, newest session first, read for this goal", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.outputs = [
      image("s-3d", "Minerve v4", "doc-v4-old", "2026-12-16T10:00:00.000Z"),
      image("s-3d", "Minerve v4", "doc-v4", "2026-12-16T16:00:00.000Z"),
      image("s-2d", "Minerve 2D", "doc-2d", "2026-12-17T02:00:00.000Z"),
      {
        ...image(
          "s-zip",
          "Lottie export",
          "doc-zip",
          "2026-12-17T03:00:00.000Z"
        ),
        media: { mimeType: "application/zip", documentId: "doc-zip" },
      },
    ];
    h.outputsAsked = [];
    const out = render();
    expect(h.outputsAsked).toContainEqual(
      expect.objectContaining({ projectId: PROJECT, trackId: GOAL })
    );
    expect(out).toContain("data-goal-gallery");
    const drawn = [...out.matchAll(/data-media="([^"]+)"/g)].map((m) => m[1]);
    expect(drawn).toEqual(["doc-2d", "doc-v4"]);
    expect(out).toContain("Minerve 2D");
    // The zip is no picture: never a tile (it is a count, below).
    expect(out).not.toContain('data-media="doc-zip"');
  });

  it("is omitted when no session made an image", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.outputs = [];
    expect(render()).not.toContain("data-goal-gallery");
  });
});

describe("GoalObject — the page follows the goal's status (one derivation)", () => {
  const filled = (out: string) =>
    out.match(/bg-primary text-primary-foreground/g)?.length ?? 0;
  const ASK = {
    id: "s-ask",
    status: "active",
    title: "Pick the pricing",
    unitFacts: { owedFromYou: 0, pendingDecisions: 1 },
    holder: { status: "ok", holder: { waitKind: "answer" } },
  };
  const LANDING = {
    id: "9c0d1e2f-0000-4000-8000-000000000007",
    name: "Landing page",
    description: null,
    why: "declared",
    params: [],
    workspaceId: SPACE,
    subjectId: null,
    blocked: null,
    runs: { ended: 0, checked: 0 },
  };
  const ASK2 = { ...ASK, id: "s-ask2", title: "Name the plan" };
  const idx = (out: string, id: string) => out.indexOf(`data-testid="${id}"`);

  it("just created, no criterion: Done when and ONE invitation with the one filled Start work; nothing else", () => {
    h.goal = goalWith([]);
    h.sessions = [];
    const out = render();
    expect(out).toContain(GOAL_WORK_EN["goal.invite.title"]);
    expect(out).toContain(GOAL_WORK_EN["goal.start"]);
    expect(idx(out, "goal-invite")).toBeGreaterThan(idx(out, "goal-done-when"));
    for (const omitted of ["goal-needs-you", "goal-moving", "goal-produced"]) {
      expect(idx(out, omitted)).toBe(-1);
    }
    expect(filled(out)).toBe(1);
  });

  it("just created with criteria: the first one's Start is the one filled button, no second invitation", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.sessions = [];
    h.playbooks = [LANDING];
    const out = render();
    expect(idx(out, "goal-invite")).toBe(-1);
    expect(out.match(/aria-label="Start Landing page"/g)).toHaveLength(1);
    expect(filled(out)).toBe(1);
    // The other open criterion is one quiet press away.
    expect(out.split(`>${GOAL_WORK_EN["goal.next.how"]}<`).length - 1).toBe(1);
  });

  it("a criterion a session works on shows that session, and the next one leads", () => {
    h.goal = goalWith([
      criterion("live", "It is live.", {
        mark: "under_way",
        servedBy: [
          { sessionId: "s-9", title: "Publish the page", status: "active" },
        ],
      }),
      OPEN_CRITERIA[1],
    ]);
    h.playbooks = [LANDING];
    const out = render();
    const worked = out.slice(
      out.indexOf("It is live."),
      out.indexOf("At least one real goal")
    );
    expect(worked).toMatch(/Worked on in <button[^>]*>Publish the page</);
    expect(worked).not.toContain("criterion-next");
    expect(out.match(/aria-label="Start Landing page"/g)).toHaveLength(1);
    expect(filled(out)).toBe(1);
  });

  it("claimed with another check: Accept is the one filled button, beside what was checked", () => {
    h.goal = goalWith([
      OPEN_CRITERIA[0],
      {
        ...CLAIMED,
        claim: {
          ...(CLAIMED as unknown as { claim: object }).claim,
          sameCheck: false,
          checkedAs: "Half the fixes",
          askedAs: "Every must-fix",
        },
      },
    ]);
    h.playbooks = [LANDING];
    const out = render();
    expect(filled(out)).toBe(1);
    expect(out).toMatch(
      /<button[^>]*bg-primary text-primary-foreground[^>]*>Accept</
    );
    expect(out).toContain("Half the fixes");
    expect(out).not.toContain(GOAL_WORK_EN["goal.nothingWaits"]);
  });

  it("claimed, seen by someone who is not its judge: says who it waits on", () => {
    h.viewerId = STRANGER;
    h.goal = goalWith([CLAIMED]);
    const out = render();
    expect(out).toContain("Waits on Antoine Servant to accept it.");
    expect(out).not.toMatch(/<button[^>]*>Accept</);
  });

  it("waiting on you: the first ask carries the one filled verb, the others a quiet verb", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.sessions = [ASK, ASK2];
    const out = render();
    expect(idx(out, "goal-needs-you")).toBeGreaterThan(
      idx(out, "goal-done-when")
    );
    expect(out.match(/<button[^>]*>Decide</g)).toHaveLength(1); // the button
    expect(out.match(/<span[^>]*>Decide</g)).toHaveLength(1); // a quiet verb
    // One focus: while an ask leads, every criterion's move is a press away.
    expect(out).not.toContain("criterion-next");
    expect(out.split(`>${GOAL_WORK_EN["goal.next.how"]}<`).length - 1).toBe(2);
    expect(filled(out)).toBe(1);
    expect(out).not.toContain(GOAL_WORK_EN["goal.start"]);
  });

  it("moving, nothing waits and nothing to start: no filled button, and it says nothing waits on you", () => {
    h.goal = goalWith(
      OPEN_CRITERIA.map((c) => ({ ...c, mark: "under_way", servedBy: [] }))
    );
    const out = render();
    expect(filled(out)).toBe(0);
    expect(out).toContain(GOAL_WORK_EN["goal.nothingWaits"]);
  });

  it("Moving shows the five most recent at rest, behind Show all", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.sessions = Array.from({ length: 7 }, (_, i) => ({
      id: `m-${i}`,
      status: "active",
      title: `Work ${i}`,
      unitFacts: { owedFromYou: 0, pendingDecisions: 0 },
      holder: { status: "ok", holder: { waitKind: i % 2 ? "ci" : "answer" } },
    }));
    const out = render();
    expect(out).toContain("Work 4");
    expect(out).not.toContain("Work 5");
    expect(out).toContain(`Show all 7`);
  });

  it("every criterion met: Declare done is the one filled button", () => {
    h.goal = goalWith(MET_CRITERIA);
    const out = render();
    expect(filled(out)).toBe(1);
    expect(out).toContain("Declare done");
  });

  it("closed: what it produced first, then the verdict; no Needs you, no Moving, no filled button", () => {
    h.goal = {
      ...goalWith(MET_CRITERIA),
      status: "completed",
      verdict: "met",
    };
    h.sessions = [ASK];
    h.outputs = [
      {
        id: "s-ask|document:d1",
        kind: "document",
        title: "The pricing memo",
        ref: { kind: "document", id: "d1" },
        sessionId: "s-ask",
        sessionTitle: "Pick the pricing",
        createdAt: "2026-12-20T10:00:00.000Z",
      },
    ];
    const out = render();
    expect(idx(out, "goal-produced")).toBeGreaterThan(-1);
    expect(idx(out, "goal-produced")).toBeLessThan(idx(out, "goal-done-when"));
    expect(idx(out, "goal-needs-you")).toBe(-1);
    expect(idx(out, "goal-moving")).toBe(-1);
    expect(filled(out)).toBe(0);
  });

  it("a failed sessions read is never 'just created': no invitation, the failure in Moving", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.sessions = undefined as unknown as unknown[];
    const out = render();
    expect(idx(out, "goal-invite")).toBe(-1);
    expect(out).toContain(GOAL_WORK_EN["goal.work.failed"]);
  });
});

describe("GoalObject — the rail and Produced", () => {
  it("Progress by space: each pillar with this goal's open work in it, and none where there is none", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.pillars = [
      {
        workspaceId: SPACE,
        workspaceName: "Builder",
        goals: [{ goalId: GOAL, role: "primary" }],
      },
      {
        workspaceId: PARENT,
        workspaceName: "Relay",
        goals: [{ goalId: GOAL, role: "supporting" }],
      },
    ];
    h.sessions = [
      { id: "a", status: "active", title: "A", workspaceId: SPACE },
      { id: "b", status: "active", title: "B", workspaceId: SPACE },
    ];
    const out = render();
    const rail = out.slice(out.indexOf('data-testid="goal-progress"'));
    expect(rail).toContain("Builder");
    expect(rail).toContain("2 open jobs");
    expect(rail).toContain("Relay");
    expect(rail).toContain("Nothing open");
    // The rail is beside the body, not above it.
    expect(out.indexOf('data-testid="goal-progress"')).toBeGreaterThan(
      out.indexOf('data-testid="goal-done-when"')
    );
  });

  it("Produced groups by what it is: documents as cards, decisions as a count; not images only", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    const entity = (id: string, slug: string, plural: string) => ({
      id: `s|entity:${id}`,
      kind: "entity",
      title: `Item ${id}`,
      ref: { kind: "entity", id },
      sessionId: "s",
      sessionTitle: "S",
      createdAt: "2026-12-20T10:00:00.000Z",
      entityProfile: { slug, plural, displayName: slug, icon: null },
    });
    h.outputs = [
      {
        id: "s|document:d1",
        kind: "document",
        title: "The pricing memo",
        ref: { kind: "document", id: "d1" },
        sessionId: "s",
        sessionTitle: "S",
        createdAt: "2026-12-21T10:00:00.000Z",
      },
      entity("e1", "decision", "Decisions"),
      entity("e2", "decision", "Decisions"),
    ];
    const out = render();
    expect(out).toContain("The pricing memo");
    expect(out).toContain("Decisions (2)");
    expect(out).not.toContain("data-goal-gallery");
    expect(out.indexOf("The pricing memo")).toBeLessThan(
      out.indexOf("Decisions (2)")
    );
  });

  it("a Produced read at its limit says N+, never an exact count", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.outputs = Array.from({ length: 100 }, (_, i) => ({
      id: `s|entity:e${i}`,
      kind: "entity",
      title: `Item ${i}`,
      ref: { kind: "entity", id: `e${i}` },
      sessionId: "s",
      sessionTitle: "S",
      createdAt: `2026-12-20T10:${String(i % 60).padStart(2, "0")}:00.000Z`,
      entityProfile: {
        slug: "lesson",
        plural: "Lessons",
        displayName: "lesson",
        icon: null,
      },
    }));
    expect(render()).toContain("Lessons (100+)");
  });
});

describe("GoalObject — a goal with a Home (founder, 22 Dec 2026)", () => {
  const PAGE = {
    surface: { type: "document", id: "0b1c2d3e-0000-4000-8000-000000000009" },
    body: "html",
    title: "The landing page",
  };
  const ASK = (id: string, title: string) => ({
    id,
    status: "active",
    title,
    unitFacts: { owedFromYou: 0, pendingDecisions: 1 },
    holder: { status: "ok", holder: { waitKind: "answer" } },
  });
  const filled = (out: string) =>
    out.match(/bg-primary text-primary-foreground/g)?.length ?? 0;
  const tabs = (out: string) => out.match(/role="radio"/g)?.length ?? 0;
  const controls = (out: string) =>
    out.match(/<button|<a |<input|<summary/g)?.length ?? 0;
  const chosen = (out: string) =>
    out.match(/aria-checked="true"[^>]*>(?:<svg.*?<\/svg>)?([^<]+)</)?.[1];

  it("no Home: the standard page, no tabs, no invitation to make one", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(h.homeAsked).toContainEqual(
      expect.objectContaining({ target: { kind: "track", id: GOAL } })
    );
    expect(tabs(out)).toBe(0);
    expect(out).not.toContain('data-testid="goal-home"');
    expect(out).not.toContain(HOME_EN["home.invite.choose"]);
    expect(out).toContain("Done when");
  });

  it("opens on the Home even when something waits, with the one filled button above it", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.home = PAGE;
    h.sessions = [
      ASK("s-ask", "Pick the pricing"),
      ASK("s-2", "Name the plan"),
    ];
    const out = render();
    expect(tabs(out)).toBe(2);
    expect(chosen(out)).toBe(HOME_EN["home.tab"]);
    expect(out).toContain("data-home-document");
    expect(out).not.toContain("Done when");
    expect(filled(out)).toBe(1);
    // The button is above the tabs, and names what it opens.
    expect(out).toContain(">Decide: Pick the pricing<");
    // The goal's sentence is above both tabs: switching never moves them.
    expect(out).toContain("Find the universal shape of intended work.");
    expect(out.indexOf("Decide")).toBeLessThan(out.indexOf('role="radio"'));
    // ⋯, the filled button and the two tabs: all the host draws.
    expect(controls(out)).toBe(4);
  });

  it("Progress is named in the address: the standard page, its filled button still one, above", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.home = PAGE;
    h.search = "tab=progress";
    h.sessions = [
      ASK("s-ask", "Pick the pricing"),
      ASK("s-2", "Name the plan"),
    ];
    const out = render();
    expect(chosen(out)).toBe(GOAL_WORK_EN["goal.tab.progress"]);
    expect(out).not.toContain("data-home-document");
    expect(out).toContain("Done when");
    expect(out).toContain('data-testid="goal-needs-you"');
    expect(filled(out)).toBe(1);
    expect(out.indexOf("Decide")).toBeLessThan(out.indexOf('role="radio"'));
    expect(controls(out)).toBeLessThanOrEqual(15);
  });

  it("a criterion leads: from the Home the filled button goes to Progress, where Start is", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.home = PAGE;
    h.sessions = [];
    const home = render();
    expect(filled(home)).toBe(1);
    expect(home).toContain(
      ">Next: The goal pages are in the apps the founder runs.<"
    );
    h.search = "tab=progress";
    const progress = render();
    expect(filled(progress)).toBe(1);
    expect(progress).not.toContain(">Next: ");
    expect(progress).toContain(GOAL_WORK_EN["goal.next.startPlain"]);
  });

  it("just created, no criterion: Start work sits above both tabs, once", () => {
    h.goal = goalWith([]);
    h.home = PAGE;
    h.sessions = [];
    for (const search of ["", "tab=progress"]) {
      h.search = search;
      const out = render();
      expect(filled(out)).toBe(1);
      expect(out.indexOf(GOAL_WORK_EN["goal.start"])).toBeLessThan(
        out.indexOf('role="radio"')
      );
    }
  });

  it("a Home that cannot be read is a failure with Retry, never 'no Home'; Progress still works", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.homeError = new Error("500");
    const out = render();
    expect(tabs(out)).toBe(2);
    expect(out).toContain(HOME_EN["home.failedRead"]);
    expect(out).toMatch(/>(Retry|Try again)</);
    h.search = "tab=progress";
    const progress = render();
    expect(progress).toContain("Done when");
    expect(progress).not.toContain(HOME_EN["home.failedRead"]);
  });

  it("a Home this pod cannot draw says so with a quiet act: the header keeps the one filled button", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.home = { body: "cell", cellKey: "cell:gone:page", props: {} };
    h.sessions = [ASK("s-ask", "Pick the pricing")];
    const out = render();
    expect(out).toContain(
      HOME_EN["home.undrawable.title"].match(/goal \{([^}]+)\}/)![1]
    );
    expect(filled(out)).toBe(1);
  });

  it("a closed goal opens on Progress; its Home is the other tab", () => {
    h.goal = { ...goalWith(MET_CRITERIA), status: "completed", verdict: "met" };
    h.home = PAGE;
    const out = render();
    expect(chosen(out)).toBe(GOAL_WORK_EN["goal.tab.progress"]);
    expect(out).toContain("Done when");
    h.search = "tab=home";
    expect(render()).toContain("data-home-document");
  });

  it("beside a page, its tab is the panel's own, never the page's", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.home = PAGE;
    h.search = "tab=progress";
    const beside = renderToStaticMarkup(
      <GoalObject id={GOAL} frame={{ ...FRAME, tabParam: "besideTab" }} />
    );
    expect(chosen(beside)).toBe(HOME_EN["home.tab"]);
  });
});
