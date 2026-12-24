// @vitest-environment jsdom
/**
 * A goal's page mounted for real over the REAL React Query, with its playbooks
 * read failing: said once, asked once, never a loop of placeholders (the fault
 * a stubbed `useQuery` cannot show, backend#2508). And with two claims on the
 * page, sending one back never makes a second filled button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  GOAL: "8ee85334-618c-4b5f-b918-7478337ee227",
  PROJECT: "d4b84ad8-6fbe-4c09-9cee-5715be1637d9",
  ME: "11111111-1111-4111-8111-111111111111",
  /** How many times the playbooks of a check were asked for. */
  asked: 0,
  criteria: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => {
  const goal = {
    id: h.GOAL,
    projectId: h.PROJECT,
    name: "Fix the onboarding",
    status: "active",
    verdict: null,
    verdictReason: null,
    direction: "One minute.",
    endState: "People get in.",
    get criteria() {
      return h.criteria;
    },
    dropConditions: [],
    workKind: "project",
    uncertainty: "complicated",
    kindConfirmedBy: h.ME,
    inReview: false,
    waitingOn: [],
    participants: [
      { id: "p", principalKind: "person", principalId: h.ME, role: "owner" },
    ],
    periodReading: null,
  };
  const answers: Record<string, unknown> = {
    "tracks.get": goal,
    "users.me": { id: h.ME },
    "projects.get": {
      project: { id: h.PROJECT, name: "Launch", workspaceId: null },
      pillars: [],
    },
    "projects.outputs": { items: [], nextCursor: null, truncated: false },
    "lifecycle.statusOf": [],
    "focusSessions.list": [],
    "workspaces.list": [],
    "profiles.getEffectiveRenderers": {
      attached: { "entity-detail": null, "entity-card": null },
    },
    "renderers.status": {
      bundle: null,
      defaults: {},
      installed: [],
      packs: [],
      choices: { default: null, types: {} },
    },
  };
  const door = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils") return () => door("utils");
        if (key === "useMutation")
          return () => ({ isPending: false, mutateAsync: async () => ({}) });
        if (key === "useQuery" && path === "tracks.criterionPlaybooks") {
          // The page's OWN options: taking its `retry: false` away must show.
          return (_input: unknown, opts: object) =>
            useQuery({
              ...opts,
              queryKey: [path],
              queryFn: async (): Promise<unknown> => {
                h.asked += 1;
                await new Promise((r) => setTimeout(r, 5));
                throw new Error("sample failure");
              },
            });
        }
        if (key === "useQuery")
          return () => ({
            data: answers[path],
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: async () => undefined,
          });
        return door(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: door("") };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => `/open/track/${h.GOAL}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));

import { ObjectPage } from "../object-page";
import { GoalObject } from "./goal-object";
import { en } from "./goal-work-copy";
import type { ObjectFrame } from "./object-frame";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

let root: Root | null = null;
let host: HTMLElement;
const settle = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

beforeEach(() => {
  h.asked = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

const open = async () => {
  act(() =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <GoalObject id={h.GOAL} frame={FRAME} />
      </QueryClientProvider>
    )
  );
  await settle(300);
};

const criterion = (key: string, mark: string) => ({
  key,
  statement: `Check ${key}`,
  check: { kind: "human" },
  acceptance: null,
  mark,
  acceptanceState: mark === "claimed" ? "waiting" : null,
  meaning: "judged",
  currentValue: null,
  claim: null,
  servedBy: [],
});
const filled = () =>
  [...host.querySelectorAll("button")].filter((b) =>
    /\bbg-primary\b/.test(b.className)
  );

describe("a goal's page over the real React Query", () => {
  it("playbooks that could not be read: said, and asked for once", async () => {
    h.criteria = [criterion("a", "not_started"), criterion("b", "not_started")];
    await open();
    expect(host.textContent).toContain(en["goal.next.failed"]);
    expect(h.asked).toBe(1);
  });

  it("sending back a second claim keeps the first one's Accept the only filled button", async () => {
    h.criteria = [criterion("a", "claimed"), criterion("b", "claimed")];
    await open();
    expect(filled().map((b) => b.textContent)).toEqual(["Accept"]);
    const sendBack = [...host.querySelectorAll("button")].filter(
      (b) => b.textContent === "Send back"
    );
    await act(async () => sendBack[1]!.click());
    await settle(20);
    expect(host.querySelector("textarea")).toBeTruthy();
    expect(filled().map((b) => b.textContent)).toEqual(["Accept"]);
  });
});
