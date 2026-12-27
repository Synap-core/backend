import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { describeCallSiteRatchet } from "./call-site-ratchet.js";
import { listSourceFiles, REPO } from "./source-scope.js";

/**
 * TRIPWIRE — hand-wired reactors only go DOWN. One door for "when X happens,
 * do Y": a row of `BUILT_IN_REACTIONS` (`packages/jobs/src/utils/reactions.ts`).
 *
 * Two checks. Each one that stays is NAMED below with its reason, exactly: an
 * unknown one fails, and so does an entry whose reactor is gone. And no file
 * holds more than main does, so a new one cannot pass by adding its own entry.
 *
 * NOT covered: what a reactor already registered does (it can grow a second
 * reaction inside itself), a registration through an alias or a wrapper of
 * `registerReactor`, and a subscriber that is not a reactor (a cron, a worker,
 * a direct call beside the write).
 */
describeCallSiteRatchet({
  noun: "registerReactor() calls",
  insteadDo:
    "Do not hand-wire a reactor: declare the reaction in BUILT_IN_REACTIONS (packages/jobs/src/utils/reactions.ts), the one door.",
  forms: { registerReactor: /\bregisterReactor\s*\(/g },
  prefilter: ["registerReactor"],
  sample: [
    "export function registerReactor(reactor: Reactor): void {}",
    "// a new reaction = registerReactor(...)",
    "/* registerReactor(x) */",
    "export { registerReactor, getReactors };",
    "registerReactor(searchIndexReactor);",
    "  registerReactor(waitsReactor);",
  ],
  expected: { registerReactor: 2 },
});

/**
 * What stays hand-wired: it moves facts to an engine, or rebuilds data derived
 * from a row. None decides anything a person would call a rule.
 */
const PLUMBING: Record<string, string> = {
  // The delivery engines.
  reactions: "the rules engine itself",
  waits: "the Waits engine",
  "hold-resume": "the engine that resumes a held thing",
  "automation-trigger-match": "hands every event to the person's automations",
  "observation-trigger":
    "the same hand-over for an outside fact, under its own rate limit",
  "webhook-delivery": "hands every event to the outbound webhooks",
  // Data derived from a row, rebuilt when the row changes.
  "search-index": "the search copy of a row",
  "entity-embedding": "the meaning vector of a thing",
  "document-passages": "the recall passages of a document",
  "document-diagnostics":
    "what a page's content says about itself: its checks, its blocks, its picture",
  "entity-media-copy": "the pod's own copy of the images a thing names",
  "needs-you-projection":
    "the stored copy of the needs-you list, off unless its pod setting is on",
};

/** What is a rule and is not declared yet. Only shrinks. */
const DEBT: Record<string, string> = {
  "decision-ask": "a proposed decision asks its person: converted last",
  "observation-sweep":
    "a merge or a build moves the work it is about: the rules engine does not hear outside facts yet",
  "cross-thread-notify":
    "tells the other rooms that name an edited thing: a rule would queue a job for every edit",
  "hydration-summary": "posts a welcome message after an import",
};

/** `const <name>: Reactor = { id: "<id>"`, over the whole source. */
const REACTOR_CONST =
  /\bconst\s+(\w+)\s*:\s*Reactor\s*=\s*\{\s*id:\s*"([^"]+)"/g;
const REGISTERED = /\bregisterReactor\s*\(\s*([^)]*?)\s*\)/g;

function registeredIds(sources: readonly string[]): {
  ids: string[];
  unread: string[];
} {
  const idOf = new Map<string, string>();
  const args: string[] = [];
  for (const raw of sources) {
    if (!raw.includes("Reactor")) continue;
    const code = stripComments(raw, "ts");
    for (const m of code.matchAll(REACTOR_CONST)) idOf.set(m[1]!, m[2]!);
    for (const m of code.matchAll(REGISTERED)) {
      const before = code.slice(Math.max(0, m.index! - 40), m.index!);
      if (!/\bfunction\s*$/.test(before)) args.push(m[1]!);
    }
  }
  return {
    ids: args.flatMap((a) => idOf.get(a) ?? []).sort(),
    unread: args.filter((a) => !idOf.has(a)),
  };
}

describe("every hand-wired reactor is named, with its reason", () => {
  it("reads a registration, and says when it cannot", () => {
    expect(
      registeredIds([
        "export function registerReactor(reactor: Reactor): void {}",
        'export const a: Reactor = {\n  id: "a-id",\n};',
        "registerReactor(a);\n// registerReactor(b)\nregisterReactor(make());",
      ])
    ).toEqual({ ids: ["a-id"], unread: ["make("] });
  });

  it("the list is exact: nothing unknown, nothing stale", () => {
    const { ids, unread } = registeredIds(
      listSourceFiles().map((f) => readFileSync(join(REPO, f), "utf8"))
    );
    expect(
      unread,
      "register a `const <name>: Reactor` with a literal id, so this list can name it"
    ).toEqual([]);
    expect(
      ids,
      "a new product reaction is a row of BUILT_IN_REACTIONS, never a reactor; a converted one leaves this list"
    ).toEqual([...Object.keys(PLUMBING), ...Object.keys(DEBT)].sort());
  });
});
