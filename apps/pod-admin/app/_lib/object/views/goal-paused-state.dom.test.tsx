// @vitest-environment jsdom
/**
 * A PAUSED goal with sessions waiting on the person: the header, the rail and
 * the body tell ONE story (pod task 4d928cad). Before, the header said Paused
 * while the body said "No open job is filed in this goal". A long purpose is
 * clamped, and the page's own words come from its catalog.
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
  status: "paused",
  french: false,
}));

vi.mock("../../../../lib/trpc", () => {
  const goal = () => ({
    id: h.GOAL,
    projectId: h.PROJECT,
    name: "Fix the onboarding",
    status: h.status,
    verdict: null,
    verdictReason: null,
    direction: "A very long purpose. ".repeat(60),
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
  });
  const waiting = {
    id: "s1",
    status: "active",
    title: "Answer the question",
    unitFacts: { owedFromYou: 1 },
  };
  const answers = (): Record<string, unknown> => ({
    "tracks.get": goal(),
    "users.me": { id: h.ME },
    "projects.get": {
      project: { id: h.PROJECT, name: "Launch", workspaceId: null },
      pillars: [],
    },
    "projects.outputs": { items: [], nextCursor: null, truncated: false },
    "lifecycle.statusOf": [],
    "focusSessions.list": [waiting],
    "workspaces.list": [],
    "renderers.status": {
      bundle: null,
      defaults: {},
      installed: [],
      packs: [],
      choices: { default: null, types: {} },
    },
    "profiles.getEffectiveRenderers": {
      attached: { "entity-detail": null, "entity-card": null },
    },
  });
  const door = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils") return () => door("utils");
        if (key === "useMutation")
          return () => ({ isPending: false, mutateAsync: async () => ({}) });
        if (key === "useQuery")
          return () => ({
            data: answers()[path],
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
vi.mock("../../../../lib/i18n/locale-provider", async (importOriginal) => {
  const real = await importOriginal<
    typeof import("../../../../lib/i18n/locale-provider")
  >();
  return {
    ...real,
    useT: (catalogs: { en: Record<string, string>; fr: Record<string, string> }) => {
      const base = real.useT(catalogs as never) as (
        k: string,
        v?: Record<string, unknown>
      ) => string;
      return h.french
        ? (k: string, v?: Record<string, unknown>) => {
            const raw = catalogs.fr[k];
            return raw && !v ? raw : base(k, v);
          }
        : base;
    },
  };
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
import { en } from "./goal-work-copy";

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
  h.status = "paused";
  h.french = false;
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

describe("a paused goal with sessions waiting on the person", () => {
  it("never says no job is filed: the body and the rail agree with the header", async () => {
    await open();
    const text = host.textContent ?? "";
    expect(text).not.toContain(en["goal.work.empty"]);
    expect(text).toContain(en["goal.work.emptyPausedWaits"]);
    const note = host.querySelector('[data-testid="goal-paused-note"]');
    expect(note?.textContent).toBe(en["goal.rail.paused"]);
  });

  it("clamps a long purpose and keeps the whole text reachable", async () => {
    await open();
    const purpose = host.querySelector('[data-testid="goal-purpose"]');
    expect(purpose?.className).toContain("line-clamp-3");
    expect(purpose?.getAttribute("title")?.length).toBeGreaterThan(500);
  });

  it("a live goal with the same waits says only that they wait on the person", async () => {
    h.status = "active";
    await open();
    const text = host.textContent ?? "";
    expect(text).toContain(en["goal.work.emptyWaits"]);
    expect(text).not.toContain(en["goal.work.emptyPausedWaits"]);
    expect(host.querySelector('[data-testid="goal-paused-note"]')).toBeNull();
  });

  it("speaks French from the catalog, not from the source", async () => {
    h.french = true;
    await open();
    const text = host.textContent ?? "";
    expect(text).toContain(fr["goal.fact.project"]);
    expect(text).not.toContain("Kind of work");
  });
});
