/**
 * TRIPWIRE: every reaction effect has a test that delivers it TWICE.
 *
 * The reactions job is retried (a crash, an expiry, a redelivered fact), so an
 * effect that is not safe on a second delivery pushes twice, grades twice or
 * moves a thing a person has since moved back.
 *
 * DERIVED: the effects are the `ReactionDo` union's `effect` keys, parsed from
 * its source. A new key is unproven until a proof names it.
 *
 * A PROOF is one entry of `reaction-delivered-twice.proofs.json`:
 * effect -> the test file, the title of the `it` / `describe` block that
 * delivers it twice, and the delivery calls in that block. It is checked: the
 * file exists, the title is there exactly once, on a block that is not skipped,
 * and the block makes at least two of those calls (`deliverAndRunTwice` is two
 * by itself).
 *
 * WHY A NAMED PROOF and not a text search: a file that says "twice" somewhere
 * and imports the effect somewhere else would pass a search. Several suites
 * register eight effects and redeliver one. Naming the block is a claim a
 * reviewer can read.
 *
 * THE CEILING IS MAIN, read from git: the effects unproven here must be among
 * those unproven at the merge base (main's union, main's proofs, main's test
 * files). So a new effect needs its proof, and a proof or its test cannot be
 * removed. While main has no proofs file, every effect main already has counts
 * as unproven there.
 *
 * WHAT IT CANNOT SEE:
 *   - that the block's second delivery reaches THIS effect, or that anything
 *     is asserted after it: that is the reviewer's reading of the entry;
 *   - calls inside a helper (only the block's own text is counted);
 *   - a second delivery that is concurrent rather than later, or the reverse;
 *   - effects a rule reaches by something other than the reactions job (a
 *     Wait that names the same effect).
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import {
  gitIn,
  readBase,
  whenBaseUnreadable,
  type Matcher,
} from "./ratchet-base.js";

const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const REGISTRY = "packages/jobs/src/utils/reactions.ts";
const PROOFS =
  "packages/api/src/__tripwires__/reaction-delivered-twice.proofs.json";

/** What delivers a reaction in today's suites. Closed: `expect(` is not one. */
const DELIVERY_CALLS = [
  "handleReactions(",
  "deliverAndRunTwice(",
  "closeAndReact(",
  "react(",
  "deliver(",
  "redeliver(",
  "runSessionRule(",
  "planFact!(",
];

interface Proof {
  file: string;
  title: string;
  delivers: string[];
}
type Proofs = Record<string, Proof>;
type ReadFile = (path: string) => string | null;

