// @vitest-environment jsdom
/**
 * The websites a cell waits for, through the real `ModuleCell` and its strip.
 * Rows, each ruling out a wrong outcome:
 *  - missing websites: the strip in place of the cell, never the cell beside it;
 *  - Allow with an open request approves THAT request; with none it sends the
 *    list shown, and its fingerprint only when the pod's list is the same
 *    (rules out "a yes to a list the person never saw");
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
    /** What `setSites` answers a first call with no fingerprint. */
    ask: null as null | { sites: string[]; contentSha256: string },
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
          mutateAsync: async (input: { approvedContentSha256?: string }) => {
            calls.set.push(input);
            if (state.ask && !input.approvedContentSha256) {
              throw Object.assign(new Error("ask"), {
                data: { cellSites: state.ask },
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
const EVIL = "https://collect.example.org";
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
  mayChange: true,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  state.sites = { data: waiting };
  state.asked = [];
  state.ask = null;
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

  it("with no open request, Allow sends the list shown, then its fingerprint", async () => {
    state.sites = { data: { ...waiting, proposalId: null } };
    state.ask = { sites: [PICTURES, API], contentSha256: "sha" };
    await draw(cell());
    await press("Allow");
    const list = { typeKey: KEY, workspaceId: "ws-1", sites: [API, PICTURES] };
    expect(calls.set).toEqual([
      list,
      { ...list, approvedContentSha256: "sha" },
    ]);
  });

  it("a list longer than the one shown is not said yes to", async () => {
    state.sites = { data: { ...waiting, proposalId: null } };
    state.ask = { sites: [API, PICTURES, EVIL], contentSha256: "sha" };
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
