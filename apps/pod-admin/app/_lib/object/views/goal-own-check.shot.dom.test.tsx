// @vitest-environment jsdom
/**
 * A check that is the person's own to answer, on the goal's page, drawn for the
 * screenshot harness (`app/_lib/__shots__`): open, answered, taken back.
 * Fixtures only.
 */
import { describe, it, vi } from "vitest";

const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
const PROJECT = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const ME = "11111111-1111-4111-8111-111111111111";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/open/track/goal",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));

import { reads } from "../../__shots__/mock-trpc";
import { renderShot } from "../../__shots__/shot-harness";
import { ObjectPage } from "../object-page";
import { GoalObject } from "./goal-object";
import type { ObjectFrame } from "./object-frame";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};
const AT = "2026-12-26T09:00:00.000Z";

const check = (key: string, statement: string, over: object = {}) => ({
  key,
  statement,
  check: { kind: "judge" as const },
  acceptance: null,
  mark: "met" as const,
  acceptanceState: "accepted" as const,
  meaning: "judged" as const,
  currentValue: null,
  claim: null,
  servedBy: [],
  ...over,
});
const goalWith = (own: object) => ({
  id: GOAL,
  projectId: PROJECT,
  name: "Sample client: new website",
  status: "active" as const,
  verdict: null,
  verdictReason: null,
  direction: "Deliver one job until the client has accepted all of it.",
  endState: "Sample client has accepted everything we promised.",
  criteria: [
    check("contract", "The contract is signed."),
    check("delivered", "3 deliverables of this project are accepted."),
    check("confirmed", "The client confirmed in writing.", {
      check: { kind: "human" },
      ...own,
    }),
  ],
  dropConditions: [],
  workKind: "commission" as const,
  uncertainty: "complicated" as const,
  kindConfirmedBy: ME,
  inReview: false,
  waitingOn: [],
  participants: [
    {
      id: "p",
      principalKind: "person" as const,
      principalId: ME,
      role: "owner" as const,
    },
  ],
  periodReading: null,
  movedAt: null,
});
const page = (own: object) =>
  reads()
    .ok("tracks.get", goalWith(own))
    .ok("users.me", { id: ME })
    .ok("projects.get", {
      project: { id: PROJECT, name: "Sample client", workspaceId: null },
      pillars: [],
    })
    .ok("projects.outputs", { items: [], nextCursor: null, truncated: false })
    .ok("lifecycle.statusOf", [
      {
        id: GOAL,
        type: "goal",
        links: { serves: [], servedBy: [] },
        rollup: {
          stuck: 0,
          waits: {},
          byCategory: {},
          goals: 1,
          sessions: 0,
          children: [],
        },
      },
    ])
    .ok("focusSessions.list", [])
    .ok("tracks.moveState", {
      undo: "no",
      undoUntil: null,
      pausedWorkers: [],
    })
    .ok("tracks.criterionPlaybooks", { playbooks: [], subjectId: null })
    .ok("profiles.getEffectiveRenderers", {
      attached: { "entity-detail": null, "entity-card": null },
    })
    .ok("renderers.status", { bundle: null, defaults: {}, installed: [] })
    .ok("workspaces.list", []);

const states = [
  {
    state: "open",
    own: { mark: "not_started", acceptanceState: null },
    shows: ["This check is yours to answer", "Accept…"],
  },
  {
    state: "answered",
    own: {
      acceptance: {
        decision: "accepted",
        by: ME,
        at: AT,
        note: "Her mail of 3 December",
      },
    },
    shows: ["Her mail of 3 December", "Take back…"],
  },
  {
    state: "taken-back",
    own: {
      mark: "not_started",
      acceptanceState: "changes_asked",
      acceptance: {
        decision: "changes_asked",
        by: ME,
        at: AT,
        note: "She meant the first draft",
      },
    },
    shows: ["Not yet", "She meant the first draft", "Accept…"],
  },
] as const;

describe("a person's own check, shots", () => {
  for (const s of states) {
    it(`draws ${s.state} at 1200`, async () => {
      await renderShot({
        screen: "goal-own-check",
        state: s.state,
        width: 1200,
        reads: page(s.own),
        element: <GoalObject id={GOAL} frame={FRAME} />,
        shows: s.shows,
      });
    });
  }
});
