// @vitest-environment node
/**
 * The local pack's reads (`local-pack-reads.ts`): only the loopback is ever
 * read, the pack is checked before it draws (a set whose modules do not hash
 * to its identity is refused), a module that does not hash to its sha is a
 * failed download, and a writing cell is handed over read-only until the
 * person turns writes on.
 */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  localPackCellOf,
  localPackManifestOf,
  localPackStatusOf,
  rendererSetDigestText,
  type RendererBundleDefinition,
} from "@synap-core/types/renderables";
import {
  checkedOrigin,
  localCellAsDefinition,
  localModuleFetcher,
  readLocalCell,
  readLocalPack,
} from "./local-pack-reads";

const hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const mod = (source: string) => ({ source, sha256: hex(source) });

function definition(): RendererBundleDefinition {
  const hostModules = {
    react: mod("export default {}"),
    reactDom: mod("export default {}//d"),
    reactDomClient: mod("export const createRoot = 1"),
    jsxRuntime: mod("export const jsx = 1"),
    kit: mod("export const Table = 1"),
    tokensCss: mod(":root{}"),
  };
  return {
    _meta: { slug: "synap-renderers", version: "h-1", kind: "renderer-bundle" },
    bundleApi: 1,
    reactVersion: "19.2.3",
    setSha256: hex(
      rendererSetDigestText(
        Object.fromEntries(
          Object.entries(hostModules).map(([k, m]) => [k, m.sha256])
        )
      )
    ),
    kitExports: ["Table"],
    hostModules,
    cells: [
      {
        key: "document",
        name: "Document",
        code: "export default 1",
        sha256: hex("export default 1"),
        contentKind: "document",
        kitImports: [],
        writes: [{ op: "document.room" }],
        editorSchema: 3,
      },
    ],
    defaults: { document: "document" },
    requires: {
      bridgeContract: 1,
      bridgeOps: ["entities.list", "nope.notAnOp"],
    },
  };
}

/** A dev server answering from `routes` (path → body), as `fetch` sees it. */
function server(routes: Record<string, unknown>) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (!(path in routes)) return new Response("{}", { status: 404 });
    const body = routes[path];
    return new Response(
      typeof body === "string" ? body : JSON.stringify(body),
      { status: 200 }
    );
  });
}

const BUILD = {
  state: "ok" as const,
  version: "h-1",
  at: "2026-12-09T00:00:00Z",
  warnings: [],
};

describe("only the loopback is read", () => {
  it("refuses any other origin before a request is made", async () => {
    expect(checkedOrigin("http://localhost:4777/x")).toBe(
      "http://localhost:4777"
    );
    expect(() => checkedOrigin("https://evil.example")).toThrow(
      /this computer/
    );
    const f = vi.fn();
    await expect(readLocalPack("http://10.0.0.2:4777", f)).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });
});

describe("the pack is checked before it draws", () => {
  it("a coherent pack reads with no problem and names what the pod lacks", async () => {
    const def = definition();
    const f = server({
      "/status": localPackStatusOf(def, { build: BUILD, session: null }),
      "/manifest": localPackManifestOf(def),
    });
    const result = await readLocalPack("http://localhost:4777", f);
    expect(result.kind).toBe("read");
    if (result.kind !== "read") return;
    expect(result.problems).toEqual([]);
    expect(result.read.unmet.join(" ")).toContain("nope.notAnOp");
    expect(result.read.builtAt).toBe(BUILD.at);
    // No cookie of the pod's ever rides a local read.
    expect(
      f.mock.calls.every(
        ([, init]) => (init as RequestInit).credentials === "omit"
      )
    ).toBe(true);
  });

  it("a set whose modules do not hash to its identity is refused", async () => {
    const def = definition();
    const manifest = localPackManifestOf(def);
    manifest.modules[0] = { ...manifest.modules[0]!, sha256: "0".repeat(64) };
    const f = server({
      "/status": localPackStatusOf(def, { build: BUILD, session: null }),
      "/manifest": manifest,
    });
    const result = await readLocalPack("http://localhost:4777", f);
    expect(result.kind === "read" && result.problems.length).toBe(1);
  });

  it("a server with no good build yet is 'not built', with its status", async () => {
    const f = server({
      "/status": localPackStatusOf(null, {
        build: { state: "failed", error: "boom", at: "t", lastOk: null },
        session: null,
      }),
    });
    const result = await readLocalPack("http://localhost:4777", f);
    expect(result).toMatchObject({
      kind: "not-built",
      status: { build: { error: "boom" } },
    });
  });
});

describe("modules and cells", () => {
  it("a module is accepted only when its bytes hash to its sha", async () => {
    const def = definition();
    const sha = def.hostModules.kit!.sha256;
    const good = localModuleFetcher(
      "http://localhost:4777",
      server({ [`/api/renderers/modules/${sha}`]: def.hostModules.kit!.source })
    );
    await expect(good(sha)).resolves.toBe(def.hostModules.kit!.source);
    const forged = localModuleFetcher(
      "http://localhost:4777",
      server({ [`/api/renderers/modules/${sha}`]: "alert(1)" })
    );
    await expect(forged(sha)).rejects.toThrow(/hash/);
  });

  it("a writing cell is read-only until writes are on for the tab", async () => {
    const def = definition();
    const cell = await readLocalCell(
      "http://localhost:4777",
      "document",
      server({ "/cells/document": localPackCellOf(def, "document") })
    );
    expect(cell.writes).toEqual([{ op: "document.room" }]);
    expect(localCellAsDefinition(cell, false)).not.toHaveProperty("writes");
    expect(localCellAsDefinition(cell, true).writes).toEqual([
      { op: "document.room" },
    ]);
  });
});
