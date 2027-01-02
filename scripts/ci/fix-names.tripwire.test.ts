/**
 * fix-names.mjs: a PR titled `fix` names the problem it closes, and the
 * third fix on one subject is asked for a guard (founder, 30 Dec 2026). A
 * WARNING in one PR comment, never a failing check. This pins the body
 * reading (and that it agrees with the pod's keyed-id-lines grammar, which a
 * plain node script cannot import), both warnings, the definition of "same
 * subject", and what the comment may not do. The merge bot driving it end to
 * end: merge-bot.tripwire.test.ts ("a fix names its problem").
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 *
 * NOT covered (needs the live API): that GitHub lists closed PRs in the order
 * the history reader relies on; the measurement that chose the definition (30
 * Nov - 30 Dec 2026, 634 merged fixes, 70 flagged) is in the commit message.
 */
import { describe, expect, it } from "vitest";
import { parseKeyedIdLines } from "../../packages/types/src/automations/keyed-id-lines.ts";
import {
  FIX_NAMES_MARKER,
  CALL_CAP,
  SAME_SUBJECT_MAX_FILES,
  fixNamesComment,
  fixScope,
  hasGuardLine,
  isFixTitle,
  namesItsProblem,
  readRepeats,
  sameSubjectFixes,
  sayFixNames,
  sourceFiles,
  // @ts-expect-error — plain ESM script, no declarations
} from "./fix-names.mjs";

describe("fix-names: the title", () => {
  it("a fix is `fix`, `fix:` or `fix(scope):` in any case, never `fixture` or `fixes`", () => {
    for (const t of ["fix: a", "Fix(api): a", "fix(a, b): c", " fix something"])
      expect(isFixTitle(t)).toBe(true);
    for (const t of ["fixture: a", "fixes a", "feat: fix a", "", null])
      expect(isFixTitle(t)).toBe(false);
  });
  it("the scope is the first one, lowercased; none without parentheses", () => {
    expect(fixScope("fix(Import, api): x")).toBe("import");
    expect(fixScope("fix: x")).toBeNull();
    expect(fixScope("fix(): x")).toBeNull();
  });
});

const LINES: [string, string, boolean][] = [
  ["an id", "Fixes-finding: 630ff4f7", true],
  [
    "several, marks, a uuid",
    "Fixes-finding: `630FF4F7`, 8a0b5606-4b34-46e3-968c-791dea41e4a1",
    true,
  ],
  ["a report", "Fixes-report: 5a32ead4", true],
  [
    "a list mark and a quote",
    "- Fixes-finding: 630ff4f7\n> Fixes-report: aaaaaa",
    true,
  ],
  ["bold key", "**Fixes-finding:** c79d7be2", true],
  ["none with a reason", "Fixes-finding: none (a typo in a comment)", true],
  ["none with an all-hex reason", "Fixes-finding: none (decade)", true],
  ["none in capitals", "fixes-finding: NONE (docs only)", true],
  ["bare none", "Fixes-finding: none", false],
  ["none with an empty reason", "Fixes-finding: none ()", false],
  ["nothing after the key", "Fixes-finding:", false],
  ["a too short id", "Fixes-finding: 887ed", false],
  ["prose", "Fixes-finding: see the issue", false],
  ["mid-line", "see Fixes-finding: 630ff4f7 here", false],
  ["another key", "Fixes: 630ff4f7\nFindings: 630ff4f7", false],
  ["no body", "", false],
];

