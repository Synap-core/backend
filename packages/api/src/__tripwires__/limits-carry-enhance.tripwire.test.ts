/**
 * Every LIMIT answer carries the marketplace offer (founder, 17 Dec 2026,
 * phase session 59201ff4: "when using the pod, ANY AI gets that logic").
 *
 * A limit is a missing capability (no verb by that name here) or a missing
 * kind of space (no profile by that slug). Its answer must carry ONE typed
 * block, `enhance` (`services/access-requests/limit-enhance.ts`), on every
 * door, so Claude Code, ChatGPT or a script grows the pod instead of
 * stopping at "tell the user exactly what's missing".
 *
 * Derived, never hand-listed:
 *  1. NO DEAD END: no string literal in a non-test source file under
 *     `packages/*\/src` (TypeScript parser, comments not read), and no skill
 *     topic, still words the old stop ("if nothing matches, tell the user
 *     exactly what's missing").
 *  2. CAPABILITY: every object literal answering `kind: "not_found"` for a
 *     "Capability …" carries `enhance` (a property or a spread), and the one
 *     producer (`capabilityNotFound`) returns the block for a named verb.
 *  3. DOMAIN: every `@synap/database` error class that says "no such
 *     profile" (derived from the package's exports by name), once the api maps
 *     it, carries the block; so does the api's own `UnknownProfileSlugError`.
 *  4. The Hub's canonical error body declares `enhance`.
 *
 * NOT covered, measured: the doors' wiring (Hub 404 body, the Hub middleware,
 * MCP's outcome and error text) is pinned by behaviour tests
 * (`capabilities-execute.enhance.test.ts`, `_middleware/limit-enhance.test.ts`,
 * `handlers/capability.enhance.test.ts`). An MCP call to a tool name that does
 * not exist is answered by the SDK itself, outside this door.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as database from "@synap/database";
import { capabilityNotFound } from "../services/capabilities/execute-capability.js";
import {
  enhanceFor,
  limitEnhanceOfError,
} from "../services/access-requests/limit-enhance.js";
import { UnknownProfileSlugError } from "../utils/assert-known-profile-slug.js";
import { mapDbErrorToTRPC } from "../utils/error-mappers.js";
import { ErrorSchema } from "../routers/hub-protocol/rest/_codecs/_openapi.js";

vi.setConfig({ testTimeout: 120_000 });

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(HERE, "../../../..");

/** The stop this wave retires (each pattern pinned by a sample below). */
const DEAD_ENDS: readonly RegExp[] = [
  /tell the user exactly what's missing/i,
  /if nothing, tell the user what's missing/i,
];
const SAMPLES = [
  `Search what's available with list_capabilities({query: "…"}); if nothing matches, tell the user exactly what's missing — never fabricate a result.`,
  "`list_capabilities({query})`; if nothing, tell the user what's missing",
];
const deadEnd = (t: string) => DEAD_ENDS.some((re) => re.test(t));

function walk(dir: string, keep: (p: string) => boolean, out: string[]) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith("."))
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, keep, out);
    else if (keep(p)) out.push(p);
  }
  return out;
}

const isSource = (p: string) =>
  /\.tsx?$/.test(p) &&
  !/\.d\.ts$/.test(p) &&
  !/\.(test|spec)\.tsx?$/.test(p) &&
  !/\/(__tests__|__tripwires__|__fixtures__)\//.test(p) &&
  /\/packages\/[^/]+\/src\//.test(p);

const parse = (path: string, text: string) =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

