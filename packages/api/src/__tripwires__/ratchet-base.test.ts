import { describe, it, expect, afterAll } from "vitest";
import { execFileSync, spawn } from "child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import {
  aboveCeiling,
  belowCeiling,
  gitIn,
  parseRenames,
  perFile,
  readBase,
  remapCeiling,
  run,
  scanCommit,
  scanDisk,
  whenBaseUnreadable,
  withLock,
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

  /** HEAD's own fetches; `replaced`: GitHub's answer for a commit no ref names. */
  function headFetches(clone: string, replaced: boolean) {
    const g = gitIn(clone);
    const head = raw(clone, ["rev-parse", "HEAD"]);
    const boundary = join(clone, ".git", "shallow");
    const fetched: string[] = [];
    const base = readBase(
      (args, input, ms) => {
        const ofHead = args[0] === "fetch" && args.at(-1) === head;
        const how = args.find((a) => /^--(deepen|depth)=/.test(a)) ?? "";
        if (ofHead) fetched.push(how);
        if (ofHead && replaced && how.startsWith("--deepen="))
          return Buffer.from("");
        const out = g(args, input, ms);
        // Some versions of git deepen HEAD along with main; GitHub does not.
        if (replaced && args[0] === "fetch" && !ofHead) {
          // No boundary left: git has taken the file away.
          const cut = existsSync(boundary)
            ? readFileSync(boundary, "utf8")
            : "";
          if (!cut.includes(head)) writeFileSync(boundary, `${cut}${head}\n`);
        }
        return out;
      },
      matcher,
      { env: { CI: "true" } }
    );
    return { base, fetched };
  }

  // Plain git deepens such a commit; GitHub does nothing and says nothing
  // (six replaced merge commits tried, 2026-12-25), so its answer is played.
  it("a merge commit GitHub replaced while the run waited: the base is still found", () => {
    const { clone, c2 } = shallowClone();
    const { base, fetched } = headFetches(clone, true);
    if ("error" in base) throw new Error(base.error);
    expect(base.ref).toBe(c2);
    expect(fetched).toEqual(["--deepen=50", "--depth=51"]);
  });

  it("a HEAD that deepens is fetched once per step", () => {
    const { clone, c2 } = shallowClone();
    const { base, fetched } = headFetches(clone, false);
    if ("error" in base) throw new Error(base.error);
    expect(base.ref).toBe(c2);
    expect(fetched).toEqual(["--deepen=50"]);
  });

  it("fails clearly at the cap instead of using main's tip", () => {
    const { clone } = shallowClone();
    const base = readBase(gitIn(clone), matcher, {
      env: { CI: "true" },
      deepenSteps: [1],
    });
    expect("error" in base && base.error).toMatch(/cap reached/);
  });

  it("a second resolve reuses the first without fetching, and agrees", () => {
    const { clone, c2 } = shallowClone();
    const first = readBase(gitIn(clone), matcher, { env: { CI: "true" } });
    const g = gitIn(clone);
    const calls: string[][] = [];
    const second = readBase(
      (args, input, ms) => {
        calls.push(args);
        return g(args, input, ms);
      },
      matcher,
      { env: { CI: "true" } }
    );
    if ("error" in first || "error" in second) throw new Error("no base");
    expect(first.ref).toBe(c2);
    expect(second.ref).toBe(c2);
    expect(calls.filter((a) => a[0] === "fetch")).toEqual([]);
  });

  /**
   * The bug itself: both ratchets resolve the base at collection time, in
   * separate processes of one run, and git takes `shallow.lock` for each
   * fetch, so the loser died. Two REAL processes, three rounds. Without the
   * lock around the resolve this goes red.
   */
  it("two processes resolving one shallow clone at once both succeed and agree", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const script = join(root, "resolve-child.mjs");
    writeFileSync(
      script,
      `import { existsSync } from "node:fs";
import { readBase, gitIn } from ${JSON.stringify(pathToFileURL(join(here, "ratchet-base.ts")).href)};
const m = { scannedPath: (p) => p.endsWith(".ts"), countForms: () => ({}), prefilter: ["MARKER"] };
// Start together, and never retry: only the lock may keep them apart. Each
// child says it is up, then spins until the parent, having heard BOTH, drops
// the go file (a fixed start time had to guess the slowest start: 8 s a round).
console.log("ready");
while (!existsSync(process.argv[3])) { /* barrier */ }
const b = readBase(gitIn(process.argv[2]), m, { env: { CI: "true" }, attempts: 1 });
console.log(JSON.stringify("error" in b ? { error: b.error } : { ref: b.ref }));
`
    );
    const child = (clone: string, go: string, up: () => void) =>
      new Promise<{ code: number | null; out: string; err: string }>((done) => {
        const c = spawn(
          process.execPath,
          ["--import", "tsx", script, clone, go],
          {
            cwd: here,
            stdio: ["ignore", "pipe", "pipe"],
          }
        );
        let out = "";
        let err = "";
        let said = false;
        const ready = () => {
          if (said) return;
          said = true;
          up();
        };
        c.stdout.on("data", (d) => {
          out += d;
          if (/^ready$/m.test(out)) ready();
        });
        c.stderr.on("data", (d) => (err += d));
        // A child that dies before it is up must not hold the other forever.
        c.on("close", (code) => {
          ready();
          done({ code, out, err });
        });
      });
    for (let round = 0; round < 3; round++) {
      const { clone, c2 } = shallowClone();
      const go = join(root, `go-${round}`);
      let up = 0;
      const arrived = () => {
        if (++up === 2) writeFileSync(go, ""); // both are up: go at once
      };
      const both = await Promise.all([
        child(clone, go, arrived),
        child(clone, go, arrived),
      ]);
      for (const r of both) {
        expect(r.code, r.err).toBe(0);
        expect(JSON.parse(r.out.trim().split("\n").pop()!)).toEqual({
          ref: c2,
        });
      }
      expect(existsSync(join(clone, ".git", "shallow.lock"))).toBe(false);
      expect(existsSync(join(clone, ".git", "ratchet-base.lock"))).toBe(false);
    }
  }, 240_000);

  it("a fetch that fails says why (git's own message), not only that it failed", () => {
    const { clone } = shallowClone();
    raw(clone, ["remote", "set-url", "origin", "file:///nonexistent-ratchet"]);
    const base = readBase(gitIn(clone), matcher, {
      env: { CI: "true" },
      pause: () => {},
    });
    expect("error" in base && base.error).toMatch(
      /cannot fetch origin\/main: .*nonexistent-ratchet/
    );
  });
});