describe("fix-names: a body that names its problem", () => {
  for (const [what, body, want] of LINES)
    it(`${what}: ${want}`, () => {
      expect(namesItsProblem(body)).toBe(want);
    });
  it("an absent body names nothing", () => {
    expect(namesItsProblem(null)).toBe(false);
    expect(namesItsProblem(undefined)).toBe(false);
  });
  it("a body of 65k marks is read in no time (a security review of the grammar, 24 Dec)", () => {
    const t = Date.now();
    namesItsProblem(`Fixes-finding: ${"`".repeat(65_000)}`);
    namesItsProblem(`${" ".repeat(65_000)}Fixes-finding`);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe("fix-names: the same grammar as the pod's (keyed-id-lines.ts)", () => {
  // The step that closes the problems reads with parseKeyedIdLines. A line
  // this script calls "names a problem" through ids must give ids there; a
  // `none (<reason>)` line must give none there, whatever its reason.
  for (const [what, body, want] of LINES)
    it(`${what}`, () => {
      const ids = ["Fixes-finding", "Fixes-report"].flatMap((k) =>
        parseKeyedIdLines(body, k)
      );
      const none = /\bnone\b/i.test(body);
      if (none) expect(ids).toEqual([]);
      else expect(namesItsProblem(body)).toBe(ids.length > 0);
      if (want && !none) expect(ids.length).toBeGreaterThan(0);
    });
});

describe("fix-names: the Guard line", () => {
  it("a Guard line with a value", () => {
    expect(hasGuardLine("Guard: a tripwire on the door")).toBe(true);
    expect(hasGuardLine("- Guard: none (a one-off data fix)")).toBe(true);
    expect(hasGuardLine("Guard:")).toBe(false);
    expect(hasGuardLine("a guard: not at the start of a line")).toBe(false);
  });
});

describe("fix-names: the source files", () => {
  it("leaves out tests, generated files, locks, docs, json, workflows and scripts/ci", () => {
    expect(
      sourceFiles([
        "packages/api/src/a.ts",
        "packages/api/src/a.test.ts",
        "packages/api-types/src/generated.d.ts",
        "packages/database/src/utils/builtin-fields-v1.2.13.gen.mjs",
        "packages/api/src/contracts/generated/x.schema.json",
        "docs/some-guide.md",
        "pnpm-lock.yaml",
        "docs/x.md",
        "package.json",
        ".github/workflows/ci.yml",
        "scripts/ci/merge-bot.mjs",
        "packages/api/src/a.ts",
      ])
    ).toEqual(["packages/api/src/a.ts"]);
  });
});

const fix = (number: number, scope: string, files: string[], title = "x") => ({
  number,
  title: `fix(${scope}): ${title}`,
  scope,
  files,
});

describe("fix-names: the same subject (the third fix)", () => {
  const A = "packages/api/src/import/a.ts";
  const history = [fix(10, "import", [A]), fix(11, "import", [A, "b.ts"])];

  it("two earlier fixes of the scope that share a source file: a repeat, with those PRs", () => {
    const r = sameSubjectFixes({ scope: "import", files: [A], history });
    expect(r.map((x: { number: number }) => x.number)).toEqual([10, 11]);
    expect(r[0].shared).toBe(A);
  });
  it("one earlier fix is not a repeat", () => {
    expect(
      sameSubjectFixes({
        scope: "import",
        files: [A],
        history: history.slice(0, 1),
      })
    ).toEqual([]);
  });
  it("another scope, or no shared file, is another subject", () => {
    expect(sameSubjectFixes({ scope: "api", files: [A], history })).toEqual([]);
    expect(
      sameSubjectFixes({ scope: "import", files: ["z.ts"], history })
    ).toEqual([]);
    expect(sameSubjectFixes({ scope: null, files: [A], history })).toEqual([]);
  });
  it("a sweeping fix (too many source files), its own or an earlier one, shares files by chance", () => {
    const many = Array.from(
      { length: SAME_SUBJECT_MAX_FILES + 1 },
      (_, i) => `f${i}.ts`
    );
    expect(
      sameSubjectFixes({ scope: "import", files: [A, ...many], history })
    ).toEqual([]);
    const big = [
      fix(10, "import", [A, ...many]),
      fix(11, "import", [A, ...many]),
    ];
    expect(
      sameSubjectFixes({ scope: "import", files: [A], history: big })
    ).toEqual([]);
  });
  it("barrel files (index.ts, .d.ts, schema.ts) are not a shared subject", () => {
    for (const barrel of [
      "packages/api/src/index.ts",
      "x/generated.d.ts",
      "x/schema.ts",
    ])
      expect(
        sameSubjectFixes({
          scope: "import",
          files: [barrel],
          history: [fix(10, "import", [barrel]), fix(11, "import", [barrel])],
        })
      ).toEqual([]);
  });
});

describe("fix-names: the comment", () => {
  const repeats = [
    {
      number: 10,
      title: "fix(import): a @ping `x` <b>y</b>\nsecond",
      shared: "a.ts",
    },
    { number: 11, title: "fix(import): z", shared: "a.ts" },
  ];
  it("starts with the marker; says which line to add and where to look", () => {
    const c = fixNamesComment({ needsName: true, repeats: [] });
    expect(c.startsWith(FIX_NAMES_MARKER)).toBe(true);
    expect(c).toContain("Fixes-finding: <id>");
    expect(c).toContain("Fixes-report: <id>");
    expect(c).toContain("Fixes-finding: none (");
    expect(c).toContain("synap ask");
    expect(c).toContain("Fixes-finding: none (private)");
    expect(c).not.toContain("Guard:");
  });
  it("names the earlier fixes and asks for the guard, or a line saying why not", () => {
    const c = fixNamesComment({ needsName: false, repeats });
    expect(c).toContain("#10");
    expect(c).toContain("#11");
    expect(c).toContain("Guard: <the check>");
    expect(c).toContain("Guard: none (<why not>)");
    expect(c).not.toContain("Fixes-finding: <id>");
  });
  it("a title in it cannot ping, link or break the line", () => {
    const c = fixNamesComment({ needsName: false, repeats });
    expect(c).not.toMatch(/@ping|<b>|`x`/);
    expect(c.split("\n").filter((l) => l.startsWith("- #10"))).toHaveLength(1);
  });
});

// A fake `gh api`: closed PRs and their files, by number; every comment kept.
type Row = {
  number: number;
  title: string;
  merged_at: string;
  updated_at?: string;
};
function fakeGh(rows: Row[], files: Record<number, string[]>, fail = false) {
  const posted: string[] = [];
  const reads: string[] = [];
  return {
    posted,
    reads,
    rest(
      path: string,
      opts: { method?: string; body?: { body: string } } = {}
    ) {
      if (opts.method === "POST") {
        posted.push(opts.body?.body ?? "");
        return { id: 1 };
      }
      reads.push(path);
      if (path.startsWith("search/issues")) {
        if (fail) throw new Error("HTTP 502");
        return /page=1&/.test(path)
          ? {
              items: rows.map((r) => ({
                number: r.number,
                title: r.title,
                closed_at: r.merged_at,
                pull_request: { merged_at: r.merged_at },
              })),
            }
          : { items: [] };
      }
      const m = /pulls\/(\d+)\/files/.exec(path);
      if (m)
        return (files[Number(m[1])] ?? []).map((filename) => ({ filename }));
      throw new Error(`unknown ${path}`);
    },
  };
}
const NOW = Date.parse("2026-12-30T12:00:00Z");
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const A = "packages/api/src/import/a.ts";
const row = (number: number, title: string, ago: number): Row => ({
  number,
  title,
  merged_at: day(ago),
  updated_at: day(ago),
});
const pr = (over: Record<string, unknown> = {}) => ({
  number: 100,
  title: "fix(import): a third one",
  body: "What.\n",
  createdAt: day(0),
  author: { login: "someone" },
  comments: { nodes: [] },
  ...over,
});
const ctx = (over: Record<string, unknown> = {}) => {
  const lines: string[] = [];
  return {
    lines,
    c: {
      dryRun: false,
      token: "bot",
      readToken: "read",
      log: (l: string) => lines.push(l),
      now: NOW,
      cache: {},
      ...over,
    },
  };
};
const HISTORY: Row[] = [
  row(10, "fix(import): one", 3),
  row(11, "fix(import): two", 9),
  row(12, "fix(import): too old", 31),
  row(13, "fix(api): other scope", 2),
  row(14, "feat(import): not a fix", 2),
];
const FILES = { 100: [A], 10: [A], 11: [A], 12: [A], 13: [A], 14: [A] };

describe("fix-names: the warning, once, on a `fix` PR", () => {
  it("no named problem: told to add the line, once", () => {
    const g = fakeGh([], { 100: [A] });
    const { c } = ctx();
    expect(sayFixNames(g, "o/r", pr(), c)).toBe(true);
    expect(g.posted).toHaveLength(1);
    expect(g.posted[0].startsWith(FIX_NAMES_MARKER)).toBe(true);
    // told: the marker is among its comments
    const again = pr({ comments: { nodes: [{ body: g.posted[0] }] } });
    expect(sayFixNames(g, "o/r", again, c)).toBe(false);
    expect(g.posted).toHaveLength(1);
  });
  it("a PR that names its problem, or says none with a reason, is not told", () => {
    for (const body of [
      "Fixes-finding: 630ff4f7",
      "Fixes-finding: none (docs)",
    ]) {
      const g = fakeGh([], { 100: [A] });
      expect(sayFixNames(g, "o/r", pr({ body }), ctx().c)).toBe(false);
      expect(g.posted).toEqual([]);
    }
  });
  it("not a fix, Dependabot's, or already in the merge queue: not told", () => {
    const g = fakeGh([], { 100: [A] });
    const { c } = ctx({
      skip: (p: { author: { login: string } }) =>
        p.author.login === "dependabot",
    });
    expect(sayFixNames(g, "o/r", pr({ title: "feat: a" }), c)).toBe(false);
    expect(
      sayFixNames(g, "o/r", pr({ author: { login: "dependabot" } }), c)
    ).toBe(false);
    expect(sayFixNames(g, "o/r", pr({ isInMergeQueue: true }), c)).toBe(false);
    expect(g.posted).toEqual([]);
  });
  it("the third fix of a subject: told so, with the two PRs of the last 30 days, even when it names its problem", () => {
    const g = fakeGh(HISTORY, FILES);
    const { c } = ctx();
    expect(
      sayFixNames(g, "o/r", pr({ body: "Fixes-finding: 630ff4f7" }), c)
    ).toBe(true);
    const body = g.posted[0];
    expect(body).toContain("#10");
    expect(body).toContain("#11");
    expect(body).not.toMatch(/#12|#13|#14/);
    expect(body).not.toContain("Fixes-finding: <id>");
    expect(body).toContain("Guard:");
  });
  it("a Guard line answers the repeat: nothing said when the problem is named too", () => {
    const g = fakeGh(HISTORY, FILES);
    const body = "Fixes-finding: 630ff4f7\nGuard: none (a one-off)";
    expect(sayFixNames(g, "o/r", pr({ body }), ctx().c)).toBe(false);
    expect(g.reads.filter((p) => p.startsWith("search/issues"))).toEqual([]);
  });
  it("without a scope the history is not read", () => {
    const g = fakeGh(HISTORY, FILES);
    expect(
      sayFixNames(
        g,
        "o/r",
        pr({ title: "fix: a", body: "Fixes-finding: 630ff4f7" }),
        ctx().c
      )
    ).toBe(false);
    expect(g.reads).toEqual([]);
  });
  it("the history unreadable: only the name warning, logged, never a failure", () => {
    const g = fakeGh(HISTORY, FILES, true);
    const x = ctx();
    expect(sayFixNames(g, "o/r", pr(), x.c)).toBe(true);
    expect(g.posted[0]).toContain("Fixes-finding: <id>");
    expect(g.posted[0]).not.toContain("already fixed");
    expect(x.lines.join("\n")).toContain("::warning::#100");
  });
  it("a dry run says what it would do and writes nothing", () => {
    const g = fakeGh([], { 100: [A] });
    const x = ctx({ dryRun: true });
    expect(sayFixNames(g, "o/r", pr(), x.c)).toBe(true);
    expect(g.posted).toEqual([]);
    expect(x.lines.join("\n")).toContain("#100 WOULD be told");
  });
  it("a PR that is not new to the bot, and names its problem, costs no read at all, on every pass", () => {
    const g = fakeGh(HISTORY, FILES);
    const { c } = ctx();
    const old = pr({
      body: "Fixes-finding: 630ff4f7",
      createdAt: new Date(NOW - 2 * 3_600_000).toISOString(),
    });
    for (let pass = 0; pass < 3; pass++)
      expect(sayFixNames(g, "o/r", old, c)).toBe(false);
    expect(g.reads).toEqual([]);
  });
  it("made ready in the last hour counts as new, created long ago", () => {
    const g = fakeGh(HISTORY, FILES);
    const body = "Fixes-finding: 630ff4f7";
    const longAgo = new Date(NOW - 9 * 86_400_000).toISOString();
    expect(
      sayFixNames(g, "o/r", pr({ body, createdAt: longAgo }), ctx().c)
    ).toBe(false);
    expect(g.reads).toEqual([]);
    const ready = { nodes: [{ createdAt: day(0) }] };
    expect(
      sayFixNames(
        g,
        "o/r",
        pr({ body, createdAt: longAgo, readied: ready }),
        ctx().c
      )
    ).toBe(true);
  });
  it("one pass spends at most its call cap on repeat checks, then stops quietly", () => {
    const g = fakeGh(HISTORY, FILES);
    const x = ctx({ cache: { budget: { left: 3 } } });
    // own files 1 + search 1 + one candidate's files 1, then the cap
    expect(
      sayFixNames(g, "o/r", pr({ body: "Fixes-finding: 630ff4f7" }), x.c)
    ).toBe(false);
    expect(g.reads).toHaveLength(3);
    expect(x.lines.join("\n")).toContain("calls on repeat checks");
    expect(x.lines.join("\n")).not.toContain("::warning");
    // a second new PR in the same pass reads nothing more
    expect(
      sayFixNames(
        g,
        "o/r",
        pr({ number: 101, body: "Fixes-finding: 630ff4f7" }),
        x.c
      )
    ).toBe(false);
    expect(g.reads).toHaveLength(3);
    expect(CALL_CAP).toBeLessThanOrEqual(80);
  });
  it("a cap reached still gives the name warning", () => {
    const g = fakeGh(HISTORY, FILES);
    expect(
      sayFixNames(g, "o/r", pr(), ctx({ cache: { budget: { left: 0 } } }).c)
    ).toBe(true);
    expect(g.posted[0]).toContain("Fixes-finding: <id>");
    expect(g.posted[0]).not.toContain("already fixed");
  });
  it("the comment says how to wave off a repeat about another fault", () => {
    const c = fixNamesComment({
      needsName: false,
      repeats: [{ number: 1, title: "t", shared: "a.ts" }],
    });
    expect(c).toContain("Guard: none (different fault)");
  });
  it("one pass reads the search and each PR's files once", () => {
    const g = fakeGh(HISTORY, FILES);
    const { c } = ctx();
    const read = (number: number) =>
      readRepeats(g, "o/r", pr({ number }), {
        token: "r",
        now: NOW,
        log: () => {},
        cache: c.cache,
      });
    read(100);
    read(101);
    expect(g.reads.filter((p) => p.startsWith("search/issues"))).toHaveLength(
      1
    );
    expect(g.reads.filter((p) => p.includes("pulls/10/files"))).toHaveLength(1);
  });
});