function literalsOf(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
      out.push(n.text);
    else if (ts.isTemplateExpression(n))
      out.push(
        n.head.text +
          n.templateSpans.map((s) => `\${…}${s.literal.text}`).join("")
      );
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Object literals with `kind: "not_found"` whose message names a Capability. */
function capabilityNotFoundLiterals(
  sf: ts.SourceFile
): Array<{ hasEnhance: boolean; line: number }> {
  const out: Array<{ hasEnhance: boolean; line: number }> = [];
  const visit = (n: ts.Node) => {
    if (ts.isObjectLiteralExpression(n)) {
      let notFound = false;
      let capability = false;
      let hasEnhance = false;
      for (const p of n.properties) {
        if (ts.isPropertyAssignment(p) && p.name.getText(sf) === "kind")
          notFound = /^["'`]not_found["'`]$/.test(p.initializer.getText(sf));
        if (ts.isPropertyAssignment(p) && p.name.getText(sf) === "message")
          capability =
            /`Capability \$\{/.test(p.initializer.getText(sf)) ||
            /["'`]Capability /.test(p.initializer.getText(sf));
        if (
          (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
          p.name.getText(sf) === "enhance"
        )
          hasEnhance = true;
        if (ts.isSpreadAssignment(p) && /\benhance\b/.test(p.getText(sf)))
          hasEnhance = true;
      }
      if (notFound && capability)
        out.push({
          hasEnhance,
          line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
        });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("limits carry the marketplace offer", () => {
  it("SELF-CHECK: the dead-end patterns catch the sentences that shipped", () => {
    for (const s of SAMPLES) expect(deadEnd(s), s).toBe(true);
    for (const re of DEAD_ENDS)
      expect(
        SAMPLES.some((s) => re.test(s)),
        String(re)
      ).toBe(true);
    // The new words are not a dead end (the fallback names the search first).
    expect(
      deadEnd(enhanceFor("capability", "media.transcribe")!.suggestion)
    ).toBe(false);
  });

  it("1: no source literal and no skill topic words the old stop", () => {
    const files = walk(join(BACKEND, "packages"), isSource, []);
    expect(files.length).toBeGreaterThan(1500);
    const hits: string[] = [];
    let scanned = 0;
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      if (!/what's missing/.test(text)) continue;
      scanned++;
      for (const lit of literalsOf(parse(f, text)))
        if (deadEnd(lit))
          hits.push(`${relative(BACKEND, f)}: ${lit.slice(0, 140)}`);
    }
    expect(hits).toEqual([]);
    const topics = walk(join(BACKEND, "skills"), (p) => p.endsWith(".md"), []);
    expect(topics.length).toBeGreaterThan(50);
    for (const t of topics)
      if (deadEnd(readFileSync(t, "utf8"))) hits.push(relative(BACKEND, t));
    expect(hits).toEqual([]);
    // The pre-filter only skips files with no "what's missing" at all; the
    // parse path itself is proven by test 2, which reads the producer.
    void scanned;
  });

  it("2: every capability not_found literal carries enhance, and the producer returns the block", () => {
    const files = walk(join(BACKEND, "packages/api/src"), isSource, []);
    const found: Array<{ file: string; hasEnhance: boolean; line: number }> =
      [];
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      if (!/not_found/.test(text) || !/Capability /.test(text)) continue;
      for (const l of capabilityNotFoundLiterals(parse(f, text)))
        found.push({ file: relative(BACKEND, f), ...l });
    }
    // Non-vacuity: the producer itself is found.
    expect(found.length).toBeGreaterThanOrEqual(1);
    expect(found.filter((f) => !f.hasEnhance)).toEqual([]);

    const out = capabilityNotFound({ verbId: "media.transcribe" });
    expect(out).toMatchObject({
      kind: "not_found",
      enhance: {
        limit: "capability",
        search: {
          verbId: "market.search",
          query: "media transcribe",
          kind: "capability",
        },
        install: { verbId: "market.install", proposes: true },
      },
    });
    expect(out.message).toContain('"market.search"');
    expect(deadEnd(out.message)).toBe(false);
    // A skill named by its id gives no query: no block, still no dead end.
    const byId = capabilityNotFound({
      skillId: "00000000-0000-4000-8000-000000000001",
    });
    expect(byId.enhance).toBeUndefined();
    expect(byId.message).toContain("market.search");
  });

  it("3: every 'no such profile' error carries the block once mapped (derived from the database exports)", () => {
    const classes = Object.entries(database).filter(
      ([name, v]) =>
        typeof v === "function" && /^Profile\w*NotFound\w*Error$/.test(name)
    );
    expect(classes.map(([n]) => n)).toContain("ProfileNotFoundError");
    for (const [name, Cls] of classes) {
      const err = new (Cls as new (...a: string[]) => Error)(
        "podcast",
        "user-1",
        "ws-1"
      );
      const mapped = mapDbErrorToTRPC(err);
      const enhance = limitEnhanceOfError(mapped);
      expect(enhance, name).toMatchObject({
        limit: "domain",
        search: { query: "podcast", kind: "template" },
      });
      expect(mapped.message, name).toContain(enhance!.suggestion);
    }
    const own = new UnknownProfileSlugError("podcast");
    expect(own.enhance).toMatchObject({
      limit: "domain",
      search: { query: "podcast", kind: "template" },
    });
    expect(own.message).toContain(own.enhance!.suggestion);
    // An id is not a kind's name: no block.
    expect(
      limitEnhanceOfError(
        mapDbErrorToTRPC(
          new database.ProfileNotFoundError(
            "00000000-0000-4000-8000-000000000002",
            "u",
            "w"
          )
        )
      )
    ).toBeNull();
  });

  it("4: the Hub's canonical error body declares enhance", () => {
    const block = enhanceFor("domain", "podcast")!;
    const parsed = ErrorSchema.parse({ error: "x", enhance: block });
    expect(parsed.enhance).toEqual(block);
  });
});
