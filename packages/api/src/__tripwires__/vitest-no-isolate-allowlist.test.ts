import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

/**
 * TRIPWIRE — the no-isolation list (packages/api/vitest.no-isolate.json) is
 * opt-in, and every test file runs in exactly ONE vitest project.
 *
 * vitest.config.ts splits the package into two projects: `api` (isolated, as
 * always) collects every test file EXCEPT the listed ones, and
 * `tripwires-no-isolate` (isolate:false) collects ONLY the listed ones. So a
 * new test file is isolated unless someone adds it to the list on purpose,
 * no file runs twice, and none is dropped. This test holds that shape:
 *   - every listed file exists and is a test file the package collects,
 *   - no file is listed twice, or both listed and kept `isolated`,
 *   - the config's two projects use exactly the list (one as its `include`,
 *     the other as its `exclude`) and nothing else narrows what `api` collects.
 *
 * If it fails after you deleted or moved a test file: update its line in the
 * JSON. A file that fails or flakes without isolation leaves `files` for
 * `isolated` (with the reason); never widen the list to make this pass.
 */

const PKG = join(__dirname, "../..");
const LIST = JSON.parse(
  readFileSync(join(PKG, "vitest.no-isolate.json"), "utf8")
) as { files: string[]; isolated: Record<string, string> };

/** vitest's default `include` shape: what the package collects by name. */
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

type Project = {
  extends?: unknown;
  test?: {
    name?: string;
    include?: string[];
    exclude?: string[];
    isolate?: boolean;
  };
};

type ConfigFn = (env: { mode: string; command: string }) => {
  test: { include?: string[]; projects: Project[] };
};

async function resolvedTest() {
  // A non-literal specifier: the config sits outside tsconfig's rootDir (src).
  const config = (await import(join(PKG, "vitest.config.ts"))).default;
  const resolved = await (config as ConfigFn)({
    mode: "test",
    command: "serve",
  });
  return resolved.test;
}

describe("vitest no-isolate allowlist", () => {
  it("lists only existing test files, each once", () => {
    const listed = [...LIST.files, ...Object.keys(LIST.isolated)];
    const missing = listed.filter((f) => !existsSync(join(PKG, f)));
    expect(missing, "listed but not on disk").toEqual([]);
    expect(
      listed.filter((f) => !TEST_FILE.test(f)),
      "listed but not a test file"
    ).toEqual([]);
    const twice = listed.filter((f, i) => listed.indexOf(f) !== i);
    expect(twice, "listed twice (files and/or isolated)").toEqual([]);
    for (const [f, why] of Object.entries(LIST.isolated))
      expect(why.trim(), `${f}: isolated without a reason`).not.toBe("");
  });

  it("puts every file in exactly one project (opt-in: unlisted = isolated)", async () => {
    const test = await resolvedTest();
    // `api` must collect the package's default set: no root include narrows it.
    expect(test.include, "a root include would narrow `api`").toBeUndefined();
    const byName = new Map(
      test.projects.map((p) => [p.test?.name, p] as const)
    );
    expect([...byName.keys()].sort()).toEqual(["api", "tripwires-no-isolate"]);
    const api = byName.get("api")!;
    const noIsolate = byName.get("tripwires-no-isolate")!;
    const list = [...LIST.files].sort();

    expect(api.extends).toBe(true);
    expect(api.test?.include).toBeUndefined();
    expect(api.test?.isolate).toBeUndefined();
    expect([...(api.test?.exclude ?? [])].sort()).toEqual(list);

    expect(noIsolate.extends).toBe(true);
    expect(noIsolate.test?.isolate).toBe(false);
    expect([...(noIsolate.test?.include ?? [])].sort()).toEqual(list);
    expect(noIsolate.test?.exclude).toBeUndefined();
  });
});
