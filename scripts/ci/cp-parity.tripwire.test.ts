/**
 * cp-parity.mjs decides the control-plane-api half of the required check
 * "Dependent repos typecheck": a backend PR that changes a file a
 * control-plane-api test reads runs that test against its head, and fails on
 * the failures it introduces. The 30 Nov case (backend#1466 turned
 * control-plane-api's pod-capability-definition.parity red) is the fixture.
 *
 * The read set is derived by scanning control-plane-api's test files. The
 * live half below scans the control-plane-api checkout beside this one (CI
 * lays it out at the sibling pin; the devbox gate the same) and fails when
 * the scan misses a read:
 *   - a test that names synap-backend in code (comments stripped) must yield
 *     a backend path, or read only through control-plane-api's pin reader;
 *   - no non-test module may name a backend path (the scan does not follow
 *     imports);
 *   - every derived path exists in THIS checkout (a misread path, or a file
 *     the backend moved while control-plane-api still reads it).
 * What it does NOT cover: a read whose path is computed (a variable from
 * another module other than the pin reader's BACKEND_DIR, a template with a
 * hole); the first rule catches such a file only when it names synap-backend
 * itself. A test added on control-plane-api main after the pin is seen here
 * at the next pin roll; the CI job scans control-plane-api main itself.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  SELF,
  TEST_FILE,
  affected,
  backendReads,
  contractPaths,
  headReaders,
  normalizePath,
  scanCp,
  verdict,
  vitestResults,
  // @ts-expect-error plain .mjs
} from "./cp-parity.mjs";
import {
  BACKEND_ROOT,
  siblingCheckout,
  siblingRequired,
  siblingSkipReason,
  // @ts-expect-error plain .mjs
} from "../sibling-checkout.mjs";
// @ts-expect-error plain .mjs
import { stripComments } from "../strip-comments.mjs";

type Test = { file: string; paths: string[]; pinned: boolean; roots: number };
type Scan = { files: number; tests: Test[]; modules: { file: string }[] };

const reads = (src: string) => backendReads(stripComments(src, "ts"));

describe("backendReads: the shapes control-plane-api writes a backend path in", () => {
  it("a path after the directory name, relative to __dirname or a URL", () => {
    expect(
      reads(
        `const T = path.resolve(__dirname, "../../../synap-backend/deploy/cloud-init/pod-user-data.yaml.tmpl");
         const U = new URL("../../../synap-backend/packages/field-crypto/", import.meta.url);`
      ).paths
    ).toEqual([
      "deploy/cloud-init/pod-user-data.yaml.tmpl",
      "packages/field-crypto",
    ]);
  });

  it("segments after the directory name in one join call", () => {
    expect(
      reads(
        `const G = join(process.cwd(), "..", "synap-backend", "packages", "jobs", "fixtures", "x.json");`
      ).paths
    ).toEqual(["packages/jobs/fixtures/x.json"]);
  });

  it("a constant holding the root, joined later (the #1466 test's shape)", () => {
    const r = reads(
      `const POD_REPO = join(process.cwd(), "../synap-backend");
       const A = join(
         POD_REPO,
         "packages/api/src/routers/hub-protocol/rest/capabilities.ts",
       );
       describe.skipIf(!existsSync(POD_REPO))("x", () => {});`
    );
    expect(r.paths).toEqual([
      "packages/api/src/routers/hub-protocol/rest/capabilities.ts",
    ]);
    expect(r.roots).toBe(0);
  });

  it("the pin reader: pinned, and its BACKEND_DIR still reads the head", () => {
    expect(
      reads(`import { backendPin, readPinnedBackendFile } from "../lib/backend-pin";
        const t = readPinnedBackendFile(POD_MCP_PATHS.manifest, backendPin());`)
    ).toEqual({ paths: [], roots: 0, pinned: true });
    expect(
      reads(`import { BACKEND_DIR } from "./backend-pin";
        const f = join(BACKEND_DIR, "packages/types/src/x.ts");`).paths
    ).toEqual(["packages/types/src/x.ts"]);
  });

  it("ignores comments, prose, labels with a hole and other repos", () => {
    const r = reads(
      `// reads ../synap-backend/packages/secret.ts
       /* "../synap-backend/packages/other.ts" */
       const label = \`synap-backend@\${pin}:packages/api/x.ts\`;
       const msg = "a copy of synap-backend/packages/api/x.ts, edit it there";
       const app = join(cwd, "../synap-app/packages/headless/src/x.ts");`
    );
    expect(r.paths).toEqual([]);
  });

  it("an unresolvable root is counted, not dropped", () => {
    expect(reads(`check(join(base, "../synap-backend"));`)).toMatchObject({
      paths: [],
      roots: 1,
    });
  });

  it("a glob keeps its plain prefix; a glob with none is a root", () => {
    expect(
      reads(
        `glob(join(ROOT, "synap-backend/packages/database/migrations/*.sql"));`
      )
    ).toMatchObject({ paths: ["packages/database/migrations"], roots: 0 });
    expect(reads(`glob(join(ROOT, "synap-backend/*.json"));`)).toMatchObject({
      paths: [],
      roots: 1,
    });
  });

  it("normalizes and never climbs out of the backend", () => {
    expect(normalizePath("./packages//x/")).toBe("packages/x");
    expect(normalizePath("../x")).toBeNull();
  });
});