describe("the lock and the retry", () => {
  it("waits for a held lock, then runs and releases", () => {
    const lock = join(dir("lock"), "l");
    mkdirSync(lock, { recursive: true });
    spawn(
      process.execPath,
      [
        "-e",
        `setTimeout(() => require("fs").rmdirSync(${JSON.stringify(lock)}), 400)`,
      ],
      { stdio: "ignore" }
    ).unref();
    const t = Date.now();
    expect(withLock(lock, () => "ran", { waitMs: 10_000 })).toBe("ran");
    expect(Date.now() - t).toBeGreaterThanOrEqual(300);
    expect(existsSync(lock)).toBe(false);
  });

  it("breaks a stale lock at once, and gives up on a fresh one", () => {
    const lock = join(dir("lock"), "l");
    mkdirSync(lock, { recursive: true });
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(lock, old, old);
    expect(withLock(lock, () => "ran", { staleMs: 1000 })).toBe("ran");
    mkdirSync(lock);
    expect(() => withLock(lock, () => "ran", { waitMs: 200 })).toThrow(
      /waited/
    );
    rmSync(lock, { recursive: true });
  });

  it("releases the lock when the work throws", () => {
    const lock = join(dir("lock"), "l");
    mkdirSync(dirname(lock));
    expect(() =>
      withLock(lock, () => {
        throw new Error("boom");
      })
    ).toThrow("boom");
    expect(existsSync(lock)).toBe(false);
  });

  it("retries a transient git failure, not a permanent one, and keeps stderr", () => {
    const lockErr = () => {
      throw Object.assign(new Error("x"), {
        stderr: Buffer.from(
          "fatal: Unable to create '.git/shallow.lock': File exists."
        ),
      });
    };
    let n = 0;
    const flaky = () => {
      if (n++ < 2) lockErr();
      return Buffer.from("");
    };
    expect(run(flaky, ["fetch"], undefined, 3, () => {})).toEqual({ ok: true });
    expect(n).toBe(3);
    let m = 0;
    const permanent = () => {
      m++;
      throw Object.assign(new Error("x"), {
        stderr: Buffer.from("fatal: bad object"),
      });
    };
    expect(run(permanent, ["fetch"], undefined, 3, () => {})).toEqual({
      ok: false,
      err: "fatal: bad object",
    });
    expect(m).toBe(1);
    const stuck = () => lockErr();
    const r = run(stuck, ["fetch"], undefined, 2, () => {});
    expect(!r.ok && r.err).toMatch(/shallow\.lock/);
  });
});
