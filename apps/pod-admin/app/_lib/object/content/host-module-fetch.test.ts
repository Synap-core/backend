/**
 * The host modules read by sha (decision a2e3315c): the manifest names each
 * module's sha256, each module is downloaded ONCE per page from
 * `<POD_URL>/api/renderers/modules/<sha>` with the reader's session, and
 * every state keeps its meaning: NOT_FOUND on the manifest is "no bundle", a
 * failed download is FAILED (step modules), never "no bundle", and layers
 * read for another set are unusable, never a mix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPodAddress } from "../../../../lib/pod-address";

// The console knows its pod before any child mounts (`app/providers.tsx`); in the
// browser from the store, in a node test from the environment.
setPodAddress("https://pod.example.test");
process.env.POD_PUBLIC_URL = "https://pod.example.test";
import { FRAME_MODULE_TYPE } from "@synap-core/types/cell-bridge";

vi.mock("../../../../lib/trpc", () => ({
  trpc: {},
}));

import {
  fetchHostModule,
  forgetHostModuleDownloads,
  hostModulesRead,
  manifestFromWire,
  startHostModuleDownloads,
  type HostModuleManifest,
} from "./host-module-fetch";
import {
  forgetHostModules,
  hostModulesReadThroughManifest,
  hostModulesState,
  withKitLayers,
  type HostModuleManifestQuery,
} from "./use-host-modules";
import {
  answerModuleRequest,
  readModuleThroughManifest,
} from "./frame-module-door";

const sha = (c: string) => c.repeat(64);
const SOURCES: Record<string, string> = {
  react: "r",
  reactDom: "rd",
  reactDomClient: "rdc",
  jsxRuntime: "jsx",
  tokensCss: ":root{}",
  "kit:editor": "EDITOR",
};
const SHAS: Record<string, string> = {
  react: sha("1"),
  reactDom: sha("2"),
  reactDomClient: sha("3"),
  jsxRuntime: sha("4"),
  tokensCss: sha("5"),
  "kit:editor": sha("6"),
};
const BY_SHA = Object.fromEntries(
  Object.entries(SHAS).map(([m, s]) => [s, SOURCES[m]!])
);
const manifest = (setSha256 = "s1"): HostModuleManifest => ({
  setSha256,
  kitExports: ["Card"],
  modules: Object.entries(SHAS).map(([module, sha256]) => ({
    module,
    sha256,
  })),
});
const answered = (data: unknown): HostModuleManifestQuery => ({
  error: null,
  data,
  refetch: () => {},
});

/** A fetch that answers each module's source by the sha in its URL. */
const podFetch = () =>
  vi.fn(async (url: string | URL | Request) => {
    const s = String(url).split("/").pop()!;
    const source = BY_SHA[s];
    return source === undefined
      ? new Response("{}", { status: 404 })
      : new Response(source);
  });

/** Every download settled (a few turns: the fetch, the body, the publish). */
const settled = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  forgetHostModuleDownloads();
  forgetHostModules();
});
afterEach(() => vi.unstubAllGlobals());