describe("affected: which control-plane-api tests run", () => {
  const scan: Scan = {
    files: 3,
    modules: [],
    tests: [
      {
        file: "a.test.ts",
        paths: ["packages/database/migrations"],
        pinned: false,
        roots: 0,
      },
      {
        file: "b.test.ts",
        paths: ["packages/api/src/x.ts"],
        pinned: false,
        roots: 0,
      },
      { file: "pin.test.ts", paths: [], pinned: true, roots: 0 },
    ],
  };

  it("a file, a file under a read directory, and nothing else", () => {
    expect(affected(["packages/api/src/x.ts"], scan)).toEqual([
      { file: "b.test.ts", why: ["packages/api/src/x.ts"] },
    ]);
    expect(
      affected(["packages/database/migrations/0500_x.sql"], scan).map(
        (h: { file: string }) => h.file
      )
    ).toEqual(["a.test.ts"]);
    // A sibling whose name only starts like the read path is not under it.
    expect(
      affected(
        ["packages/api/src/x.tsx", "packages/database/migrations-old/x"],
        scan
      )
    ).toEqual([]);
    expect(affected(["docs/x.md"], scan)).toEqual([]);
  });

  it("a blind test (a root the scan cannot resolve) runs on every PR; a pinned one never", () => {
    const withBlind: Scan = {
      ...scan,
      tests: [
        ...scan.tests,
        { file: "blind.test.ts", paths: [], pinned: false, roots: 1 },
        // the pin reader's own unit test names the directory in fixtures
        { file: "pin-unit.test.ts", paths: [], pinned: true, roots: 5 },
      ],
    };
    expect(
      affected(["docs/x.md"], withBlind).map((h: { file: string }) => h.file)
    ).toEqual(["blind.test.ts"]);
    expect(
      affected(["packages/api/src/x.ts"], withBlind).map(
        (h: { file: string }) => h.file
      )
    ).toEqual(["b.test.ts", "blind.test.ts"]);
  });

  it("a non-test module that reads a changed path fails closed", () => {
    const withModule: Scan = {
      ...scan,
      modules: [
        { file: "src/lib/reader.ts", paths: ["packages/types/src/y.ts"] },
      ],
    };
    expect(() => affected(["packages/types/src/y.ts"], withModule)).toThrow(
      /src\/lib\/reader\.ts/
    );
    expect(affected(["packages/types/src/z.ts"], withModule)).toEqual([]);
  });

  it("a pinned test never runs; the check's own files run every head reader", () => {
    expect(contractPaths(scan)).toEqual([
      "packages/api/src/x.ts",
      "packages/database/migrations",
    ]);
    for (const f of SELF)
      expect(affected([f], scan).map((h: { file: string }) => h.file)).toEqual([
        "a.test.ts",
        "b.test.ts",
      ]);
  });
});

