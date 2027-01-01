// @vitest-environment jsdom
/**
 * The websites a cell waits for, through the real `ModuleCell` and its strip.
 * Rows, each ruling out a wrong outcome:
 *  - an open request: the strip in place of the cell, never the cell beside it;
 *  - no open request (declined, or taken back): the cell runs, its frame's own
 *    policy without the blocked website, and Allow is one quiet line;
 *  - Allow with an open request approves THAT request; with none it sends the
 *    list shown with the fingerprint read with it, and a refusal is never
 *    answered with another (rules out "a yes to what the person never saw");
 *  - someone who may not allow reads who can, with no button;
 *  - nothing missing, or a failed read: the cell runs;
 *  - a cell under review asks nothing;
 *  - the cell's page: Take back sends what is left.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { state, calls } = vi.hoisted(() => ({
  state: {
    sites: {} as Record<string, unknown>,
    asked: [] as unknown[],
    /** `setSites` refuses, naming what it would take now. */
    refuse: null as null | { sites: string[]; contentSha256: string },
  },
  calls: { approve: [] as unknown[], set: [] as unknown[] },
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {},
      widgetDefinitions: {
        sites: { invalidate: () => {} },
        get: { invalidate: () => {} },
      },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    widgetDefinitions: {
      sites: {
        useQuery: (input: unknown) => {
          state.asked.push(input);
          return {
            isLoading: false,
            isError: false,
            refetch() {},
            ...state.sites,
          };
        },
      },
      setSites: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            calls.set.push(input);
            if (state.refuse) {
              throw Object.assign(new Error("ask"), {
                data: { cellSites: state.refuse },
              });
            }
          },
        }),
      },
    },
  },
}));
vi.mock("../../presence/use-approve", () => ({
  useApproveProposal: (on: { onSuccess?: () => void }) => ({
    isPending: false,
    mutate: (input: unknown) => {
      calls.approve.push(input);
      on.onSuccess?.();
    },
  }),
}));
vi.mock("./use-host-modules", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHostModules: () => ({
    state: "ready",
    modules: {
      react: "r",
      reactDom: "rd",
      reactDomClient: "rdc",
      jsxRuntime: "jsx",
      tokensCss: ":root{}",
    },
  }),
}));

import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { CellSitesList, mayNeedSites } from "./cell-sites";
import { ModuleCell } from "./rendered-object";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const API = "https://api.tvmaze.com";
const PICTURES = "https://static.tvmaze.com";
const NOTE =
  "These websites can receive what the cell reads on your pod: your deal records.";
const KEY = "generated:random-episode";
const SOURCE = {
  code: `export default function C() { fetch("${API}/x"); return null; }`,
  workspaceId: "ws-1",
};
const waiting = {
  allowed: [] as string[],
  missing: [API, PICTURES],
  proposalId: "p-1" as string | null,
  note: NOTE,
  contentSha256: "sha-shown",
  mayChange: true,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  state.sites = { data: waiting };
  state.asked = [];
  state.refuse = null;
  calls.approve = [];
  calls.set = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const draw = (el: ReactElement) => act(async () => root.render(el));
const cell = (extra: Record<string, unknown> = {}) => (
  <ModuleCell
    source={SOURCE}
    identity={{ typeKey: KEY }}
    title="Random episode"
    {...extra}
  />
);
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );
const press = (name: string) =>
  act(async () => {
    button(name)!.click();
  });

