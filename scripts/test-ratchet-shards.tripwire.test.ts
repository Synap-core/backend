/**
 * The Full suite runs as N shard jobs and one judge. A shard plan that drops a
 * package, or a merge that reads a partial run as complete, would turn the gate
 * green over tests that never ran. This pins both.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import {
  COMMITTED_SHARDS,
  MAIN_SHARDS,
  SHARDED_DIRS,
  SPLIT_DIRS,
  assignApiFiles,
  hashShard,
  loadShardPlan,
  mergeShardReports,
  parseShard,
  planFits,
  runsForShard,
  shardPlanPath,
  shardReportId,
  shardedDirs,
  soloRuns,
} from "./test-ratchet-shards.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { QUEUE_MAX_SHARDS } from "./ci-changes.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { buildPlan } from "./ci/shard-plan.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

const runs = [
  { id: "packages/api", dir: "packages/api", args: [] },
  { id: "packages/database", dir: "packages/database", args: [] },
  { id: "packages/jobs", dir: "packages/jobs", args: ["--passWithNoTests"] },
];

describe("test-ratchet shards", () => {
  it("parses k/N and refuses anything else", () => {
    expect(parseShard(undefined)).toBeNull();
    expect(parseShard("2/4")).toEqual({ k: 2, n: 4 });
    for (const bad of ["0/4", "5/4", "2", "a/b", "1/0"])
      expect(() => parseShard(bad), bad).toThrow();
  });

  it("every package runs exactly once across the shards; packages/api is split in each", () => {
    const n = 4;
    const plan = Array.from({ length: n }, (_, i) =>
      runsForShard(runs, { k: i + 1, n })
    );
    for (const r of runs) {
      const appearances = plan.flat().filter((x) => x.dir === r.dir);
      if (SHARDED_DIRS.includes(r.dir)) {
        expect(appearances.map((x) => x.args.at(-1))).toEqual([
          "--shard=1/4",
          "--shard=2/4",
          "--shard=3/4",
          "--shard=4/4",
        ]);
        expect(new Set(appearances.map((x) => x.reportId)).size).toBe(n);
      } else {
        expect(appearances).toHaveLength(1);
        expect(plan[0]).toContainEqual(r);
      }
    }
    expect(SHARDED_DIRS).toContain("packages/api");
  });

  it("without --shard the plan is unchanged", () => {
    expect(runsForShard(runs, null)).toBe(runs);
  });

  it("a merge of complete shards sums them; one missing shard is no report", () => {
    const a = {
      testResults: [{ name: "a" }],
      numTotalTests: 3,
      numPassedTests: 2,
    };
    const b = {
      testResults: [{ name: "b" }, { name: "c" }],
      numTotalTests: 5,
      numPassedTests: 5,
    };
    expect(mergeShardReports([a, b])).toEqual({
      testResults: [{ name: "a" }, { name: "b" }, { name: "c" }],
      numTotalTests: 8,
      numPassedTests: 7,
    });
    expect(mergeShardReports([a, null, b])).toBeNull();
    expect(mergeShardReports([])).toBeNull();
    expect(shardReportId("packages/api", 2)).not.toBe(
      shardReportId("packages/api", 3)
    );
  });
});

// The split by measured time (scripts/ci/shard-plan.json): every packages/api
// file and every other package runs in exactly one shard, whatever the plan
// says or forgets; a plan that does not fit falls back to vitest's --shard.
describe("test-ratchet shards: the measured plan", () => {
  const apiFiles = [
    "src/a.test.ts",
    "src/b.test.ts",
    "src/c.test.ts",
    "src/new-file.test.ts", // not in the plan: placed by hash
    "src/x/src/a.test.ts", // contains "src/a.test.ts": vitest's filter reaches it
  ];
  const plan = {
    shards: 4,
    packages: { "packages/database": 2 },
    api: {
      "src/a.test.ts": [1, 10],
      "src/b.test.ts": [3, 10],
      "src/c.test.ts": [4, 10],
      "src/gone.test.ts": [2, 10], // deleted since: dropped
      "src/x/src/a.test.ts": [2, 1],
    },
  };
  const shardsOf = (p: unknown, files: string[] | null) =>
    Array.from({ length: 4 }, (_, i) =>
      runsForShard(runs, { k: i + 1, n: 4 }, { plan: p, apiFiles: files })
    );

  it("every listed api file runs in exactly one shard, every package once", () => {
    // Shard 2 gets only the substring host's neighbour; give it a file so the
    // plan is valid for all four shards.
    const files = [...apiFiles, "src/two.test.ts"];
    const p = { ...plan, api: { ...plan.api, "src/two.test.ts": [2, 1] } };
    const shards = shardsOf(p, files);
    const apiArgs = shards.map(
      (s) =>
        s.find((r: { dir: string }) => r.dir === "packages/api")?.args ?? []
    );
    const ran = apiArgs.flat().filter((a: string) => !a.startsWith("-"));
    expect([...ran].sort()).toEqual([...files].sort());
    expect(new Set(ran).size).toBe(ran.length);
    expect(apiArgs[1]).not.toContain("src/gone.test.ts");
    for (const r of runs.filter((x) => !SHARDED_DIRS.includes(x.dir))) {
      const where = shards
        .map((s, i) =>
          s.some((x: { dir: string }) => x.dir === r.dir) ? i + 1 : 0
        )
        .filter(Boolean);
      expect(where, r.dir).toHaveLength(1);
    }
    // planned package → its shard; an unplanned one → shard 1
    expect(shards[1].map((r: { dir: string }) => r.dir)).toContain(
      "packages/database"
    );
    expect(shards[0].map((r: { dir: string }) => r.dir)).toContain(
      "packages/jobs"
    );
  });

  it("a file vitest's substring filter would also reach runs in its host's shard", () => {
    const a = assignApiFiles(apiFiles, plan, 4);
    expect(a.get("src/x/src/a.test.ts")).toBe(a.get("src/a.test.ts"));
    expect(a.get("src/new-file.test.ts")).toBe(
      hashShard("src/new-file.test.ts", 4)
    );
  });

  it("no plan, a plan for another count, or no file list: vitest --shard, packages in shard 1", () => {
    for (const [p, files] of [
      [null, apiFiles],
      [{ ...plan, shards: 3 }, apiFiles],
      [plan, null],
    ] as const) {
      const shards = shardsOf(p, files as string[] | null);
      const api = shards.map((s) =>
        s.find((r: { dir: string }) => r.dir === "packages/api")
      );
      expect(api.map((r: { args: string[] }) => r.args.at(-1))).toEqual([
        "--shard=1/4",
        "--shard=2/4",
        "--shard=3/4",
        "--shard=4/4",
      ]);
      expect(shards[0].map((r: { dir: string }) => r.dir)).toContain(
        "packages/database"
      );
    }
  });

  it("a plan that leaves a shard with no api file throws instead of running nothing", () => {
    const lopsided = { ...plan, api: { "src/a.test.ts": [1, 1] } };
    expect(() =>
      runsForShard(
        runs,
        { k: 2, n: 4 },
        { plan: lopsided, apiFiles: ["src/a.test.ts"] }
      )
    ).toThrow(/no packages\/api file/);
  });

  it("a plan that places a package outside 1..N does not fit: the old split runs it", () => {
    const committed = loadShardPlan();
    // A refresh that wrote 5 for a 4-shard run would run packages/jobs
    // nowhere, and the PR would read green.
    const off = {
      ...committed,
      packages: { ...committed.packages, "packages/jobs": 5 },
    };
    expect(planFits(off, 4)).toBe(false);
    for (const bad of [0, 2.5, "2", null])
      expect(
        planFits(
          { ...committed, packages: { ...committed.packages, x: bad } },
          4
        ),
        String(bad)
      ).toBe(false);
    const jobs = { id: "packages/jobs", dir: "packages/jobs", args: [] };
    const placed = [1, 2, 3, 4].flatMap((k) =>
      runsForShard([jobs], { k, n: 4 }, { plan: off, apiFiles: [] }).map(
        () => k
      )
    );
    // Exactly one shard runs it (the fallback: shard 1).
    expect(placed).toEqual([1]);
  });

  it("the committed plan fits the CI shard count and names real files", () => {
    const committed = loadShardPlan();
    expect(planFits(committed, 4)).toBe(true);
    const names = Object.keys(committed.api);
    expect(names.length).toBeGreaterThan(1500);
    const missing = names.filter(
      (f) => !existsSync(join(REPO, "packages/api", f))
    );
    // A few renames between refreshes are expected (they fall to the hash);
    // a plan whose files mostly vanished is a stale plan.
    expect(missing.length / names.length).toBeLessThan(0.1);
    for (const k of [1, 2, 3, 4])
      expect(
        Object.values(committed.api).some((v) => (v as number[])[0] === k)
      ).toBe(true);
  });

  // Every full-mode CI run uses MAIN_SHARDS on shard-plan-8.json; the 4-shard
  // plan prices cost-sized plans.
  it("each full-mode shard count has a fitting plan that names real files", () => {
    expect(shardPlanPath(COMMITTED_SHARDS)).toMatch(/\/shard-plan\.json$/);
    expect(shardPlanPath(MAIN_SHARDS)).toMatch(/\/shard-plan-8\.json$/);
    const main = loadShardPlan(shardPlanPath(MAIN_SHARDS));
    expect(planFits(main, MAIN_SHARDS)).toBe(true);
    const names = Object.keys(main.api);
    expect(names.length).toBeGreaterThan(1500);
    const missing = names.filter(
      (f) => !existsSync(join(REPO, "packages/api", f))
    );
    expect(missing.length / names.length).toBeLessThan(0.1);
    // Every shard runs a packages/api slice: runsForShard throws on a shard
    // without one (shard-plan.mjs gives the packages/database shard one).
    for (let k = 1; k <= MAIN_SHARDS; k++)
      expect(
        Object.values(main.api).some((v) => (v as number[])[0] === k),
        `shard ${k}`
      ).toBe(true);
    // Every package the plan names is placed in a real shard, once.
    const runs = Object.keys(main.packages).map((dir) => ({
      id: dir,
      dir,
      args: [],
    }));
    const placed = Array.from({ length: MAIN_SHARDS }, (_, i) =>
      runsForShard(
        runs,
        { k: i + 1, n: MAIN_SHARDS },
        { plan: main, apiFiles: [] }
      )
    ).flat();
    expect(placed.map((r: { dir: string }) => r.dir).sort()).toEqual(
      Object.keys(main.packages).sort()
    );
  });
});

// The merge queue's committed plan also splits SPLIT_DIRS file by file.
describe("test-ratchet shards: a plan that splits a package", () => {
  const plan = {
    shards: 2,
    packages: {},
    api: { "src/a.test.ts": [1, 1], "src/b.test.ts": [2, 1] },
    split: {
      "packages/database": {
        "src/d1.test.ts": [2, 1],
        "src/d2.test.ts": [1, 1],
      },
    },
  };
  const apiFiles = ["src/a.test.ts", "src/b.test.ts"];
  const database = (splitFiles: Record<string, string[]>, p = plan) =>
    [1, 2].map((k) =>
      runsForShard(
        runs,
        { k, n: 2 },
        { plan: p, apiFiles, splitFiles }
      ).find((r: { dir: string }) => r.dir === "packages/database")
    );

  it("runs each listed file in exactly one shard, a new one included", () => {
    const files = ["src/d1.test.ts", "src/d2.test.ts", "src/new.test.ts"];
    const shards = database({ "packages/database": files });
    expect(shards.flatMap((r) => r.args).sort()).toEqual(files);
    expect(shards.map((r) => r.reportId)).toEqual(
      [1, 2].map((k) => shardReportId("packages/database", k))
    );
    expect(shardedDirs(plan, 2)).toEqual([
      ...SHARDED_DIRS,
      "packages/database",
    ]);
  });

  it("an unlisted split package falls back to --shard, one report per shard", () => {
    expect(database({}).map((r) => [r.reportId, r.args.at(-1)])).toEqual(
      [1, 2].map((k) => [
        shardReportId("packages/database", k),
        `--shard=${k}/2`,
      ])
    );
    // A plan that does not fit splits packages/api only, for shards and judge.
    expect(shardedDirs(plan, 3)).toEqual(SHARDED_DIRS);
    expect(shardedDirs(null, 2)).toEqual(SHARDED_DIRS);
  });

  it("the queue's committed plan places every split package in every shard", () => {
    const queue = loadShardPlan(shardPlanPath(QUEUE_MAX_SHARDS));
    expect(planFits(queue, QUEUE_MAX_SHARDS)).toBe(true);
    expect(Object.keys(queue.split).sort()).toEqual([...SPLIT_DIRS].sort());
    for (const dir of [...SPLIT_DIRS, ...SHARDED_DIRS]) {
      const files = (dir === "packages/api" ? queue.api : queue.split[dir]) as
        | Record<string, number[]>
        | undefined;
      const names = Object.keys(files ?? {});
      const missing = names.filter((f) => !existsSync(join(REPO, dir, f)));
      expect(missing.length / names.length, dir).toBeLessThan(0.1);
      expect(
        new Set(Object.values(files ?? {}).map((v) => v[0])).size,
        dir
      ).toBe(QUEUE_MAX_SHARDS);
      expect(queue.packages[dir], dir).toBeUndefined();
    }
  });

  it("the refresh reads a cost-sized plan's reports: a package's shards add up", () => {
    const report = (file: string, seconds: number) => ({
      startTime: 1000,
      testResults: [
        {
          name: `/home/runner/work/x/x/${file}`,
          startTime: 1000,
          endTime: 1000 + seconds * 1000,
        },
      ],
    });
    const built = buildPlan(
      [
        {
          id: "1",
          reports: new Map([
            [
              "select_packages_api_shard1",
              report("packages/api/src/a.test.ts", 5),
            ],
            [
              "select_packages_database_shard1",
              report("packages/database/src/d.test.ts", 7),
            ],
            [
              "select_packages_jobs_shard1",
              report("packages/jobs/src/j.test.ts", 2),
            ],
            [
              "select_packages_jobs_shard2",
              report("packages/jobs/src/k.test.ts", 3),
            ],
          ]),
        },
      ],
      {
        shards: 1,
        packageDirs: ["packages/api", "packages/database", "packages/jobs"],
        apiRoot: join(REPO, "packages/api"),
        splitDirs: ["packages/database"],
      }
    );
    expect(built.api).toEqual({ "src/a.test.ts": [1, 5] });
    expect(built.split).toEqual({
      "packages/database": { "src/d.test.ts": [1, 7] },
    });
    expect(built.packageSeconds).toEqual({ "packages/jobs": 5 });
  });
});

describe("test-ratchet shards: shard 1's own runs", () => {
  const discovered = [
    "packages/api/src/__tripwires__/a.test.ts",
    "packages/jobs/src/b.tripwire.test.ts",
    "scripts/c.tripwire.test.ts",
  ];

  it("shard 1 runs, per owning dir, what no package run reaches", () => {
    expect(
      soloRuns([...discovered, "packages/api/src/x.test.ts"], ["packages/jobs"])
    ).toEqual([
      {
        id: "tripwires:packages/api",
        dir: "packages/api",
        args: ["src/__tripwires__/a.test.ts", "src/x.test.ts"],
      },
      { id: "tripwires:.", dir: ".", args: ["scripts/c.tripwire.test.ts"] },
    ]);
  });
});
