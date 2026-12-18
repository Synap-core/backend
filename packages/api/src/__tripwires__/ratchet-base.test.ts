import { describe, it, expect, afterAll } from "vitest";
import { execFileSync } from "child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  aboveCeiling,
  belowCeiling,
  gitIn,
  parseRenames,
  perFile,
  readBase,
  remapCeiling,
  scanCommit,
  scanDisk,
  whenBaseUnreadable,
  type Matcher,
} from "./ratchet-base.js";

/**
 * The shared base logic of the two "only goes down" ratchets, run on throwaway
 * git repositories (a full clone, a shallow clone, a rename), so the logic that
 * decides every PR's ceiling can fail on its own.
 */

const matcher: Matcher = {
  scannedPath: (p) => p.startsWith("packages/") && p.endsWith(".ts"),
  countForms: (code): Record<string, number> => {
    const n = [...code.matchAll(/\bMARKER\(/g)].length;
    return n > 0 ? { marker: n } : {};
  },
  prefilter: ["MARKER"],
};

const root = mkdtempSync(join(tmpdir(), "ratchet-base-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};
const raw = (cwd: string, args: string[]) =>
  execFileSync(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd, env: ENV, stdio: ["ignore", "pipe", "pipe"] }
  )
    .toString("utf8")
    .trim();
const put = (repo: string, path: string, body: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), body);
};
const commit = (repo: string, msg: string) => {
  raw(repo, ["add", "-A"]);
  raw(repo, ["commit", "-q", "-m", msg]);
  return raw(repo, ["rev-parse", "HEAD"]);
};
let n = 0;
const dir = (name: string) => join(root, `${name}-${n++}`);

/** An origin on main: x.ts holds one MARKER, plain.ts none. */
function makeOrigin() {
  const origin = dir("origin");
  mkdirSync(origin);
  raw(origin, ["init", "-q", "-b", "main"]);
  put(origin, "packages/a/x.ts", "export const a = MARKER(1);\n");
  put(origin, "packages/a/plain.ts", "export const b = 2;\n");
  const c1 = commit(origin, "c1");
  return { origin, c1 };
}

describe("parseRenames / remapCeiling / the ceiling", () => {
  it("reads renames from name-status -z, and nothing else", () => {
    const z =
      [
        "M",
        "packages/m.ts",
        "R095",
        "packages/old.ts",
        "packages/new.ts",
        "A",
        "packages/add.ts",
        "C080",
        "packages/src.ts",
        "packages/copy.ts",
        "D",
        "packages/gone.ts",
      ].join("\0") + "\0";
    expect([...parseRenames(z)]).toEqual([
      ["packages/old.ts", "packages/new.ts"],
    ]);
    expect(parseRenames("").size).toBe(0);
  });
  it("a renamed file inherits its old path's ceiling, and a raise still fails", () => {
    const main = new Map([["packages/old.ts", 2]]);
    const renames = new Map([["packages/old.ts", "packages/new.ts"]]);
    const moved = new Map([["packages/new.ts", 2]]);
    expect(aboveCeiling(moved, main, "n")).not.toEqual([]); // no remap: a new file
    const ceiling = remapCeiling(main, renames);
    expect(aboveCeiling(moved, ceiling, "n")).toEqual([]);
    expect(belowCeiling(moved, ceiling)).toEqual([]);
    expect(
      aboveCeiling(new Map([["packages/new.ts", 3]]), ceiling, "n")[0]
    ).toBe("packages/new.ts: 3 n, main has 2");
  });
  it("reports a file that went down, and names the noun", () => {
    const main = new Map([["packages/a.ts", 2]]);
    expect(belowCeiling(new Map(), main)).toEqual([
      "packages/a.ts: 2 on main -> 0",
    ]);
    expect(
      aboveCeiling(new Map([["packages/a.ts", 3]]), main, "emits")
    ).toEqual(["packages/a.ts: 3 emits, main has 2", "total 3, main has 2"]);
  });
  it("fails the base in CI, skips it locally", () => {
    expect(whenBaseUnreadable({ CI: "true" })).toBe("fail");
    expect(whenBaseUnreadable({ CI: "false" })).toBe("skip");
    expect(whenBaseUnreadable({})).toBe("skip");
  });
});