describe("a cell that waits for websites", () => {
  it("draws the strip in its place, naming the websites and what they could receive", async () => {
    await draw(cell());
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.textContent).toContain(
      "Waits for you to allow api.tvmaze.com, static.tvmaze.com"
    );
    expect(host.textContent).toContain(NOTE);
    // Asked of the cell's own space.
    expect(state.asked[0]).toEqual({ typeKey: KEY, workspaceId: "ws-1" });
  });

  it("Allow approves the open request", async () => {
    await draw(cell());
    await press("Allow");
    expect(calls.approve).toEqual([{ proposalId: "p-1" }]);
    expect(calls.set).toEqual([]);
  });

  it("after a no, the cell runs with only what is allowed in its frame's policy, and Allow stays quiet", async () => {
    state.sites = {
      data: {
        ...waiting,
        allowed: [API],
        missing: [PICTURES],
        proposalId: null,
      },
    };
    await draw(cell({ source: { ...SOURCE, externalHosts: [API] } }));
    const frame = host.querySelector("iframe")!;
    const policy =
      /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(
        frame.getAttribute("srcdoc")!
      )![1]!;
    expect(policy).toContain(API);
    expect(policy).not.toContain(PICTURES);
    expect(host.textContent).toContain(
      "Blocked for this cell: static.tvmaze.com"
    );
    expect(host.textContent).not.toContain("Waits for");
  });

  it("new code that still names a website it was allowed before: the cell says it is blocked, with Allow beside it", async () => {
    // What the pod answers after a save that said nothing about the list.
    state.sites = {
      data: { ...waiting, missing: [API], proposalId: null },
    };
    await draw(cell());
    expect(host.querySelector("iframe")).not.toBeNull();
    expect(host.textContent).toContain("Blocked for this cell: api.tvmaze.com");
    expect(button("Allow")).toBeDefined();
  });

  it("with no open request, Allow sends the list shown and the fingerprint read with it", async () => {
    state.sites = { data: { ...waiting, proposalId: null } };
    await draw(cell());
    await press("Allow");
    expect(calls.set).toEqual([
      {
        typeKey: KEY,
        workspaceId: "ws-1",
        sites: [API, PICTURES],
        approvedContentSha256: "sha-shown",
      },
    ]);
  });

  it("a refusal is said, and never answered with a newer fingerprint", async () => {
    state.sites = { data: { ...waiting, proposalId: null } };
    state.refuse = { sites: [API, PICTURES], contentSha256: "sha-newer" };
    await draw(cell());
    await press("Allow");
    expect(calls.set).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("someone who may not allow it reads who can", async () => {
    state.sites = { data: { ...waiting, mayChange: false } };
    await draw(cell());
    expect(host.textContent).toContain("owner or admin of this space");
    expect(button("Allow")).toBeUndefined();
  });

  it.each([
    ["nothing is missing", { data: { ...waiting, missing: [] } }],
    ["the read failed", { data: undefined, isError: true }],
  ])("%s: the cell runs", async (_what, answer) => {
    state.sites = answer;
    await draw(cell());
    expect(host.querySelector("iframe")).not.toBeNull();
    expect(host.textContent).not.toContain("Waits for");
  });

  it("a cell under review asks nothing", async () => {
    await draw(cell({ review: { runWithMyData: false } }));
    expect(state.asked).toEqual([]);
    expect(host.querySelector("iframe")).not.toBeNull();
  });
});

it("only an agent's cell, or code naming a website it may not reach, is asked about", () => {
  const plain = { ...SOURCE, code: "export default () => null" };
  expect(mayNeedSites(KEY, plain)).toBe(true);
  expect(mayNeedSites("cell:synap-renderers:board", plain)).toBe(false);
  expect(mayNeedSites("my-cell", SOURCE)).toBe(true);
  expect(mayNeedSites("my-cell", { ...SOURCE, externalHosts: [API] })).toBe(
    false
  );
});

describe("the websites on the cell's page", () => {
  it("Take back sends what is left", async () => {
    state.sites = {
      data: { ...waiting, allowed: [API, PICTURES], missing: [] },
    };
    await draw(<CellSitesList typeKey={KEY} workspaceId={null} />);
    expect(host.textContent).toContain(NOTE);
    await press("Take back static.tvmaze.com");
    expect(calls.set).toEqual([
      { typeKey: KEY, workspaceId: null, sites: [API] },
    ]);
  });

  it("a reader sees them with no button, and a failed read says so", async () => {
    state.sites = {
      data: { ...waiting, allowed: [API], missing: [], mayChange: false },
    };
    await draw(<CellSitesList typeKey={KEY} workspaceId={null} />);
    expect(host.textContent).toContain("api.tvmaze.com");
    expect(host.querySelector("button")).toBeNull();
    state.sites = { data: undefined, isError: true };
    await draw(<CellSitesList typeKey={KEY} workspaceId="ws-2" />);
    expect(host.textContent).toContain("Couldn’t read which websites");
  });
});
