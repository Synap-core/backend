/**
 * TRIPWIRE (per-file, per-name ratchet) — behaviour is not read from the env.
 *
 * THE RULE (founder, 29 Nov 2026): "I do not like configurations directly on
 * environment variables; I want everything configurable without reloading the
 * backend." Product behaviour (a model, a limit, a timeout, a flag, a
 * strategy) is a pod setting: `pod_settings`, read at runtime, with the env
 * as a FLOOR so an existing deploy keeps its value. The env keeps only what a
 * running process cannot change about itself: secrets, endpoints, host paths,
 * deploy topology, the runtime's markers, security floors.
 *
 * WHAT IT COUNTS: `./env-config-detector.mjs` (its header lists every read
 * form, the allow classes with their reasons, and what it DOES NOT SEE).
 * Every env read in `packages/<pkg>/src` (all packages but the e2e harness)
 * and `apps/api/src`, from the TypeScript AST: `process.env.X`, an injectable
 * `env` alias, a resolved `process.env[expr]` (`<dynamic>` when it does not
 * resolve), and calls of derived env helpers (`envInt(env, "X")`). Tests,
 * fixtures, `__tripwires__` and declarations are skipped. A read counts
 * unless its name is in an allow class: schema-infra (derived from
 * deploy/env.schema types and flags), runtime-floor (derived from the
 * runtime doors' key lists) or an explicit class in ALLOW_CLASSES.
 *
 * THE BASELINE IS THE MIGRATION CHECKLIST: `env-config-baseline.json` holds a
 * ceiling per (file, name); its `total` must reach 0. Taken 2026-11-29 at
 * main b502b3c99a, nothing migrated.
 *
 * RED WHEN: a (file, name) rises above its ceiling, or a file or name not in
 * the baseline gains a read (a new one starts at 0). Make it a pod setting
 * instead (pod_settings, env as a floor), or, if it truly is a secret,
 * endpoint, path or deploy-time switch, add it to the right ALLOW_CLASSES
 * entry in the detector (reviewed like any rule change). Never hand-raise.
 *
 * LOWER IT (after a migration slice):
 *   ENV_CONFIG_UPDATE=1 npx vitest run scripts/env-config.tripwire.test.ts
 * rewrites the baseline with each ceiling lowered to its current count; it
 * never raises one or admits a new (file, name). Commit the lowered JSON with
 * the slice. `ENV_CONFIG_REPORT=1` prints the inventory (counted names with
 * their files, and reads per allow class).
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALLOW_CLASSES,
  RUNTIME_DOORS,
  classify,
  countEnvReads,
  runtimeFloorNames,
  scanEnvConfig,
  schemaInfra,
} from "./env-config-detector.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, "..");
const BASELINE = join(here, "env-config-baseline.json");

type Files = Record<string, Record<string, number>>;
type Baseline = {
  generated: string;
  how: string;
  label: string;
  total: number;
  files: Files;
};
type Counts = Map<string, Record<string, number>>;

/** (file, name) pairs above their ceiling (a missing one is a ceiling of 0). */
function rises(current: Counts, base: Files): string[] {
  const out: string[] = [];
  for (const [file, names] of current)
    for (const [name, n] of Object.entries(names)) {
      const ceiling = base[file]?.[name] ?? 0;
      if (n > ceiling)
        out.push(`${file} ${name}: baseline=${ceiling} current=${n}`);
    }
  return out.sort();
}

/** What ENV_CONFIG_UPDATE=1 writes: ceilings only fall, nothing enters. */
function lowerBaseline(current: Counts, base: Files): Files {
  const next: Files = {};
  for (const file of Object.keys(base).sort()) {
    const names: Record<string, number> = {};
    for (const name of Object.keys(base[file]!).sort()) {
      const cur = current.get(file)?.[name] ?? 0;
      if (cur > 0) names[name] = Math.min(cur, base[file]![name]!);
    }
    if (Object.keys(names).length) next[file] = names;
  }
  return next;
}

const sumFiles = (f: Files) =>
  Object.values(f).reduce(
    (a, o) => a + Object.values(o).reduce((x, y) => x + y, 0),
    0
  );

