/**
 * The bundle's host modules: a full answer is cached by its set sha, a
 * `notModified` answer is served from that cache only when it names the
 * cached set, NOT_FOUND is "no bundle", and anything else (a failure, an
 * answer without React) is FAILED, never "no bundle".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import {
  cachedHostModules,
  forgetHostModules,
  HOST_MODULES_READ_RETRIES,
  hostModulesFromWire,
  hostModulesState,
  kitLayersToRead,
  retryHostModulesRead,
  withKitLayers,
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

describe("kitLayersToRead — the layers a cell reaches (frame contract 8)", () => {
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
