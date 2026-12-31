// @vitest-environment jsdom
/**
 * The bar's parts, asked for together (`command-bar-warmup.tsx`).
 *
 * Rows, each ruling out a wrong outcome:
 *  - with the last bar's parts remembered, the cell's code, the base modules
 *    and its kit layers are all asked while the SLOT is still read (rules out
 *    "each part waits for the one before it");
 *  - a layer the pod's set no longer has is not asked for (rules out "a stale
 *    memory fails the bar");
 *  - with nothing remembered nothing is asked early, and once the frame is
 *    ready the early reads are gone;
 *  - a memory that is not one, or a closed storage, is none; a local pack's
 *    cell is never remembered.
 *
 * Stood in: tRPC, the module door (`fetch`), the frame and pod admin's bar.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  cells: [] as string[],
  manifest: undefined as unknown,
  manifestReads: 0,
}));

vi.mock("../../../lib/pod-address", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/pod-address")>()),
  podUrl: () => "https://pod.test",
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    widgetDefinitions: {
      get: {
        useQuery: (input: { typeKey: string }) => {
          h.cells.push(input.typeKey);
          return {
            data: undefined,
            error: null,
            isLoading: true,
            refetch() {},
          };
        },
      },
    },
    renderers: {
      hostModuleManifest: {
        useQuery: () => {
          h.manifestReads += 1;
          return { data: h.manifest, error: null, refetch() {} };
        },
      },
    },
  },
}));
vi.mock("../../(admin)/components/search-modal", () => ({
  SearchModal: () => null,
}));

import { forgetHostModuleDownloads } from "../object/content/host-module-fetch";
import type { CommandBarFrameState } from "./command-bar-frame";
import type { CommandBarSlot } from "./command-bar-slot";
import {
  rememberCommandBarParts,
  rememberedCommandBarParts,
} from "./command-bar-warmup";
import { ResolvedCommandBar } from "./resolved-command-bar";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "cell:synap-renderers:command-bar";
const sha = (n: number) => n.toString(16).padStart(64, "0");
const NAMES = ["react", "kit", "kit:command-palette", "kit:editor"];
const NO_ITEMS = { items: [], run() {} };
const PAGE = { workspaceId: null, projectId: null, anchor: null };

let root: Root | null = null;
let asked: string[] = [];

beforeEach(() => {
  asked = [];
  h.cells = [];
  h.manifestReads = 0;
  h.manifest = {
    setSha256: "s1",
    kitExports: [],
    modules: NAMES.map((module, i) => ({ module, sha256: sha(i + 1) })),
  };
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(NAMES[parseInt(url.split("/").pop()!, 16) - 1]!);
    return new Response("export default 1;");
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  window.localStorage.clear();
  forgetHostModuleDownloads();
  vi.unstubAllGlobals();
});

async function drawBar(slot: CommandBarSlot) {
  const report: { set: (s: CommandBarFrameState) => void } = { set() {} };
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ResolvedCommandBar
        isOpen={false}
        onClose={() => {}}
        usePageContextSeam={() => PAGE}
        useScopeSeam={(page) => page}
        usePagesSeam={() => []}
        useItemsSeam={() => NO_ITEMS}
        useSlot={() => slot}
        Frame={(props) => {
          report.set = props.onState;
          return null;
        }}
      />
    )
  );
  return report;
}

describe("the bar's parts are asked together", () => {
  it("while the slot is still read: the cell, the base modules and its layers", async () => {
    rememberCommandBarParts({ cellKey: KEY, kitLayers: ["command-palette"] });
    await drawBar({ kind: "loading" });
    expect(h.cells).toContain(KEY);
    expect([...asked].sort()).toEqual(["kit", "kit:command-palette", "react"]);
  });

  it("a layer the set no longer has is left out", async () => {
    rememberCommandBarParts({ cellKey: KEY, kitLayers: ["gone"] });
    await drawBar({ kind: "loading" });
    expect([...asked].sort()).toEqual(["kit", "react"]);
  });

  it("with nothing remembered, nothing is asked early", async () => {
    await drawBar({ kind: "loading" });
    expect(h.cells).toEqual([]);
    expect(h.manifestReads).toBe(0);
    expect(asked).toEqual([]);
  });

  it("once the frame is ready, the early reads are gone", async () => {
    rememberCommandBarParts({ cellKey: KEY, kitLayers: [] });
    const frame = await drawBar({ kind: "cell", cellKey: KEY });
    expect(h.manifestReads).toBeGreaterThan(0);
    await act(async () => frame.set("ready"));
    const before = h.manifestReads;
    await act(async () => frame.set("ready"));
    expect(h.manifestReads).toBe(before);
  });
});

describe("what the last bar left", () => {
  it("comes back as it was", () => {
    const parts = { cellKey: KEY, kitLayers: ["command-palette"] };
    rememberCommandBarParts(parts);
    expect(rememberedCommandBarParts()).toEqual(parts);
  });

  it.each([
    "",
    "not json",
    "3",
    "{}",
    '{"cellKey":"a"}',
    '{"cellKey":1,"kitLayers":[]}',
  ])("%j is no memory", (stored) => {
    window.localStorage.setItem("synap:command-bar-parts", stored);
    expect(rememberedCommandBarParts()).toBeNull();
  });

  it("a closed storage is no memory, and never throws", () => {
    const closed = {
      getItem() {
        throw new Error("closed");
      },
      setItem() {
        throw new Error("closed");
      },
    } as unknown as Storage;
    expect(rememberedCommandBarParts(closed)).toBeNull();
    expect(() =>
      rememberCommandBarParts({ cellKey: KEY, kitLayers: [] }, closed)
    ).not.toThrow();
  });

  it("a local pack's cell is never kept", () => {
    rememberCommandBarParts({ cellKey: "local:mine:bar", kitLayers: [] });
    expect(rememberedCommandBarParts()).toBeNull();
  });
});
