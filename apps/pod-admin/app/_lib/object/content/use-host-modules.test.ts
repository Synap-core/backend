/**
 * The bundle's host modules: a full answer is cached by its set sha, a
 * `notModified` answer is served from that cache only when it names the
 * cached set, NOT_FOUND is "no bundle", and anything else (a failure, an
 * answer without React) is FAILED, never "no bundle".
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RENDERER_BUNDLE_MAX_KIT_LAYERS,
  RENDERER_HOST_MODULES_READ_MAX,
} from "@synap-core/types/renderables";

/**
 * What the pod answers (the base set, and each kit layer by module name) and
 * which layer reads this page already holds (the query cache): a layer read
 * not cached yet is still LOADING.
 */
const pod = vi.hoisted(() => ({
  kit: "export const Card = 1;",
  layers: {} as Record<string, string>,
  cached: new Set<string>(),
  reads: [] as string[][],
}));
vi.mock("../../../../lib/trpc", () => {
  const done = { isLoading: false, error: null, refetch: () => {} };
  const answer = (modules: string[]) => ({
    setSha256: "s1",
    modules: Object.fromEntries(
      modules
        .filter((m) => Object.prototype.hasOwnProperty.call(pod.layers, m))
        .map((m) => [m, pod.layers[m]])
    ),
  });
  return {
    trpc: {
      useUtils: () => ({
        renderers: {
          hostModules: {
            getData: (input: { modules: string[] }) =>
              input.modules.every((m) => pod.cached.has(m))
                ? answer(input.modules)
                : undefined,
          },
        },
      }),
      useQueries: (
        fn: (q: {
          renderers: { hostModules: (input: { modules: string[] }) => unknown };
        }) => unknown[]
      ) =>
        fn({
          renderers: {
            hostModules: (input) => {
              pod.reads.push(input.modules);
              return input.modules.every((m) => pod.cached.has(m))
                ? {
                    ...done,
                    status: "success",
                    dataUpdatedAt: 1,
                    errorUpdatedAt: 0,
                    data: answer(input.modules),
                  }
                : {
                    ...done,
                    isLoading: true,
                    status: "pending",
                    dataUpdatedAt: 0,
                    errorUpdatedAt: 0,
                    data: undefined,
                  };
            },
          },
        }),
      renderers: {
        hostModules: {
          useQuery: (_input: unknown, opts: { enabled?: boolean }) =>
            opts?.enabled === false
              ? { ...done, data: undefined }
              : {
                  ...done,
                  data: {
                    notModified: false,
                    setSha256: "s1",
                    modules: {
                      react: "r",
                      reactDom: "rd",
                      reactDomClient: "rdc",
                      jsxRuntime: "jsx",
                      tokensCss: ":root{}",
                      kit: pod.kit,
                    },
                    kitExports: [],
                  },
                },
        },
      },
    },
  };
});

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
  withKitLayerReads,
  withKitLayers,
  type HostModulesState,
} from "./use-host-modules";

const MODULES = {
  react: "r",
  reactDom: "rd",
  reactDomClient: "rdc",
  jsxRuntime: "jsx",
  tokensCss: ":root{}",
};
const ok = (data: unknown) => ({ isLoading: false, error: null, data });