describe("one download per module per page", () => {
  it("two concurrent needs of one sha make ONE fetch", async () => {
    const fetchSpy = podFetch();
    const [a, b] = await Promise.all([
      fetchHostModule(SHAS.react!, "https://p", fetchSpy),
      fetchHostModule(SHAS.react!, "https://p", fetchSpy),
    ]);
    expect([a, b]).toEqual(["r", "r"]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("two frames and the module door share the downloads of one set", async () => {
    const fetchSpy = podFetch();
    vi.stubGlobal("fetch", fetchSpy);
    // Two frames mount and start the base set; the module door asks a layer.
    startHostModuleDownloads(manifest(), null);
    startHostModuleDownloads(manifest(), null);
    await readModuleThroughManifest("kit:editor", async () => manifest());
    await readModuleThroughManifest("kit:editor", async () => manifest());
    await settled();
    // Five base modules and one layer: six requests, never more.
    expect(fetchSpy).toHaveBeenCalledTimes(6);
  });

  it("asks <POD_URL>/api/renderers/modules/<sha> with the reader's session", async () => {
    const fetchSpy = podFetch();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(fetchHostModule(SHAS.react!)).resolves.toBe("r");
    expect(fetchSpy).toHaveBeenCalledWith(
      `https://pod.example.test/api/renderers/modules/${SHAS.react}`,
      { credentials: "include" }
    );
  });

  it("a transient failure is tried again ONCE; a refusal is not", async () => {
    const busy = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("r"));
    await expect(fetchHostModule(sha("a"), "https://p", busy)).resolves.toBe(
      "r"
    );
    expect(busy).toHaveBeenCalledTimes(2);

    const down = vi.fn(async () => new Response("", { status: 502 }));
    await expect(
      fetchHostModule(sha("b"), "https://p", down)
    ).rejects.toMatchObject({ data: { httpStatus: 502 } });
    expect(down).toHaveBeenCalledTimes(2);

    const gone = vi.fn(async () => new Response("", { status: 404 }));
    await expect(
      fetchHostModule(sha("c"), "https://p", gone)
    ).rejects.toMatchObject({ data: { httpStatus: 404 } });
    expect(gone).toHaveBeenCalledTimes(1);
  });
});

describe("the states, through the manifest", () => {
  const baseState = (m: HostModuleManifest | null, query = answered(m)) =>
    hostModulesState(hostModulesReadThroughManifest(query, m, null));

  it("ready once every base module is downloaded; loading before", async () => {
    const m = manifest();
    expect(baseState(m)).toEqual({ state: "loading" });
    vi.stubGlobal("fetch", podFetch());
    startHostModuleDownloads(m, null);
    expect(baseState(m)).toEqual({ state: "loading" });
    await settled();
    expect(baseState(m)).toEqual({
      state: "ready",
      setSha256: "s1",
      kitExports: ["Card"],
      modules: {
        react: "r",
        reactDom: "rd",
        reactDomClient: "rdc",
        jsxRuntime: "jsx",
        tokensCss: ":root{}",
      },
    });
    // The base set never carries a layer.
    expect(
      (hostModulesRead(m, null).data?.modules ?? {})["kit:editor"]
    ).toBeUndefined();
  });

  it("one answer object per set once settled: the frame is built once", async () => {
    const m = manifest();
    vi.stubGlobal("fetch", podFetch());
    startHostModuleDownloads(m, ["kit:editor"]);
    await settled();
    const first = hostModulesRead(m, ["kit:editor"]).data;
    expect(first).toBeDefined();
    expect(hostModulesRead(m, ["kit:editor"]).data).toBe(first);
  });

  it("a failed download is FAILED (step modules), never 'no bundle'", async () => {
    const m = manifest();
    // The set was replaced after the manifest was read: the pod answers 404.
    const gone = vi.fn(async () => new Response("", { status: 404 }));
    await fetchHostModule(SHAS.react!, "https://p", gone).catch(() => {});
    expect(baseState(m)).toEqual({
      state: "failed",
      failure: { step: "modules", httpStatus: 404 },
      retry: expect.any(Function),
    });
    // No answer at all (the network): failed too, with no status.
    forgetHostModuleDownloads();
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await fetchHostModule(SHAS.react!, "https://p", offline).catch(() => {});
    expect(baseState(m)).toMatchObject({
      state: "failed",
      failure: { step: "modules" },
    });
  });

  it("a failed download stays failed for a new frame; Try again asks it again", async () => {
    const m = manifest();
    const gone = vi.fn(async () => new Response("", { status: 404 }));
    await fetchHostModule(SHAS.react!, "https://p", gone).catch(() => {});
    const fetchSpy = podFetch();
    vi.stubGlobal("fetch", fetchSpy);
    startHostModuleDownloads(m, null);
    await settled();
    expect(baseState(m).state).toBe("failed");
    expect(fetchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining(SHAS.react!),
      expect.anything()
    );
    const failed = baseState(m);
    if (failed.state !== "failed" || !failed.retry) throw new Error("no retry");
    failed.retry();
    await settled();
    expect(baseState(m).state).toBe("ready");
  });

  it("NOT_FOUND on the manifest is 'no bundle on this pod'", () => {
    const notFound = {
      error: { data: { code: "NOT_FOUND", httpStatus: 404 } },
      data: undefined,
      refetch: () => {},
    };
    expect(baseState(null, notFound)).toEqual({ state: "none" });
  });

  it("a manifest read that failed otherwise is failed, with its cause", () => {
    const busy = {
      error: { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
      data: undefined,
      refetch: () => {},
    };
    expect(baseState(null, busy)).toMatchObject({
      state: "failed",
      failure: { step: "modules", code: "INTERNAL_SERVER_ERROR" },
    });
  });

  it("an answer that is not a manifest is unusable, never 'no bundle'", () => {
    for (const data of [
      { setSha256: "s1" },
      { setSha256: "s1", modules: [{ module: "react", sha256: "nope" }] },
      null,
    ]) {
      const m = manifestFromWire(data);
      expect(m).toBeNull();
      expect(baseState(m, answered(data))).toEqual({
        state: "failed",
        failure: { step: "modules", unusable: true },
        retry: expect.any(Function),
      });
    }
  });

  it("layers read through ANOTHER set's manifest are unusable, never a mix", async () => {
    const m1 = manifest("s1");
    const m2 = manifest("s2");
    vi.stubGlobal("fetch", podFetch());
    startHostModuleDownloads(m1, null);
    startHostModuleDownloads(m2, ["kit:editor"]);
    await settled();
    const base = baseState(m1);
    expect(base.state).toBe("ready");
    expect(
      withKitLayers(
        base,
        ["editor"],
        hostModulesReadThroughManifest(answered(m2), m2, ["kit:editor"])
      )
    ).toMatchObject({
      state: "failed",
      failure: { step: "modules", unusable: true },
    });
    // The same set's layer joins the base.
    expect(
      withKitLayers(
        base,
        ["editor"],
        hostModulesReadThroughManifest(answered(m1), m1, ["kit:editor"])
      )
    ).toMatchObject({
      state: "ready",
      modules: { kitLayers: { editor: "EDITOR" } },
    });
  });
});

describe("the module door reads through the manifest", () => {
  it("answers the layer's source, from the shared download", async () => {
    const fetchSpy = podFetch();
    vi.stubGlobal("fetch", fetchSpy);
    const read = (name: string) =>
      readModuleThroughManifest(name, async () => manifest());
    await expect(
      answerModuleRequest("1", "kit:editor", "s1", read)
    ).resolves.toEqual({ type: FRAME_MODULE_TYPE, id: "1", source: "EDITOR" });
    expect(fetchSpy).toHaveBeenCalledWith(
      `https://pod.example.test/api/renderers/modules/${SHAS["kit:editor"]}`,
      { credentials: "include" }
    );
  });

  it("a failed download or an unusable manifest is an error, never an empty module", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 }))
    );
    const read = (name: string) =>
      readModuleThroughManifest(name, async () => manifest());
    const failed = await answerModuleRequest("2", "kit:editor", null, read);
    expect(failed).toMatchObject({ type: FRAME_MODULE_TYPE, id: "2" });
    expect("error" in failed && failed.error).toBeTruthy();
    expect("source" in failed).toBe(false);

    const broken = (name: string) =>
      readModuleThroughManifest(name, async () => ({ setSha256: "s1" }));
    const refused = await answerModuleRequest("3", "kit:editor", null, broken);
    expect("error" in refused && refused.error).toBeTruthy();
  });
});