/** One sample per read form: each must count exactly these names. */
const READ_SAMPLES: [string, string, Record<string, number>][] = [
  ["a property read", "const a = process.env.FOO_MS;", { FOO_MS: 1 }],
  [
    "a literal index and a cast",
    'const a = (process.env as any)["FOO_MS"];',
    { FOO_MS: 1 },
  ],
  [
    "a destructuring",
    "const { FOO_MS, BAR_MAX: bar } = process.env;",
    { FOO_MS: 1, BAR_MAX: 1 },
  ],
  ["an `in` test", 'if ("FOO_MS" in process.env) f();', { FOO_MS: 1 }],
  [
    "an alias parameter defaulting to process.env",
    "export function f(e: Record<string, string> = process.env) { return e.FOO_MS; }",
    { FOO_MS: 1 },
  ],
  [
    "an alias parameter typed ProcessEnv",
    "export function f(source: NodeJS.ProcessEnv) { return source.FOO_MS; }",
    { FOO_MS: 1 },
  ],
  [
    "the injectable `env` convention",
    "export function f(env: Record<string, string | undefined>) { return env.FOO_MS; }",
    { FOO_MS: 1 },
  ],
  [
    "a const alias",
    "const e = process.env; export const a = e.FOO_MS;",
    { FOO_MS: 1 },
  ],
  [
    "an index through a const",
    'const K = "FOO_MS"; export const a = process.env[K];',
    { FOO_MS: 1 },
  ],
  [
    "an index through a const object's property",
    'const KEYS = { t: "FOO_MS" } as const; export const a = process.env[KEYS.t];',
    { FOO_MS: 1 },
  ],
  [
    "an index through every value of a const object",
    'const KEYS = { a: "FOO_MS", b: "BAR_MAX" }; export const f = (k: "a" | "b") => process.env[KEYS[k]];',
    { FOO_MS: 1, BAR_MAX: 1 },
  ],
  [
    "a loop over a const array (innermost declaration wins)",
    'const key = "SHADOWED"; const LIST = ["FOO_MS", ...["BAR_MAX"]]; export function f() { for (const key of LIST) g(process.env[key]); }',
    { FOO_MS: 1, BAR_MAX: 1 },
  ],
  [
    "a .filter over a const array behind a conditional",
    'const A = ["FOO_MS"]; const B = ["BAR_MAX"]; export function f(c: boolean) { const L = c ? A : B; return L.filter((k) => !process.env[k]); }',
    { FOO_MS: 1, BAR_MAX: 1 },
  ],
  [
    "a local helper: each call counts its name, the helper nothing",
    'function intFromEnv(name: string, d: number) { return Number(process.env[name] ?? d); }\nexport const a = intFromEnv("FOO_MS", 1) + intFromEnv("BAR_MAX", 2);',
    { FOO_MS: 1, BAR_MAX: 1 },
  ],
  [
    "a helper forwarding its parameter to another helper",
    'const read = (n: string) => process.env[n];\nfunction cap(name: string) { return read(name); }\nexport const a = cap("FOO_MS");',
    { FOO_MS: 1 },
  ],
  [
    "an unresolvable index is <dynamic>",
    "export const f = (i: number) => process.env[`CUSTOM_${i}_URL`];",
    { "<dynamic>": 1 },
  ],
  [
    "other spellings of process.env",
    'export const a = globalThis.process.env.FOO_MS; export const b = process["env"].BAR_MAX; export const c = process?.env.BAZ_ON;',
    { FOO_MS: 1, BAR_MAX: 1, BAZ_ON: 1 },
  ],
  [
    "an env bound by destructuring process",
    "const { env } = process; export const a = env.FOO_MS;",
    { FOO_MS: 1 },
  ],
  [
    "a compound assignment reads the value",
    'process.env.FOO_MS ||= "5"; process.env.BAR_MAX ??= "1";',
    { FOO_MS: 1, BAR_MAX: 1 },
  ],
  [
    "a rest element and an enumeration are <dynamic>",
    "const { FOO_MS, ...others } = process.env; export const all = Object.entries(process.env);",
    { FOO_MS: 1, "<dynamic>": 2 },
  ],
];