beforeEach(() => forgetHostModules());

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

  it("notModified is served from the cache when it names the cached set", () => {
    hostModulesState(
      ok({ notModified: false, setSha256: "s1", modules: MODULES })
    );
    const state = hostModulesState(ok({ notModified: true, setSha256: "s1" }));
    expect(state).toMatchObject({
      state: "ready",
      setSha256: "s1",
      modules: MODULES,
    });
  });

  it("notModified for ANOTHER set (or with no cache) is failed, not stale modules", () => {
    expect(
      hostModulesState(ok({ notModified: true, setSha256: "s1" })).state
    ).toBe("failed");
    hostModulesState(
      ok({ notModified: false, setSha256: "s1", modules: MODULES })
    );
    expect(
      hostModulesState(ok({ notModified: true, setSha256: "s2" })).state
    ).toBe("failed");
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
      { notModified: true, setSha256: "not-cached" },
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

describe("kitLayersToRead — the layers a cell reaches (frame contract 10)", () => {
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
});

/** One render of the hook (server render: no effect runs), as a frame sees it. */
function drawnOnce(code: string): HostModulesState {
  let state: HostModulesState | undefined;
  function Probe() {
    state = useHostModules(true, code);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return state!;
}

describe("useHostModules — the set a frame draws from (frame contract 10)", () => {
  const EDITOR_CELL =
    'import { Editor } from "@synap/kit/editor";\nexport default Editor;';
  beforeEach(() => {
    pod.kit = "export const Card = 1;";
    pod.layers = {
      "kit:editor":
        'import{Doc}from"@synap/kit/shared";export const Editor = Doc;',
      "kit:shared": "export const Doc = 1;",
    };
    pod.cached = new Set();
    pod.reads = [];
  });

  it("reads each layer on its own, and is LOADING while a layer is not read", () => {
    expect(drawnOnce(EDITOR_CELL)).toEqual({ state: "loading" });
    expect(pod.reads).toEqual([["kit:editor"]]);
  });

  it("a read layer that imports a layer not read yet is LOADING, never a ready set missing it", () => {
    pod.cached = new Set(["kit:editor"]);
    expect(drawnOnce(EDITOR_CELL)).toEqual({ state: "loading" });
    expect(pod.reads).toEqual([["kit:editor"], ["kit:shared"]]);
  });

  it("once every reached layer is read, the set is ready with all of them", () => {
    pod.cached = new Set(["kit:editor", "kit:shared"]);
    expect(drawnOnce(EDITOR_CELL)).toMatchObject({
      state: "ready",
      modules: {
        kitLayers: {
          editor: pod.layers["kit:editor"],
          shared: "export const Doc = 1;",
        },
      },
    });
  });

  it("a layer the base kit imports is read for a cell that names only the kit", () => {
    pod.kit = 'import{Doc}from"@synap/kit/shared";export const Card = Doc;';
    pod.cached = new Set(["kit:shared"]);
    expect(
      drawnOnce('import { Card } from "@synap/kit";\nexport default Card;')
    ).toMatchObject({
      state: "ready",
      modules: { kit: pod.kit, kitLayers: { shared: "export const Doc = 1;" } },
    });
  });

  it("a layer named like an Object property (constructor) is read as absent, never from the prototype", () => {
    pod.cached = new Set(["kit:constructor"]);
    const state = drawnOnce(
      'import { X } from "@synap/kit/constructor";\nexport default X;'
    );
    expect(state).toMatchObject({ state: "ready", modules: { kitLayers: {} } });
    expect(layerSourcesOfKeys(state)).toEqual([]);
  });

  it(`a cell reaching more layers than a bundle carries (${RENDERER_BUNDLE_MAX_KIT_LAYERS}) fails, saying so, and reads none`, () => {
    const names = Array.from(
      { length: RENDERER_BUNDLE_MAX_KIT_LAYERS + 1 },
      (_, i) => `l${i}`
    );
    const code = names.map((n) => `import "@synap/kit/${n}";`).join("\n");
    expect(
      kitLayersReadRefusal(names.slice(0, RENDERER_BUNDLE_MAX_KIT_LAYERS))
    ).toBe(null);
    expect(drawnOnce(code)).toMatchObject({
      state: "failed",
      failure: {
        step: "modules",
        message: expect.stringMatching(
          /13 kit layers; a bundle carries at most 12/
        ),
      },
    });
    expect(pod.reads).toEqual([]);
  });

  it("the layer cap fits one read (the 12/16 tie)", () => {
    expect(RENDERER_BUNDLE_MAX_KIT_LAYERS).toBeLessThanOrEqual(
      RENDERER_HOST_MODULES_READ_MAX
    );
  });

  it("kitLayersReached follows the reads to a fixed point; withKitLayerReads waits for every read", () => {
    const sources: Record<string, string> = {
      editor: 'import"@synap/kit/shared";',
      shared: 'import"@synap/kit/deep";',
      deep: "export const D = 1;",
    };
    expect(kitLayersReached(EDITOR_CELL, undefined, (l) => sources[l])).toEqual(
      ["deep", "editor", "shared"]
    );
    expect(kitLayersReached(EDITOR_CELL, undefined, () => undefined)).toEqual([
      "editor",
    ]);
    const base = hostModulesState(
      ok({
        notModified: false,
        setSha256: "s1",
        modules: MODULES,
        kitExports: [],
      })
    );
    expect(
      withKitLayerReads(
        base,
        ["editor", "shared"],
        [
          ok({ setSha256: "s1", modules: { "kit:editor": "E" } }),
          { isLoading: true, error: null, data: undefined },
        ]
      )
    ).toEqual({ state: "loading" });
  });
});

/** The layer names a ready state carries. */
function layerSourcesOfKeys(state: HostModulesState): string[] {
  return state.state === "ready"
    ? Object.keys(state.modules.kitLayers ?? {})
    : [];
}