describe("verdict: only what the change introduces is red", () => {
  const cp = "/w/cp";
  const run = (exit: number, rows: [string, string][], loadError?: string) => ({
    exit,
    results: vitestResults(
      {
        testResults: [
          {
            name: `${cp}/src/lib/pod-capability-definition.parity.test.ts`,
            status:
              loadError || rows.some(([, s]) => s === "failed")
                ? "failed"
                : "passed",
            message: loadError ?? "",
            assertionResults: rows.map(([fullName, status]) => ({
              fullName,
              status,
            })),
          },
        ],
      },
      cp
    ),
  });
  const TOOL =
    "the CP's capability install rule equals the pod's ToolDefSchema: same keys";
  const SKILL =
    "the CP's capability install rule equals the pod's SkillDefSchema: same keys";

  it("#1466: ToolDefSchema green at base, red at head = red, named", () => {
    const v = verdict(
      run(1, [
        [TOOL, "failed"],
        [SKILL, "passed"],
      ]),
      run(0, [
        [TOOL, "passed"],
        [SKILL, "passed"],
      ])
    );
    expect(v.red).toBe(true);
    expect(v.newFailures).toEqual([
      `src/lib/pod-capability-definition.parity.test.ts > ${TOOL}`,
    ]);
  });

  it("a failure also at base is control-plane-api's own red, not this change's", () => {
    const v = verdict(run(1, [[TOOL, "failed"]]), run(1, [[TOOL, "failed"]]));
    expect(v.red).toBe(false);
    expect(v.atBase).toHaveLength(1);
  });

  it("a file that did not load at head only is new; at both is not", () => {
    const head = run(1, [], "Cannot find module ./pod-capability-definition");
    expect(verdict(head, run(0, [[TOOL, "passed"]])).red).toBe(true);
    expect(
      verdict(
        head,
        run(1, [], "Cannot find module ./pod-capability-definition")
      ).red
    ).toBe(false);
  });

  it("a non-zero exit with nothing failed did not answer: red", () => {
    const v = verdict(
      { exit: 1, results: new Map() },
      run(0, [[TOOL, "passed"]])
    );
    expect(v.red).toBe(true);
    expect(v.why).toContain("did not run");
  });

  it("a head failure that does not repeat on the second head run is a flake", () => {
    const red = run(1, [[TOOL, "failed"]]);
    const base = run(0, [[TOOL, "passed"]]);
    const flake = verdict(red, base, run(0, [[TOOL, "passed"]]));
    expect(flake.red).toBe(false);
    expect(flake.flaky).toHaveLength(1);
    expect(verdict(red, base, run(1, [[TOOL, "failed"]])).red).toBe(true);
  });

  it("two tests with one full name are two rows, not one", () => {
    const r = run(1, [
      [TOOL, "passed"],
      [TOOL, "failed"],
    ]);
    expect(r.results.size).toBe(2);
    expect(
      verdict(
        r,
        run(0, [
          [TOOL, "passed"],
          [TOOL, "passed"],
        ])
      ).red
    ).toBe(true);
  });

  it("green at head is green; a test skipped at head that passed at base is named", () => {
    const v = verdict(
      run(0, [
        [TOOL, "passed"],
        [SKILL, "skipped"],
      ]),
      run(0, [
        [TOOL, "passed"],
        [SKILL, "passed"],
      ])
    );
    expect(v.red).toBe(false);
    expect(v.skippedNow).toEqual([
      `src/lib/pod-capability-definition.parity.test.ts > ${SKILL}`,
    ]);
  });
});

// The live scan of the control-plane-api checkout beside this one.
const CP_ROOT: string | null = siblingCheckout("synap-control-plane-api");
const runLive = CP_ROOT !== null || siblingRequired();
if (!runLive)
  console.warn(siblingSkipReason("synap-control-plane-api", "cp-parity"));

describe.skipIf(!runLive)(
  "the scan sees every backend read of control-plane-api's tests",
  () => {
    const scan: Scan =
      runLive && CP_ROOT
        ? scanCp(CP_ROOT)
        : { files: 0, tests: [], modules: [] };

    it("non-vacuity: it scans the test files and sees the #1466 test's two reads", () => {
      expect(scan.files).toBeGreaterThan(300);
      expect(headReaders(scan).length).toBeGreaterThanOrEqual(8);
      const t = scan.tests.find(
        (x) => x.file === "src/lib/pod-capability-definition.parity.test.ts"
      );
      expect(t?.paths).toEqual([
        "packages/api/src/routers/hub-protocol/rest/capabilities.ts",
        "packages/api/src/services/capabilities/param-obtain.ts",
      ]);
    });

    it("every test that names synap-backend in code yields a path or reads through the pin", () => {
      // Independent of the scanner's own walk: every test file under the roots
      // control-plane-api's vitest includes, read raw, comments stripped.
      const named = ["src", "templates"]
        .filter((d) => existsSync(join(CP_ROOT!, d)))
        .flatMap((d) =>
          (readdirSync(join(CP_ROOT!, d), { recursive: true }) as string[])
            .map((f) => `${d}/${f}`)
            .filter((f) => !f.includes("node_modules/") && TEST_FILE.test(f))
        )
        .filter((f) =>
          /synap-backend/.test(
            stripComments(readFileSync(join(CP_ROOT!, f), "utf8"), "ts")
          )
        )
        .sort();
      expect(named.length).toBeGreaterThanOrEqual(headReaders(scan).length);
      const byFile = new Map(scan.tests.map((t) => [t.file, t]));
      const blind = named.filter((f) => {
        const t = byFile.get(f);
        return !t || (t.paths.length === 0 && !t.pinned);
      });
      expect(
        blind,
        "these control-plane-api tests name synap-backend but cp-parity.mjs derives no path from them: extend backendReads (scripts/ci/cp-parity.mjs) to the way they build the path"
      ).toEqual([]);
    });

    it("no non-test module names a backend path (the scan does not follow imports)", () => {
      expect(scan.modules.map((m) => m.file)).toEqual([]);
    });

    it("every derived path exists in this checkout", () => {
      const missing = contractPaths(scan).filter(
        (p: string) => !existsSync(join(BACKEND_ROOT, p))
      );
      expect(
        missing,
        "control-plane-api tests read these backend paths and they do not exist here: either the scan misread a path, or this change moved a file control-plane-api reads (its tests then fail against this head)"
      ).toEqual([]);
    });
  }
);