/** Code that must NOT count (each one a near-miss the detector avoids). */
const NOT_READS: [string, string][] = [
  [
    "a comment and a string naming an env var",
    '// process.env.FOO_MS\n/* process.env["BAR"] */ export const s = "process.env.FOO_MS";',
  ],
  ["a write", 'process.env.FOO_MS = "1"; delete process.env.BAR_MAX;'],
  [
    "another object's `env` (a Hono context)",
    "export const f = (c: { env: { FOO_MS: string } }) => c.env.FOO_MS;",
  ],
  [
    "a local `env` that is not the process env",
    "export function f() { const env: Record<string, string> = {}; env.FOO_MS = '1'; return env.BAR_MAX; }",
  ],
  [
    "a parameter named env of another type",
    "export function f(env: { FOO_MS: string }) { return env.FOO_MS; }",
  ],
  [
    "a whole process.env handed over (counted where its receiver reads it)",
    "export const child = { ...process.env }; spawn('x', { env: process.env });",
  ],
];

describe("behaviour is not read from the environment (per-file, per-name ratchet)", () => {
  const scan = scanEnvConfig(REPO);
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Baseline;
  const schema = schemaInfra(REPO);
  const floor = runtimeFloorNames(REPO);
  const countedTotal = sumFiles(Object.fromEntries(scan.counted));

  if (process.env.ENV_CONFIG_REPORT === "1") {
    const byName: Record<string, { reads: number; files: string[] }> = {};
    for (const [f, names] of scan.counted)
      for (const [k, v] of Object.entries(names)) {
        byName[k] ??= { reads: 0, files: [] };
        byName[k].reads += v;
        byName[k].files.push(f);
      }
    console.log(
      JSON.stringify(
        {
          files: scan.files,
          reads: scan.total,
          names: Object.keys(scan.reads).length,
          counted: countedTotal,
          countedFiles: scan.counted.size,
          byName,
          allowed: scan.allowed,
          exportedHelpers: scan.exportedHelpers,
        },
        null,
        2
      )
    );
  }

  it("scans a plausible number of files and finds real reads (non-vacuity)", () => {
    // 2026-11-29: 3,225 files, 633 reads of 264 names, 67 counted in 26 files.
    // No floor on the COUNTED reads: their target is 0 (the end-to-end test
    // below proves a counted read is seen); these floors are on all reads.
    expect(scan.files).toBeGreaterThan(2500);
    expect(scan.total).toBeGreaterThan(400);
    expect(scan.roots).toContain("apps/api/src");
    expect(scan.roots).toContain("packages/core/src");
    expect(scan.roots).not.toContain("packages/test-e2e/src");
    expect(schema.exact.size, "env.schema infra keys parsed").toBeGreaterThan(
      30
    );
    expect(schema.exact.has("DATABASE_URL")).toBe(false); // compose-built, not in the schema
    expect(schema.exact.has("JWT_SECRET")).toBe(true);
    expect(schema.exact.has("DEFAULT_AI_MODEL"), "a `str` key counts").toBe(
      false
    );
    expect(
      floor.size,
      "runtime-floor names read from the doors"
    ).toBeGreaterThan(20);
  });

  it("sees a real read of every form in code that stays (non-vacuity)", () => {
    // Pinned on reads that STAY in the env, so a migration slice never has to
    // touch this test. One per read form.
    const at = (name: string, file: string) =>
      expect(scan.sites[name] ?? [], `${name} in ${file}`).toContain(file);
    expect(scan.reads.NODE_ENV ?? 0).toBeGreaterThan(10); // property
    at(
      "SYNAP_SHARED_CLIENT_IP",
      "apps/api/src/middleware/rate-limit-classes.ts"
    ); // `env` alias
    at(
      "SKILL_RUNNER_PROCESSES",
      "packages/api/src/services/skills/runner/index.ts"
    ); // local helper
    at("RATE_LIMIT_AI_MAX", "apps/api/src/middleware/rate-limit-classes.ts"); // helper + loop over a const array
    at("SYNAP_PROCESS_ROLE", "packages/events/src/process-role.ts"); // index through a const
    at("KRATOS_SECRETS_CIPHER", "apps/api/src/startup-hooks.ts"); // .filter over a const array
    at("PATH", "packages/api/src/routers/hub-protocol/rest/commands.ts"); // for...of a const array
    // The one cross-file helper today; a new exported helper is RED here so
    // a person checks its callers are followed.
    expect(scan.exportedHelpers).toEqual({
      "packages/shared-utils/src/env-int.ts": ["envInt"],
    });
    // Each allow class sees reads (its names are checked one by one below).
    for (const cls of [
      "schema-infra",
      "runtime-floor",
      ...Object.keys(ALLOW_CLASSES),
    ])
      expect(
        Object.keys(scan.allowed[cls] ?? {}).length,
        `${cls} sees no read: the scan or the class is broken`
      ).toBeGreaterThan(0);
  });

  it("reports a helper exported by a list or by default", () => {
    const fn = "function readKnob(n: string) { return process.env[n]; }\n";
    expect(
      countEnvReads("s.ts", `${fn}export { readKnob as knob };`).exportedHelpers
    ).toEqual({ knob: 0 });
    expect(
      countEnvReads("s.ts", `${fn}export default readKnob;`).exportedHelpers
    ).toEqual({ default: 0 });
    expect(countEnvReads("s.ts", fn).exportedHelpers).toEqual({});
  });

  for (const [what, src, want] of READ_SAMPLES)
    it(`counts a read: ${what}`, () => {
      expect(countEnvReads("sample.ts", src).reads).toEqual(want);
    });

  it("counts an imported helper's calls by the name it passes", () => {
    const src =
      'import { envInt as ei } from "@synap/shared-utils";\nexport const a = ei(process.env, "FOO_MS", { default: 1, min: 1, max: 9 });';
    expect(
      countEnvReads("sample.ts", src, new Map([["envInt", 1]])).reads
    ).toEqual({ FOO_MS: 1 });
    expect(
      countEnvReads("sample.ts", src).reads,
      "not imported: unseen"
    ).toEqual({});
  });

  for (const [what, src] of NOT_READS)
    it(`does not count: ${what}`, () => {
      expect(countEnvReads("sample.ts", src).reads).toEqual({});
    });

  it("classifies by the allow classes: secrets and endpoints stay, behaviour counts", () => {
    const ctx = { schema, floor };
    expect(classify("JWT_SECRET", ctx)).toBe("schema-infra"); // token in env.schema
    expect(classify("SYNAP_IMAGE_BACKEND", ctx)).toBe("schema-infra"); // a `*` prefix key
    expect(classify("DATABASE_URL", ctx)).toBe("endpoint");
    expect(classify("RATE_LIMIT_AI_MAX", ctx)).toBe("runtime-floor");
    expect(classify("SYNAP_PROCESS_ROLE", ctx)).toBe("topology");
    expect(classify("DEFAULT_AI_MODEL", ctx)).toBeNull();
    expect(
      classify("RATE_LIMIT_MCP_MAX", ctx),
      "not a pod setting yet"
    ).toBeNull();
    expect(classify("<dynamic>", ctx)).toBeNull();
    expect(
      classify("LIMIT", ctx, "packages/api/src/scripts/user-admin-cli.ts")
    ).toBe("cli");
    expect(classify("LIMIT", ctx, "packages/api/src/services/x.ts")).toBeNull();
  });

  it("every allow class has a reason; every name is read, listed once, not already derived (no rot)", () => {
    const seen = new Map<string, string>();
    for (const [cls, c] of Object.entries(ALLOW_CLASSES)) {
      expect(
        c.why.trim().length,
        `${cls}: say why it stays in the env`
      ).toBeGreaterThan(20);
      for (const name of c.names) {
        expect(
          scan.reads[name] ?? 0,
          `${cls} ${name} is read nowhere: remove it`
        ).toBeGreaterThan(0);
        expect(
          seen.get(name),
          `${name} is in ${seen.get(name)} AND ${cls}`
        ).toBeUndefined();
        expect(
          schema.exact.has(name),
          `${name} is schema-infra already: remove it from ${cls}`
        ).toBe(false);
        expect(
          floor.has(name),
          `${name} is runtime-floor already: remove it from ${cls}`
        ).toBe(false);
        seen.set(name, cls);
      }
    }
    for (const d of RUNTIME_DOORS)
      expect(d.why.trim().length).toBeGreaterThan(20);
  });

  it("the baseline is well formed: total matches, ceilings are positive integers", () => {
    expect(baseline.total, "total must equal the sum of its files").toBe(
      sumFiles(baseline.files)
    );
    for (const [f, names] of Object.entries(baseline.files))
      for (const [k, v] of Object.entries(names))
        expect(
          Number.isInteger(v) && v > 0,
          `${f} ${k}: a ceiling is a positive integer`
        ).toBe(true);
  });

  it("no (file, name) rose above its baseline ceiling", () => {
    if (process.env.ENV_CONFIG_UPDATE === "1") {
      const files = lowerBaseline(scan.counted, baseline.files);
      const next: Baseline = {
        ...baseline,
        generated: new Date().toISOString().slice(0, 10),
        total: sumFiles(files),
        files,
      };
      writeFileSync(BASELINE, JSON.stringify(next, null, 2) + "\n");
    }
    expect(
      rises(scan.counted, baseline.files),
      "Behaviour is a pod setting, not an env var: read it from pod_settings with the env as a floor (founder, 29 Nov 2026). A true secret, endpoint, path or deploy-time switch goes in ALLOW_CLASSES (scripts/env-config-detector.mjs) with its reason. Never hand-raise the baseline"
    ).toEqual([]);
  });

  // The two mechanism tests below start from counts AT the baseline, not from
  // the live scan, so a real rise reds only the ratchet test above.
  const atCeiling: Counts = new Map(
    Object.entries(baseline.files).map(([f, o]) => [f, { ...o }])
  );

  it("the update never raises a ceiling or admits a new (file, name), and the rise stays red", () => {
    const [victim, names] = Object.entries(baseline.files).sort(
      (a, b) => Object.keys(b[1]).length - Object.keys(a[1]).length
    )[0]!;
    const [name] = Object.keys(names);
    const base = structuredClone(baseline.files);
    base[victim]![name!] = 1;
    const current: Counts = new Map([
      ...atCeiling,
      ["packages/core/src/new-file.ts", { NEW_KNOB: 2 }],
    ]);
    current.set(victim, { ...names, [name!]: 3, ANOTHER_KNOB: 1 });
    const next = lowerBaseline(current, base);
    expect(next[victim]![name!]).toBe(1);
    expect(next[victim]).not.toHaveProperty("ANOTHER_KNOB");
    expect(next).not.toHaveProperty("packages/core/src/new-file.ts");
    expect(rises(current, next)).toEqual(
      [
        "packages/core/src/new-file.ts NEW_KNOB: baseline=0 current=2",
        `${victim} ANOTHER_KNOB: baseline=0 current=1`,
        `${victim} ${name}: baseline=1 current=3`,
      ].sort()
    );
  });

  it("a new process.env.SOMETHING_NEW in a generic file is red, a secret is not (end to end)", () => {
    const dir = mkdtempSync(join(tmpdir(), "env-config-"));
    try {
      mkdirSync(join(dir, "deploy"), { recursive: true });
      copyFileSync(
        join(REPO, "deploy/env.schema"),
        join(dir, "deploy/env.schema")
      );
      const svc = join(dir, "packages/probe/src/services");
      mkdirSync(svc, { recursive: true });
      writeFileSync(
        join(svc, "probe.ts"),
        "export const knob = Number(process.env.SOMETHING_NEW ?? 5);\nexport const key = process.env.JWT_SECRET;\nexport const db = process.env.DATABASE_URL;\n"
      );
      writeFileSync(
        join(svc, "probe.test.ts"),
        "export const t = process.env.SKIPPED_IN_TESTS;\n"
      );
      mkdirSync(join(dir, "packages/test-e2e/src"), { recursive: true });
      writeFileSync(
        join(dir, "packages/test-e2e/src/setup.ts"),
        "export const t = process.env.HARNESS_ONLY;\n"
      );
      const extra = scanEnvConfig(dir, { floor });
      expect(extra.files, "the test file and the e2e harness are skipped").toBe(
        1
      );
      expect(extra.reads).toEqual({
        SOMETHING_NEW: 1,
        JWT_SECRET: 1,
        DATABASE_URL: 1,
      });
      const merged: Counts = new Map([...atCeiling, ...extra.counted]);
      expect(rises(merged, baseline.files)).toEqual([
        "packages/probe/src/services/probe.ts SOMETHING_NEW: baseline=0 current=1",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
