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
      },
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
      // The cell's code, asked only when the bundle carries the cell.
      widgetDefinitions: {
        get: {
          useQuery: (input: unknown) => {
            h.cellAsked.push(input);
            return {
              isLoading: true,
              error: null,
              data: undefined,
              refetch: () => {},
            };
          },
        },
      },
      surfaces: {
        context: {
          useQuery: () => ({
            data: undefined,
            isError: false,
            refetch: () => {},
          }),
        },
      },
      focusSessions: {
        list: {
          useQuery: (input: unknown) => {
            h.sessionsAsked.push(input);
            return {
              data: h.sessions,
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
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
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

import { goalCriteriaCount, type GoalLike } from "@synap-core/types/goal";
import { ObjectPage } from "../object-page";
import { GoalObject } from "./goal-object";
import type { ObjectFrame } from "./object-frame";
import { resolveWaitKindLabel } from "@synap-core/types/vocabulary";
import { en as WORK_MAP_EN } from "../../work-map/copy";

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
  h.viewerId = OWNER;
  h.statusOf = QUIET;
  h.statusOfError = null;
  h.pillars = [];
  h.installed = [];
  h.cellAsked = [];
  h.outputs = [];
  h.sessionsAsked = [];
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

  it("offers its owner, who judges it, Declare done — and no judge verb while nothing is claimed", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(out).toContain("Declare done");
    expect(out).not.toContain("Send back");
  });

  it("a claimed criterion shows its claim and the judge's Accept / Send back", () => {
    h.goal = goalWith([...OPEN_CRITERIA, CLAIMED]);
    const out = render();
    expect(out).toContain("Claude Code");
    expect(out).toContain("PR #534 merged");
    expect(out).toContain("Accept");
    expect(out).toContain("Send back");
  });

  it("someone who is not its judge sees the claim but no verb and no Declare done", () => {
    h.viewerId = STRANGER;
    h.goal = goalWith([...OPEN_CRITERIA, CLAIMED]);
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
    expect(out).not.toContain(WORK_MAP_EN["goal.pillars"]);
    expect(out).not.toContain('data-testid="goal-rollup"');
    // No wait-type chip row at rest.
    expect(out).not.toContain("Your answer");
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
    expect(out).toContain(resolveWaitKindLabel("ci"));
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
    expect(out).toContain(WORK_MAP_EN["goal.retry"]);
    // The page itself still stands.
    expect(out).toContain("Done when");
  });

  it("pillars the pod could not read say so, never as no pillar", () => {
    h.pillars = { status: "unavailable" };
    h.goal = goalWith(OPEN_CRITERIA);
    const out = render();
    expect(out).toContain(WORK_MAP_EN["goal.pillars"]);
    expect(out).toContain(WORK_MAP_EN["goal.pillars.failed"]);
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
    expect(out).not.toContain("Lottie export");
  });

  it("is omitted when no session made an image", () => {
    h.goal = goalWith(OPEN_CRITERIA);
    h.outputs = [];
    expect(render()).not.toContain("data-goal-gallery");
  });
});
