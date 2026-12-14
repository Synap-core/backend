/**
 * The bundle's host modules: a full answer is cached by its set sha,
 * NOT_FOUND is "no bundle", and anything else (a failure, an answer without
 * React) is FAILED, never "no bundle". The reads through the manifest and the
 * shared downloads (decision a2e3315c) are in `host-module-fetch.test.ts`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setPodAddress } from "../../../../lib/pod-address";

// The console knows its pod before any child mounts (`app/providers.tsx`); in the
// browser from the store, in a node test from the environment.
setPodAddress("https://pod.example.test");
process.env.POD_PUBLIC_URL = "https://pod.example.test";
import { RENDERER_BUNDLE_MAX_KIT_LAYERS } from "@synap-core/types/renderables";

/** What the pod's manifest names (module → sha256) and the page's mocked read of it. */
const pod = vi.hoisted(() => ({
  manifest: { data: undefined as unknown },
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    renderers: {
      hostModuleManifest: {
        useQuery: () => ({
          error: null,
          data: pod.manifest.data,
          refetch: () => {},
        }),
      },
    },
  },
}));

import {
  cachedHostModules,
  forgetHostModules,
  HOST_MODULES_READ_RETRIES,
  hostModulesFromWire,
  hostModulesState,
  kitLayersReached,
  kitLayersReadRefusal,
  kitLayersToRead,
  retryHostModulesRead,
  useHostModules,
  withKitLayers,
  type HostModulesState,
} from "./use-host-modules";
import {
  fetchHostModule,
  forgetHostModuleDownloads,
} from "./host-module-fetch";

const MODULES = {
  react: "r",
  reactDom: "rd",
  reactDomClient: "rdc",
  jsxRuntime: "jsx",
  tokensCss: ":root{}",
};
const ok = (data: unknown) => ({ isLoading: false, error: null, data });

beforeEach(() => {
  forgetHostModules();
  forgetHostModuleDownloads();
});

describe("hostModulesFromWire", () => {
  it("takes sources as strings or as stored rows ({ source, sha256 })", () => {
    expect(
      hostModulesFromWire({
        ...MODULES,
        react: { source: "r", sha256: "x" },
        kit: { source: "k", sha256: "y" },
      })
    ).toEqual({ ...MODULES, kit: "k" });
  });

  it("a set without React (or without tokens) is not a set", () => {
    const { react: _r, ...noReact } = MODULES;
    expect(hostModulesFromWire(noReact)).toBeNull();
    const { tokensCss: _t, ...noTokens } = MODULES;
    expect(hostModulesFromWire(noTokens)).toBeNull();
  });
});

describe("hostModulesState", () => {
  it("a full answer is ready, and cached under its sha", () => {
    const state = hostModulesState(
      ok({
        notModified: false,
        setSha256: "s1",
        modules: MODULES,
        kitExports: ["Card"],
      })
    );
    expect(state).toEqual({
      state: "ready",
      setSha256: "s1",
      modules: MODULES,
      kitExports: ["Card"],
    });
    expect(cachedHostModules()?.setSha256).toBe("s1");
  });

  it("NOT_FOUND is 'no bundle on this pod'", () => {
    expect(
      hostModulesState({
        isLoading: false,
        error: { data: { code: "NOT_FOUND" } },
        data: undefined,
      })
    ).toEqual({ state: "none" });
  });

  it("any other failure, or a broken answer, is failed with its retry", () => {
    const retry = () => {};
    expect(
      hostModulesState({
        isLoading: false,
        error: { data: { code: "INTERNAL_SERVER_ERROR" } },
        data: undefined,
        retry,
      })
    ).toEqual({
      state: "failed",
      failure: { step: "modules", code: "INTERNAL_SERVER_ERROR" },
      retry,
    });
    expect(
      hostModulesState(ok({ notModified: false, setSha256: "s1", modules: {} }))
        .state
    ).toBe("failed");
    expect(hostModulesState(ok(null)).state).toBe("failed");
  });

  it("loading while the read is in flight", () => {
    expect(
      hostModulesState({ isLoading: true, error: null, data: undefined })
    ).toEqual({ state: "loading" });
  });

  it("a failure carries its cause: the code and status, or an unusable answer", () => {
    expect(
      hostModulesState({
        isLoading: false,
        error: { data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 } },
        data: undefined,
      })
    ).toEqual({
      state: "failed",
      failure: {
        step: "modules",
        code: "SERVICE_UNAVAILABLE",
        httpStatus: 503,
      },
    });
    for (const answer of [
      null,
      { notModified: false, setSha256: "s1", modules: {} },
    ]) {
      expect(hostModulesState(ok(answer))).toEqual({
        state: "failed",
        failure: { step: "modules", unusable: true },
      });
    }
  });
});

