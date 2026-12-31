/**
 * TRIPWIRE — the `session.needs_you` producer is reached through the fact.
 *
 * A door that calls `notifySessionNeedsYou` itself pushes outside its write:
 * a crash or a failure loses the person's card with no retry. A door owes
 * `focus_session.needs_you_raised` (`needs-you-raised.ts`), whose reactor is
 * the caller. Every other use of the name outside its own file is counted
 * here; the list only shrinks.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const API_SRC = join(__dirname, "..");
const PRODUCER = "services/focus-sessions/notify-needs-you.ts";

/** `file: calls or references`, imports aside. */
const ALLOWED: Record<string, number> = {
  // THE door: the fact's reactor.
  "services/focus-sessions/needs-you-raised.ts": 1,
  // Ask back from Later: already a retried pg-boss job of its own, and it
  // reports whether the person was told (`runAskLaterReturn`). Not yet a
  // fact: two type references and the call.
  "services/focus-sessions/ask-later.ts": 2,
};

/** Uses of the producer's name, imports and type positions of the input aside. */
function uses(code: string): number {
  const body = code
    .replace(/^import[\s\S]*?from\s+"[^"]+";/gm, "")
    .replace(/Parameters<\s*typeof notifySessionNeedsYou\s*>/g, "");
  return body.match(/\bnotifySessionNeedsYou\b/g)?.length ?? 0;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (["node_modules", "dist", "__tests__", "__tripwires__"].includes(name))
        continue;
      walk(p, out);
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
      out.push(p);
    }
  }
  return out;
}

describe("needs-you — one door to the push producer", () => {
  it("can see a call and a passed reference", () => {
    expect(uses("await notifySessionNeedsYou({")).toBe(1);
    expect(uses("(deps.notify ?? notifySessionNeedsYou)({")).toBe(1);
    expect(uses('import { notifySessionNeedsYou } from "./x.js";')).toBe(0);
  });

  it("nothing outside the reactor uses it beyond the shrinking list", () => {
    const found: Record<string, number> = {};
    for (const abs of walk(API_SRC)) {
      const rel = relative(API_SRC, abs);
      if (rel === PRODUCER) continue;
      const n = uses(stripComments(readFileSync(abs, "utf8"), "ts"));
      if (n > 0) found[rel] = n;
    }
    expect(found).toEqual(ALLOWED);
  });
});