describe("the scans on a real repository", () => {
  it("the git scan and the disk scan agree, and visited counts files with no match", () => {
    const { origin } = makeOrigin();
    const disk = scanDisk(origin, matcher);
    expect(disk.visited).toBe(2);
    expect([...perFile(disk.counts)]).toEqual([["packages/a/x.ts", 1]]);
    expect(scanCommit(gitIn(origin), "HEAD", matcher)).toEqual(disk);
  });
});

describe("readBase on a full clone", () => {
  it("refreshes a stale origin/main before it is used", () => {
    const { origin } = makeOrigin();
    const clone = dir("clone");
    raw(root, ["clone", "-q", origin, clone]);
    put(origin, "packages/a/more.ts", "MARKER(1); MARKER(2);\n");
    const c2 = commit(origin, "c2");
    expect(raw(clone, ["rev-parse", "origin/main"])).not.toBe(c2);
    const base = readBase(gitIn(clone), matcher, { env: {} });
    expect("error" in base).toBe(false);
    expect(raw(clone, ["rev-parse", "origin/main"])).toBe(c2);
    // The clone is at c1, so the base is c1, not the new tip.
    if (!("error" in base))
      expect(base.ref).toBe(raw(clone, ["rev-parse", "HEAD"]));
  });

  it("a git mv is a rename that keeps the ceiling, a copy is a new file", () => {
    const { origin } = makeOrigin();
    const clone = dir("clone");
    raw(root, ["clone", "-q", origin, clone]);
    raw(clone, ["mv", "packages/a/x.ts", "packages/a/moved.ts"]);
    commit(clone, "mv");
    const g = gitIn(clone);
    const base = readBase(g, matcher, { env: {} });
    if ("error" in base) throw new Error(base.error);
    expect([...base.renames]).toEqual([
      ["packages/a/x.ts", "packages/a/moved.ts"],
    ]);
    const current = perFile(scanDisk(clone, matcher).counts);
    const ceiling = perFile(base.scan.counts);
    expect(aboveCeiling(current, ceiling, "n")).not.toEqual([]);
    expect(
      aboveCeiling(current, remapCeiling(ceiling, base.renames), "n")
    ).toEqual([]);
    // A second copy of the marked file is not a rename: it is above main.
    put(clone, "packages/a/copy.ts", "export const c = MARKER(1);\n");
    const grown = perFile(scanDisk(clone, matcher).counts);
    expect(
      aboveCeiling(grown, remapCeiling(ceiling, base.renames), "n")
    ).not.toEqual([]);
  });

  it("outside CI, no origin/main is a quiet skip, not a crash", () => {
    const lone = dir("lone");
    mkdirSync(lone);
    raw(lone, ["init", "-q", "-b", "main"]);
    put(lone, "packages/a/x.ts", "MARKER(1);\n");
    commit(lone, "c1");
    const base = readBase(gitIn(lone), matcher, { env: {} });
    expect("error" in base && base.error).toMatch(/no merge base/);
  });
});

describe("readBase in a shallow CI clone", () => {
  /** main: c1 c2, feat: f1 on c2, then main moves on (c3 c4 c5). */
  function shallowClone() {
    const { origin } = makeOrigin();
    put(origin, "packages/a/two.ts", "export const two = 2;\n");
    const c2 = commit(origin, "c2");
    raw(origin, ["checkout", "-q", "-b", "feat"]);
    put(origin, "packages/a/f.ts", "export const f = 1;\n");
    commit(origin, "f1");
    raw(origin, ["checkout", "-q", "main"]);
    for (const i of [3, 4, 5]) {
      put(origin, `packages/a/m${i}.ts`, `export const m = ${i};\n`);
      commit(origin, `c${i}`);
    }
    const clone = dir("shallow");
    raw(root, [
      "clone",
      "-q",
      "--depth=1",
      "--branch",
      "feat",
      `file://${origin}`,
      clone,
    ]);
    return { clone, c2 };
  }

  it("deepens until the merge base exists, and finds the real one", () => {
    const { clone, c2 } = shallowClone();
    const base = readBase(gitIn(clone), matcher, { env: { CI: "true" } });
    if ("error" in base) throw new Error(base.error);
    expect(base.ref).toBe(c2);
  });

  it("fails clearly at the cap instead of using main's tip", () => {
    const { clone } = shallowClone();
    const base = readBase(gitIn(clone), matcher, {
      env: { CI: "true" },
      deepenSteps: [1],
    });
    expect("error" in base && base.error).toMatch(/cap reached/);
  });
});