describe("retryHostModulesRead — a transient failure is read again ONCE", () => {
  const busy = { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } };

  it("one retry, named, never a loop", () => {
    expect(HOST_MODULES_READ_RETRIES).toBe(1);
    expect(retryHostModulesRead(0, busy)).toBe(true);
    expect(retryHostModulesRead(1, busy)).toBe(false);
    expect(retryHostModulesRead(5, busy)).toBe(false);
  });

  it("no answer at all (the network) is transient; a refusal is not", () => {
    const timeout = { data: { code: "GATEWAY_TIMEOUT" } };
    const noBundle = { data: { code: "NOT_FOUND" } };
    const refused = { data: { code: "FORBIDDEN", httpStatus: 403 } };
    expect(retryHostModulesRead(0, new Error("Failed to fetch"))).toBe(true);
    expect(retryHostModulesRead(0, timeout)).toBe(true);
    // No bundle on this pod: the same answer on every try, shown at once.
    expect(retryHostModulesRead(0, noBundle)).toBe(false);
    expect(retryHostModulesRead(0, refused)).toBe(false);
  });
});

describe("withKitLayers — a cell's kit layers, read on demand", () => {
  const ready = () =>
    hostModulesState(
      ok({
        notModified: false,
        setSha256: "s1",
        modules: MODULES,
        kitExports: [],
      })
    );

  it("no layer asked: the base set, unchanged", () => {
    const base = ready();
    expect(
      withKitLayers(base, [], { isLoading: true, error: null, data: undefined })
    ).toBe(base);
  });

  it("the layer joins the base set under its name", () => {
    const state = withKitLayers(
      ready(),
      ["editor"],
      ok({
        setSha256: "s1",
        modules: { "kit:editor": "EDITOR" },
      })
    );
    expect(state).toMatchObject({
      state: "ready",
      modules: { ...MODULES, kitLayers: { editor: "EDITOR" } },
    });
  });

  it("a layer read for another set is unusable, never a mix of two sets", () => {
    expect(
      withKitLayers(
        ready(),
        ["editor"],
        ok({
          setSha256: "s2",
          modules: { "kit:editor": "EDITOR" },
        })
      )
    ).toMatchObject({
      state: "failed",
      failure: { step: "modules", unusable: true },
    });
  });

  it("a failed layer read is failed (step modules); no bundle is none", () => {
    expect(
      withKitLayers(ready(), ["editor"], {
        isLoading: false,
        error: { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
        data: undefined,
      })
    ).toMatchObject({ state: "failed", failure: { step: "modules" } });
    expect(
      withKitLayers(ready(), ["editor"], {
        isLoading: false,
        error: { data: { code: "NOT_FOUND" } },
        data: undefined,
      })
    ).toEqual({ state: "none" });
  });

  it("a layer the set lacks is left out (the frame then names it missing)", () => {
    const state = withKitLayers(
      ready(),
      ["editor"],
      ok({ setSha256: "s1", modules: {} })
    );
    expect(state).toMatchObject({ state: "ready", modules: { kitLayers: {} } });
  });
});

describe("kitLayersToRead — the layers a cell reaches (frame contract 26)", () => {
  const KIT =
    'import { Icon } from "@synap/kit/shared";\nexport const Card = Icon;';
  const BOARD = 'import { Card } from "@synap/kit";\nexport default Card;';
  const DOCUMENT =
    'import { Editor } from "@synap/kit/editor";\nexport default Editor;';

  it("a cell naming only the kit reads the layer the kit imports, once the kit is known", () => {
    expect(kitLayersToRead(BOARD, undefined)).toEqual([]);
    expect(kitLayersToRead(BOARD, KIT)).toEqual(["shared"]);
  });

  it("a layer's own imports are read once that layer is", () => {
    expect(kitLayersToRead(DOCUMENT, KIT)).toEqual(["editor"]);
    expect(
      kitLayersToRead(DOCUMENT, KIT, {
        editor:
          'import { Doc } from "@synap/kit/shared";\nexport const Editor = Doc;',
      })
    ).toEqual(["editor", "shared"]);
  });

  it("a cell that imports nothing of the kit reads no layer", () => {
    expect(kitLayersToRead("export default () => null;", KIT)).toEqual([]);
  });

  it("kitLayersReached follows the reads to a fixed point", () => {
    const sources: Record<string, string> = {
      editor: 'import"@synap/kit/shared";',
      shared: 'import"@synap/kit/deep";',
      deep: "export const D = 1;",
    };
    expect(kitLayersReached(DOCUMENT, undefined, (l) => sources[l])).toEqual([
      "deep",
      "editor",
      "shared",
    ]);
    expect(kitLayersReached(DOCUMENT, undefined, () => undefined)).toEqual([
      "editor",
    ]);
  });

  it("a layer named like an Object property (constructor) is read as absent, never from the prototype", () => {
    const base = hostModulesState(
      ok({ notModified: false, setSha256: "s1", modules: MODULES })
    );
    const state = withKitLayers(base, ["constructor"], {
      isLoading: false,
      error: null,
      data: { setSha256: "s1", modules: {} },
    });
    expect(state).toMatchObject({ state: "ready", modules: { kitLayers: {} } });
  });

  it(`more layers than a bundle carries (${RENDERER_BUNDLE_MAX_KIT_LAYERS}) is refused, saying so`, () => {
    const names = Array.from(
      { length: RENDERER_BUNDLE_MAX_KIT_LAYERS + 1 },
      (_, i) => `l${i}`
    );
    expect(
      kitLayersReadRefusal(names.slice(0, RENDERER_BUNDLE_MAX_KIT_LAYERS))
    ).toBe(null);
    expect(kitLayersReadRefusal(names)).toMatchObject({
      step: "modules",
      message: expect.stringMatching(
        /13 kit layers; a bundle carries at most 12/
      ),
    });
  });
});

describe("useHostModules — the set a frame draws from, layers reached transitively", () => {
  const EDITOR_CELL =
    'import { Editor } from "@synap/kit/editor";\nexport default Editor;';
  const sha = (n: number) => n.toString(16).padStart(64, "0");
  let sources: Record<string, string>;
  let shas: Record<string, string>;

  /** Download these modules of the manifest, as the page's effect would have. */
  async function downloaded(...modules: string[]) {
    const bySha = new Map(
      Object.entries(shas).map(([m, h]) => [h, sources[m]!])
    );
    const fakeFetch = (async (url: string) => ({
      ok: true,
      text: async () => bySha.get(url.split("/").pop()!)!,
    })) as unknown as typeof fetch;
    await Promise.all(
      modules.map((m) => fetchHostModule(shas[m]!, "http://pod", fakeFetch))
    );
  }
  const BASE = [
    "react",
    "reactDom",
    "reactDomClient",
    "jsxRuntime",
    "tokensCss",
    "kit",
  ];

  function drawnOnce(code: string): HostModulesState {
    let state: HostModulesState | undefined;
    function Probe() {
      state = useHostModules(true, code);
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    return state!;
  }

  beforeEach(() => {
    sources = {
      ...MODULES,
      kit: "export const Card = 1;",
      "kit:editor":
        'import{Doc}from"@synap/kit/shared";export const Editor = Doc;',
      "kit:shared": "export const Doc = 1;",
    };
    shas = Object.fromEntries(
      Object.keys(sources).map((m, i) => [m, sha(i + 1)])
    );
    pod.manifest.data = {
      setSha256: "s1",
      kitExports: [],
      modules: Object.entries(shas).map(([module, sha256]) => ({
        module,
        sha256,
      })),
    };
  });

  it("LOADING while the layer the code names is not downloaded", async () => {
    await downloaded(...BASE);
    expect(drawnOnce(EDITOR_CELL)).toEqual({ state: "loading" });
  });

  it("a downloaded layer that imports a layer not downloaded yet is LOADING, never a ready set missing it", async () => {
    await downloaded(...BASE, "kit:editor");
    expect(drawnOnce(EDITOR_CELL)).toEqual({ state: "loading" });
  });

  it("once every reached layer is downloaded, the set is ready with all of them", async () => {
    await downloaded(...BASE, "kit:editor", "kit:shared");
    expect(drawnOnce(EDITOR_CELL)).toMatchObject({
      state: "ready",
      modules: {
        kitLayers: {
          editor: sources["kit:editor"],
          shared: "export const Doc = 1;",
        },
      },
    });
  });

  it("a layer the base kit imports is read for a cell that names only the kit", async () => {
    sources.kit = 'import{Doc}from"@synap/kit/shared";export const Card = Doc;';
    await downloaded(...BASE, "kit:shared");
    expect(
      drawnOnce('import { Card } from "@synap/kit";\nexport default Card;')
    ).toMatchObject({
      state: "ready",
      modules: { kitLayers: { shared: "export const Doc = 1;" } },
    });
  });

  it("a cell reaching more layers than a bundle carries fails, saying so", async () => {
    await downloaded(...BASE);
    const code = Array.from(
      { length: RENDERER_BUNDLE_MAX_KIT_LAYERS + 1 },
      (_, i) => `import "@synap/kit/l${i}";`
    ).join("\n");
    expect(drawnOnce(code)).toMatchObject({
      state: "failed",
      failure: { step: "modules", unusable: true },
    });
  });
});
