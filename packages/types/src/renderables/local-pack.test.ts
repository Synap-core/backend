/**
 * The local pack contract (`local-pack.ts`): the dev server's answers have
 * the pod's shapes, the address rule takes only the loopback over http, and
 * the per-type choice reads only what a pack declares.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  LOCAL_PACK_PATHS,
  localPackAddress,
  localPackCellBySha,
  localPackCellFor,
  localPackCellKey,
  localPackCellOf,
  localPackManifestDigestText,
  localPackManifestOf,
  localPackModuleProblem,
  localPackProblems,
  localPackStatusOf,
  readLocalPackCellKey,
  rendererSetDigestText,
  type RendererBundleDefinition,
} from "./index.js";

const hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const mod = (source: string) => ({ source, sha256: hex(source) });

function definition(): RendererBundleDefinition {
  const hostModules = {
    react: mod("export default {}"),
    reactDom: mod("export default {}//dom"),
    reactDomClient: mod("export const createRoot = 1"),
    jsxRuntime: mod("export const jsx = 1"),
    kit: mod("export const Board = 1, Table = 2"),
    tokensCss: mod(":root{}"),
    "kit:editor": mod("export const Editor = 1"),
  };
  const setSha256 = hex(
    rendererSetDigestText(
      Object.fromEntries(
        Object.entries(hostModules).map(([k, m]) => [k, m.sha256])
      )
    )
  );
  return {
    _meta: {
      slug: "synap-renderers",
      version: "h-abc",
      kind: "renderer-bundle",
    },
    bundleApi: 1,
    reactVersion: "19.2.3",
    setSha256,
    kitExports: ["Board", "Table"],
    hostModules,
    cells: [
      {
        key: "board",
        name: "Board",
        code: "import {Board} from '@synap/kit'",
        sha256: hex("import {Board} from '@synap/kit'"),
        contentKind: "collection",
        viewTypes: ["kanban"],
        kitImports: ["Board"],
      },
      {
        key: "document",
        name: "Document",
        code: "import {Editor} from '@synap/kit/editor'",
        sha256: hex("import {Editor} from '@synap/kit/editor'"),
        contentKind: "document",
        kitImports: [],
        kitLayerImports: { editor: ["Editor"] },
        writes: [{ op: "document.room" }],
        editorSchema: 3,
        inputs: ["proposed"],
      },
    ],
    defaults: {
      document: "document",
      "entity-card": "board",
      views: { kanban: "board", table: "board" },
    },
    requires: { bridgeContract: 16, bridgeOps: ["entities.list"] },
  };
}

describe("localPackAddress", () => {
  it("takes http on the loopback, any port, and answers its origin", () => {
    expect(localPackAddress("http://localhost:4777")).toEqual({
      ok: true,
      origin: "http://localhost:4777",
    });
    expect(localPackAddress("127.0.0.1:5000/")).toEqual({
      ok: true,
      origin: "http://127.0.0.1:5000",
    });
    expect(localPackAddress("http://[::1]:4777/status")).toEqual({
      ok: true,
      origin: "http://[::1]:4777",
    });
  });

  it("refuses any other origin", () => {
    expect(localPackAddress("https://localhost:4777")).toEqual({
      ok: false,
      reason: "not-http",
    });
    expect(localPackAddress("http://pod.example.com")).toEqual({
      ok: false,
      reason: "not-loopback",
    });
    expect(localPackAddress("http://localhost.evil.com:4777")).toEqual({
      ok: false,
      reason: "not-loopback",
    });
    expect(localPackAddress("http://192.168.1.4:4777")).toEqual({
      ok: false,
      reason: "not-loopback",
    });
    expect(localPackAddress("http://me:pw@localhost:4777")).toEqual({
      ok: false,
      reason: "has-credentials",
    });
    expect(localPackAddress("  ")).toEqual({ ok: false, reason: "not-a-url" });
  });
});

describe("the dev server's answers have the pod's shapes", () => {
  it("status: bundle meta, defaults, installed keyed as the pod keys them", () => {
    const status = localPackStatusOf(definition(), {
      build: {
        state: "ok",
        version: "h-abc",
        at: "2026-12-09T00:00:00Z",
        warnings: [],
      },
      session: "s-1",
    });
    expect(status.bundle).toEqual({
      slug: "synap-renderers",
      version: "h-abc",
      setSha256: definition().setSha256,
      reactVersion: "19.2.3",
    });
    expect(status.installed).toEqual([
      {
        key: "cell:synap-renderers:board",
        runtime: "frame",
        contentKind: "collection",
        viewTypes: ["kanban"],
      },
      {
        key: "cell:synap-renderers:document",
        runtime: "frame",
        contentKind: "document",
        viewTypes: [],
      },
    ]);
    expect(status.defaults.views).toEqual({ kanban: "board", table: "board" });
    expect(status.requires).toEqual({
      bridgeContract: 16,
      bridgeOps: ["entities.list"],
    });
    expect(status.session).toEqual({ id: "s-1" });
  });

  it("status before a first good build has no bundle and keeps the build state", () => {
    const status = localPackStatusOf(null, {
      build: { state: "failed", error: "boom", at: "t", lastOk: null },
      session: null,
    });
    expect(status).toMatchObject({
      bundle: null,
      installed: [],
      session: null,
    });
    expect(status.build.state).toBe("failed");
  });

  it("manifest: every module with its sha, sorted, no source", () => {
    const m = localPackManifestOf(definition());
    expect(m.modules.map((x) => x.module)).toEqual([
      "jsxRuntime",
      "kit",
      "kit:editor",
      "react",
      "reactDom",
      "reactDomClient",
      "tokensCss",
    ]);
    expect(JSON.stringify(m)).not.toContain("export const");
    expect(hex(localPackManifestDigestText(m))).toBe(m.setSha256);
  });

  it("cell: the fields a frame host reads, by key, type key or sha", () => {
    const def = definition();
    const doc = localPackCellOf(def, "document");
    expect(doc).toMatchObject({
      typeKey: "cell:synap-renderers:document",
      rendererType: "frame",
      rendererSource: "import {Editor} from '@synap/kit/editor'",
      workspaceId: null,
      writes: [{ op: "document.room" }],
      defaultConfig: { editorSchema: 3, inputs: ["proposed"] },
    });
    expect(localPackCellOf(def, "cell:synap-renderers:board")?.name).toBe(
      "Board"
    );
    expect(localPackCellOf(def, "cell:other:board")).toBeNull();
    expect(localPackCellBySha(def, def.cells[0]!.sha256)?.typeKey).toBe(
      "cell:synap-renderers:board"
    );
    expect(localPackCellOf(def, "board")).not.toHaveProperty("writes");
    // A map cell's tile grant rides its config, as install stores it.
    const withTiles = {
      ...def,
      cells: [{ ...def.cells[0]!, mapTiles: true }],
    } as RendererBundleDefinition;
    expect(localPackCellOf(withTiles, "board")?.defaultConfig).toEqual({
      mapTiles: true,
    });
    expect(localPackCellOf(def, "board")?.defaultConfig).toEqual({});
  });

  it("serves modules at the pod's own module path", () => {
    expect(LOCAL_PACK_PATHS.modulePrefix).toBe("/api/renderers/modules/");
  });
});

describe("the local cell for a content type", () => {
  it("the local cell draws a type only when chosen AND declared", () => {
    const d = definition().defaults;
    expect(localPackCellFor({ mode: "everything" }, d, "views.kanban")).toBe(
      "board"
    );
    expect(localPackCellFor({ mode: "everything" }, d, "views.map")).toBeNull();
    expect(
      localPackCellFor(
        { mode: "types", types: ["document"] },
        d,
        "views.kanban"
      )
    ).toBeNull();
    expect(
      localPackCellFor({ mode: "types", types: ["document"] }, d, "document")
    ).toBe("document");
    expect(localPackCellFor({ mode: "everything" }, d, null)).toBeNull();
  });
});

describe("a local cell's host key", () => {
  it("is never the pod's key, and reads back", () => {
    const key = localPackCellKey("synap-renderers", "board");
    expect(key).toBe("local:synap-renderers:board");
    expect(readLocalPackCellKey(key)).toEqual({
      slug: "synap-renderers",
      key: "board",
    });
    expect(readLocalPackCellKey("cell:synap-renderers:board")).toBeNull();
    expect(readLocalPackCellKey("local:nokey")).toBeNull();
  });
});

describe("the checks a browser runs", () => {
  const def = definition();
  const status = localPackStatusOf(def, {
    build: { state: "ok", version: "h-abc", at: "t", warnings: [] },
    session: null,
  });
  const manifest = localPackManifestOf(def);
  const digest = hex(localPackManifestDigestText(manifest));

  it("a coherent pack has no problem", () => {
    const cells = def.cells.map((c) => localPackCellOf(def, c.key)!);
    expect(
      localPackProblems({
        status,
        manifest,
        manifestDigestSha256: digest,
        cells,
      })
    ).toEqual([]);
  });

  it("names a set from another build, a forged set and an unknown kit import", () => {
    const other = { ...manifest, setSha256: "f".repeat(64) };
    const problems = localPackProblems({
      status,
      manifest: other,
      manifestDigestSha256: digest,
      cells: [
        { ...localPackCellOf(def, "board")!, kitImports: ["Board", "Gantt"] },
      ],
    });
    expect(problems).toHaveLength(3);
    expect(problems.join(" ")).toContain("Gantt");
  });

  it("a module that does not hash to its sha is refused", () => {
    expect(
      localPackModuleProblem({
        module: "kit",
        expectedSha256: "a",
        actualSha256: "a",
        source: "x",
      })
    ).toBeNull();
    expect(
      localPackModuleProblem({
        module: "kit",
        expectedSha256: "a",
        actualSha256: "b",
        source: "x",
      })
    ).toContain("hash");
  });
});
