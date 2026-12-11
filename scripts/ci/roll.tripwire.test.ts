/**
 * The sibling roll registry (scripts/ci/roll.mjs, plan b5820982 §2 step 1):
 * which siblings can roll, what regenerates their mirrors, and that a pin never
 * moves without them. Pins: the registry agrees with the real
 * sibling-pins.json and the real mirror file; a pinned sibling without a row
 * (or a row without a pin) is named; `apply` refuses a checkout that is not at
 * the target, runs regenerate then check, and writes the pin only after both;
 * a failing step leaves the pins file alone; `plan` writes nothing.
 * NOT COVERED: the real GitHub API call and the real regenerate commands
 * (they need the private sibling checkout; the CP-pinned freshness tripwire
 * and preflight cover the generated table).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SIBLINGS,
  apply,
  parseArgs,
  plan,
  registryProblems,
  render,
  selectSiblings,
  withPin,
} from "./roll.mjs";
import { CHECKS } from "../preflight.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const DIR = "synap-control-plane-api";
const PINS = new Map([[DIR, OLD]]);
// The fakes below pin control-plane-api alone. It has no mirror today (its
// tool names derive from each tool's definition), so the mirror mechanics
// run on a synthetic row under its name: generate, format, then check.
const CP_ONLY = [
  {
    dir: DIR,
    repo: "Synap-core/control-plane-api",
    mirrors: [
      {
        id: "m",
        outputs: ["m.generated.ts"],
        regenerate: [
          { cwd: "packages/api", argv: ["gen-m"] },
          { cwd: ".", argv: ["prettier", "m.generated.ts"] },
        ],
        check: [{ cwd: "packages/api", argv: ["gen-m", "--check"] }],
      },
    ],
  },
];
const pinsText = (ref: string) =>
  `${JSON.stringify(
    {
      $note: "n",
      repos: [{ dir: DIR, repo: "Synap-core/control-plane-api", ref }],
    },
    null,
    2
  )}\n`;

type Call = { argv: string[]; cwd: string };
function fakeIo(
  over: {
    head?: string | undefined;
    failOn?: string;
    target?: string;
    checkFails?: boolean;
  } = {}
) {
  const calls: Call[] = [];
  const writes: Array<[string, string]> = [];
  const io = {
    root: "/r",
    read: () => pinsText(OLD),
    write: (p: string, t: string) => void writes.push([p, t]),
    exists: () => true,
    head: () => ("head" in over ? over.head : (over.target ?? NEW)),
    resolveRef: async () => over.target ?? NEW,
    run: (argv: string[], cwd: string) => {
      calls.push({ argv, cwd });
      const bad =
        (over.failOn && argv.join(" ").includes(over.failOn)) ||
        (over.checkFails && argv.includes("--check"));
      return { code: bad ? 1 : 0, out: bad ? "boom" : "" };
    },
  };
  return { io, calls, writes };
}

describe("plan reports the pin's lag", () => {
  it("measures commits behind the target, 0 when the pin is the target, null on a failed compare", async () => {
    const f = fakeIo();
    const seen: unknown[][] = [];
    const lagIo = {
      ...f.io,
      lag: async (...a: unknown[]) => (seen.push(a), 7),
    };
    const [p] = await plan(lagIo, {}, CP_ONLY);
    expect(p.lag).toBe(7);
    expect(seen[0]).toEqual(["Synap-core/control-plane-api", OLD, NEW]);
    expect(render([p])).toContain("7 commits behind the target");
    const same = await plan(
      { ...lagIo, resolveRef: async () => OLD },
      {},
      CP_ONLY
    );
    expect(same[0].lag).toBe(0);
    const bad = await plan(
      {
        ...f.io,
        lag: async () => {
          throw new Error("404");
        },
      },
      {},
      CP_ONLY
    );
    expect(bad[0].lag).toBeNull();
    expect(render(bad)).toContain("lag     unknown");
  });
});

describe("the registry agrees with the repo", () => {
  it("has no problem against the real pins file and real mirror outputs", () => {
    const pins = new Map(
      (
        JSON.parse(readFileSync(join(REPO, "sibling-pins.json"), "utf8")) as {
          repos: Array<{ dir: string; ref: string }>;
        }
      ).repos.map((r) => [r.dir, r.ref])
    );
    expect(
      registryProblems(SIBLINGS, pins, {
        exists: (o: string) => existsSync(join(REPO, o)),
      })
    ).toEqual([]);
  });

  it("pins the control plane with no mirror, and says why", () => {
    const cp = SIBLINGS.find((r: { dir: string }) => r.dir === DIR);
    expect(cp.mirrors).toEqual([]);
    expect(cp.noMirror).toMatch(/tests read it at the pin/);
  });

  it("names a pinned sibling with no registry row", () => {
    const p = registryProblems([], new Map([[DIR, OLD]]));
    expect(p.join()).toContain(`pins ${DIR}`);
    expect(p.join()).toContain("no registry row");
  });

  it("names a registry row with no pin, and a row with no regenerate or check", () => {
    const row = {
      ...SIBLINGS[0],
      mirrors: [{ id: "m", outputs: ["x"], regenerate: [], check: [] }],
    };
    const p = registryProblems([row], new Map()).join("\n");
    expect(p).toContain("has no pin");
    expect(p).toContain("no regenerate command");
    expect(p).toContain("no check command");
  });

  it("names a mirror whose output file is missing", () => {
    expect(
      registryProblems(CP_ONLY, PINS, { exists: () => false }).join()
    ).toContain("does not exist");
  });

  it("preflight carries the check and it passes on this tree, fails on an unregistered pin", async () => {
    const check = CHECKS.find(
      (c: { id: string }) => c.id === "sibling-registry"
    );
    expect(check).toBeTruthy();
    expect((await check.run({ env: {} })).verdict).toBe("PASS");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "pins-"));
    const file = join(dir, "pins.json");
    writeFileSync(
      file,
      JSON.stringify({
        repos: [
          {
            dir: "synap-control-plane-api",
            repo: "Synap-core/control-plane-api",
            ref: OLD,
          },
          { dir: "browser", repo: "Synap-core/browser", ref: NEW },
        ],
      })
    );
    const r = await check.run({ env: {}, pinsFile: file });
    expect(r.verdict).toBe("FAIL");
    expect(r.detail).toContain("browser");
    expect(r.detail).toContain("no registry row");
  });
});

describe("withPin", () => {
  it("changes only the ref and keeps the note", () => {
    const out = withPin(pinsText(OLD), DIR, NEW);
    expect(out).toBe(pinsText(NEW));
  });
  it("refuses a branch, a short sha and an unpinned dir", () => {
    expect(() => withPin(pinsText(OLD), DIR, "main")).toThrow(/40-character/);
    expect(() => withPin(pinsText(OLD), DIR, "abc1234")).toThrow(
      /40-character/
    );
    expect(() => withPin(pinsText(OLD), "app-bases", NEW)).toThrow(/pins no/);
  });
});

describe("apply", () => {
  it("regenerates, checks, then writes the pin, in that order", async () => {
    const { io, calls, writes } = fakeIo();
    const done = await apply(io, {}, CP_ONLY);
    expect(done).toEqual([{ dir: DIR, from: OLD, to: NEW }]);
    expect(calls.map((c) => c.argv.join(" "))).toEqual([
      "gen-m",
      "prettier m.generated.ts",
      "gen-m --check",
    ]);
    expect(calls[0].cwd).toBe("/r/packages/api");
    expect(writes).toEqual([["sibling-pins.json", pinsText(NEW)]]);
  });

  it("refuses when the sibling checkout is not at the target, writing nothing", async () => {
    for (const head of ["c".repeat(40), undefined]) {
      const { io, calls, writes } = fakeIo({ head });
      await expect(apply(io, {}, CP_ONLY)).rejects.toThrow(/not at/);
      expect(calls).toEqual([]);
      expect(writes).toEqual([]);
    }
  });

  it("a failing regenerate or check leaves the pins file alone", async () => {
    for (const failOn of ["prettier", "--check", "gen-m"]) {
      const { io, writes } = fakeIo({ failOn });
      await expect(apply(io, {}, CP_ONLY)).rejects.toThrow(/exited 1/);
      expect(writes).toEqual([]);
    }
  });

  it("refuses to run while the registry and pins disagree", async () => {
    const { io, calls, writes } = fakeIo();
    await expect(apply(io, {}, [])).rejects.toThrow(/no registry row/);
    expect(calls).toEqual([]);
    expect(writes).toEqual([]);
  });
});

describe("plan", () => {
  it("writes nothing and says the mirrors are stale when the check fails", async () => {
    const { io, writes } = fakeIo({ checkFails: true });
    const [p] = await plan(io, {}, CP_ONLY);
    expect(writes).toEqual([]);
    expect(p).toMatchObject({
      pin: OLD,
      target: NEW,
      pinMoves: true,
      mirrorsChanged: true,
    });
    expect(render([p])).toContain("STALE");
  });
  it("says unchanged when the check passes at the target", async () => {
    const { io } = fakeIo();
    const [p] = await plan(io, {}, CP_ONLY);
    expect(p.mirrorsChanged).toBe(false);
  });
  it("does not guess when the checkout is elsewhere, and runs no command", async () => {
    const { io, calls } = fakeIo({ head: "c".repeat(40) });
    const [p] = await plan(io, {}, CP_ONLY);
    expect(p.mirrorsChanged).toBeNull();
    expect(calls).toEqual([]);
    expect(render([p])).toContain("unknown");
  });
  it("uses --ref over the default head", async () => {
    const asked: Array<string | undefined> = [];
    const { io } = fakeIo();
    io.resolveRef = async (_r: string, ref?: string) => (asked.push(ref), NEW);
    await plan(io, { ref: OLD }, CP_ONLY);
    await plan(io, {}, CP_ONLY);
    expect(asked).toEqual([OLD, "HEAD"]);
  });
});

describe("a sibling with no mirror (app-bases)", () => {
  const APP = "synap-app";
  const both = (cp: string, app: string) =>
    `${JSON.stringify(
      {
        $note: "n",
        repos: [
          { dir: DIR, repo: "Synap-core/control-plane-api", ref: cp },
          { dir: APP, repo: "Synap-core/app-bases", ref: app },
          // Every registered sibling is pinned (registryProblems): the CLI's
          // pin stays where it is here.
          { dir: "synap-cli", repo: "Synap-core/synap-cli", ref: OLD },
        ],
      },
      null,
      2
    )}\n`;
  const appIo = (head: string | undefined) => {
    const f = fakeIo({ head });
    f.io.read = () => both(OLD, OLD);
    return f;
  };

  it("is registered with its reason and no mirror", () => {
    const row = SIBLINGS.find((r: { dir: string }) => r.dir === APP);
    expect(row).toMatchObject({ repo: "Synap-core/app-bases", mirrors: [] });
    expect(String(row.noMirror)).toMatch(/\.\.\/synap-app/);
  });

  it("an empty mirror list without a reason is a problem, and so is a reason beside mirrors", () => {
    const pins = new Map([[APP, OLD]]);
    const bare = { dir: APP, repo: "Synap-core/app-bases", mirrors: [] };
    expect(registryProblems([bare], pins).join()).toContain("lists no mirror");
    expect(registryProblems([{ ...bare, noMirror: "why" }], pins)).toEqual([]);
    expect(
      registryProblems(
        [{ ...CP_ONLY[0], noMirror: "why" }],
        new Map([[DIR, OLD]])
      ).join()
    ).toContain("keep one");
  });

  it("apply writes its pin alone, with no checkout and no command", async () => {
    const { io, calls, writes } = appIo(undefined);
    const done = await apply(io, { sibling: APP, ref: NEW });
    expect(done).toEqual([{ dir: APP, from: OLD, to: NEW }]);
    expect(calls).toEqual([]);
    expect(writes).toEqual([["sibling-pins.json", both(OLD, NEW)]]);
  });

  it("plan says it has no mirror and runs nothing", async () => {
    const { io, calls } = appIo(NEW);
    const [p] = await plan(io, { sibling: APP });
    expect(p.mirrorsChanged).toBeNull();
    expect(render([p])).toContain("mirrors none (");
    expect(calls).toEqual([]);
  });

  it("a no-mirror row without a mirrors key plans and applies too", async () => {
    const bare = [
      CP_ONLY[0],
      { dir: APP, repo: "Synap-core/app-bases", noMirror: "why" },
      { dir: "synap-cli", repo: "Synap-core/synap-cli", noMirror: "why" },
    ];
    const { io, writes } = appIo(undefined);
    const [p] = await plan(io, { sibling: APP }, bare);
    expect(p.noMirror).toBe("why");
    await apply(io, { sibling: APP, ref: NEW }, bare);
    expect(writes).toEqual([["sibling-pins.json", both(OLD, NEW)]]);
  });

  it("refuses one --ref for every sibling", async () => {
    const { io, writes } = appIo(NEW);
    await expect(apply(io, { ref: NEW })).rejects.toThrow(/pass --sibling/);
    await expect(plan(io, { ref: NEW })).rejects.toThrow(/pass --sibling/);
    expect(writes).toEqual([]);
  });
});

describe("the CLI surface", () => {
  it("parses --sibling and --ref, rejects the unknown", () => {
    expect(parseArgs(["plan", "--sibling", DIR, "--ref=" + NEW])).toEqual({
      command: "plan",
      opts: { sibling: DIR, ref: NEW },
    });
    expect(() => parseArgs(["plan", "--nope"])).toThrow(/unknown argument/);
  });
  it("selects one registered sibling and refuses an unregistered one", () => {
    expect(selectSiblings(SIBLINGS, DIR)).toHaveLength(1);
    expect(() => selectSiblings(SIBLINGS, "app-bases")).toThrow(/not rollable/);
  });
});
