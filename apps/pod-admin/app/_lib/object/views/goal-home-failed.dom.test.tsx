// @vitest-environment jsdom
/**
 * A goal whose Home could not be read SAYS so (seen in a browser on
 * backend#2477: placeholders forever). The page is mounted for real over the
 * REAL React Query, because the fault was between the two: the Home drawn by
 * a second reader asked the failed read again on mount, the page went back to
 * waiting and took it away, without end. A stubbed `useQuery` cannot show it.
 * The shared rule says it now (`object-versions.tsx`).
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
  /** How many times the Home was asked for. */
  asked: 0,
  fails: true,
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
    criteria: [],
    dropConditions: [],
    workKind: "project",
    uncertainty: "complicated",
    kindConfirmedBy: h.ME,
    inReview: false,
    waitingOn: [],
    participants: [],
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
        if (key === "useQuery" && path === "profiles.getEffectiveRenderers") {
          return (_input: unknown, opts: { enabled?: boolean }) =>
            useQuery({
              queryKey: [path],
              enabled: opts.enabled,
              retry: false,
              queryFn: async () => {
                h.asked += 1;
                await new Promise((r) => setTimeout(r, 5));
                if (h.fails) throw new Error("sample failure");
                return {
                  attached: { "entity-detail": null, "entity-card": null },
                };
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
import type { ObjectFrame } from "./object-frame";
import { en as VERSIONS_EN } from "./versions-copy";

const FRAME: ObjectFrame = {
  full: "console",
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

let root: Root | null = null;
let host: HTMLElement;
let client: QueryClient;
/** Until nothing is read for a while (a loop never is: it stops at the cap). */
async function settle() {
  for (let quiet = 0, turns = 0; quiet < 6 && turns < 250; turns++) {
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    quiet = client.isFetching() === 0 ? quiet + 1 : 0;
  }
}

beforeEach(() => {
  h.asked = 0;
  h.fails = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient();
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

const open = async () => {
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <GoalObject id={h.GOAL} frame={FRAME} />
      </QueryClientProvider>
    )
  );
  await settle();
};

describe("a goal's Home that could not be read", () => {
  it("is said over the goal's normal version, which stays, and Try again reads it", async () => {
    await open();
    expect(host.textContent).toContain(VERSIONS_EN["page.unread"]);
    expect(host.textContent).toContain("Done when");
    // The page and the Home's menu read it: asked again once, not for ever.
    expect(h.asked).toBeLessThanOrEqual(2);
    h.fails = false;
    const again = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === VERSIONS_EN["page.retry"]
    );
    act(() => again!.click());
    await settle();
    expect(host.textContent).not.toContain(VERSIONS_EN["page.unread"]);
    expect(host.textContent).toContain("Done when");
  });

  it("the control: the same page with a read that answers says nothing of it", async () => {
    h.fails = false;
    await open();
    expect(host.textContent).not.toContain(VERSIONS_EN["page.unread"]);
    expect(host.textContent).toContain("Done when");
  });
});