/** The `effect` keys of the closed `ReactionDo` union in one stripped source. */
function effectKeys(code: string): string[] {
  const from = code.indexOf("export type ReactionDo =");
  const to = code.indexOf("export type ReactionEffectKey", from);
  if (from < 0 || to < 0) return [];
  return [...code.slice(from, to).matchAll(/effect:\s*"([a-z_]+)"/g)].map(
    (m) => m[1]!
  );
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Why this proof does not hold on `source`, or null. */
function proofProblem(proof: Proof, source: string | null): string | null {
  if (source === null) return `no file ${proof.file}`;
  const code = stripComments(source, "ts");
  const at = code.indexOf(proof.title);
  if (at < 0) return `no block titled "${proof.title}" in ${proof.file}`;
  if (code.indexOf(proof.title, at + 1) >= 0) {
    return `"${proof.title}" is in ${proof.file} more than once`;
  }
  const lines = code.split("\n");
  const titleLine = code.slice(0, at).split("\n").length - 1;
  let start = titleLine;
  while (start >= 0 && !/^\s*(it|test|describe)\b/.test(lines[start]!)) start--;
  if (start < 0) return `"${proof.title}" is not the title of a test block`;
  if (/^\s*(it|test|describe)\.(skip|todo)/.test(lines[start]!)) {
    return `"${proof.title}" is skipped`;
  }
  const indent = /^\s*/.exec(lines[start]!)![0];
  const closes = new RegExp(`^${indent}[}\\])]`);
  let end = titleLine + 1;
  while (end < lines.length && !closes.test(lines[end]!)) end++;
  const body = lines.slice(start, end + 1).join("\n");
  const unknown = proof.delivers.filter((c) => !DELIVERY_CALLS.includes(c));
  if (unknown.length > 0) return `not a delivery call: ${unknown.join(", ")}`;
  let deliveries = 0;
  for (const call of proof.delivers) {
    const n = body.match(new RegExp(`\\b${escape(call)}`, "g"))?.length ?? 0;
    deliveries += call === "deliverAndRunTwice(" ? 2 * n : n;
  }
  return deliveries >= 2
    ? null
    : `"${proof.title}" delivers ${deliveries} time(s), not twice`;
}

const unproven = (keys: string[], proofs: Proofs, read: ReadFile) =>
  keys.filter((k) => {
    const p = proofs[k];
    return !p || proofProblem(p, read(p.file)) !== null;
  });

const readDisk: ReadFile = (path) => {
  const full = join(BACKEND_ROOT, path);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
};

const KEYS = effectKeys(stripComments(readDisk(REGISTRY) ?? "", "ts"));
const PROOF_MAP = JSON.parse(readDisk(PROOFS) ?? "{}") as Proofs;

const matcher: Matcher = {
  scannedPath: (p) => p === REGISTRY,
  countForms: (code) => Object.fromEntries(effectKeys(code).map((k) => [k, 1])),
  prefilter: ["export type ReactionDo"],
};
const git = gitIn(BACKEND_ROOT);
const BASE = readBase(git, matcher);

describe("every reaction effect is delivered twice by a test", () => {
  it("finds the effects and the proofs (an empty scan is a blind guard)", () => {
    expect(KEYS.length).toBeGreaterThanOrEqual(20);
    expect(Object.keys(PROOF_MAP).length).toBeGreaterThanOrEqual(15);
  });

  it("every proof names a real effect and still holds", () => {
    const broken = Object.entries(PROOF_MAP).flatMap(([key, p]) => {
      if (!KEYS.includes(key)) return [`${key}: not a ReactionDo effect`];
      const why = proofProblem(p, readDisk(p.file));
      return why ? [`${key}: ${why}`] : [];
    });
    expect(
      broken,
      "A delivered-twice proof no longer holds. Point reaction-delivered-twice.proofs.json at the block that delivers the effect twice, or write that test."
    ).toEqual([]);
  });

  it.skipIf("error" in BASE && whenBaseUnreadable(process.env) === "skip")(
    "no effect is unproven that main had proven, and no new one",
    () => {
      if ("error" in BASE) {
        throw new Error(
          `main's tree could not be read, and CI must compare with it: ${BASE.error}`
        );
      }
      const baseKeys = Object.keys(BASE.scan.counts.get(REGISTRY) ?? {});
      expect(baseKeys.length, `effects on main at ${BASE.ref}`).toBeGreaterThan(
        20
      );
      const readMain: ReadFile = (path) => {
        const spec = `${BASE.ref}:${path}`;
        try {
          git(["cat-file", "-e", spec]);
        } catch {
          return null;
        }
        return git(["show", spec]).toString("utf8");
      };
      const mainProofs = JSON.parse(readMain(PROOFS) ?? "{}") as Proofs;
      const allowed = new Set(unproven(baseKeys, mainProofs, readMain));
      const now = unproven(KEYS, PROOF_MAP, readDisk);
      console.info(
        `delivered-twice: ${now.length} effect(s) with no proof: ${now.join(", ")}`
      );
      expect(
        now.filter((k) => !allowed.has(k)),
        "A reaction effect has no delivered-twice test. Write one (run its reactions job twice, assert the second changes nothing) and name it in reaction-delivered-twice.proofs.json."
      ).toEqual([]);
    }
  );

  it("refuses a single delivery, a skipped block, a gone title and a fake call", () => {
    const source = [
      'describe("x", () => {',
      '  it("once", async () => {',
      "    await handleReactions(job);",
      "    // await handleReactions(job);",
      "  });",
      '  it("again", async () => {',
      "    await handleReactions(job);",
      "    await handleReactions(job);",
      "  });",
      '  it.skip("parked", async () => {',
      "    await handleReactions(job);",
      "    await handleReactions(job);",
      "  });",
      "});",
    ].join("\n");
    const of = (title: string, delivers = ["handleReactions("]) =>
      proofProblem({ file: "x.test.ts", title, delivers }, source);
    expect(of("again")).toBeNull();
    expect(of("once")).toContain("not twice");
    expect(of("parked")).toContain("skipped");
    expect(of("renamed")).toContain("no block titled");
    expect(of("again", ["expect("])).toContain("not a delivery call");
    expect(
      unproven(["a", "b"], {}, () => source),
      "an effect with no entry is unproven"
    ).toEqual(["a", "b"]);
    expect(
      effectKeys(
        'export type ReactionDo = | { effect: "new_one" };\nexport type ReactionEffectKey = 1;'
      )
    ).toEqual(["new_one"]);
  });
});
