/**
 * The agent's Knows tab has no rule or skill row, chip or know-how word of its
 * own (review fix 11: one object, one look). Its rows and words are
 * `app/_lib/knowhow`'s; its own words say only how this agent is reached.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { en as knowhowEn, fr as knowhowFr } from "../app/_lib/knowhow/copy";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const read = (file: string) => readFileSync(join(APP_ROOT, file), "utf8");

/** `"agent.knows.x": "words"` of the object views' catalogs, both locales. */
function knowsWords(source: string): Array<[string, string]> {
  return [
    ...source.matchAll(/"(agent\.knows\.[\w.]+)":\s*"((?:[^"\\]|\\.)*)"/g),
  ].map((m) => [m[1]!, m[2]!]);
}

/** A sentence's period does not make it another word. */
const bare = (s: string) => s.replace(/\.$/, "");

const KNOWHOW_WORDS = new Set(
  [...Object.values(knowhowEn), ...Object.values(knowhowFr)].map(bare)
);
const copies = (words: Array<[string, string]>) =>
  words.filter(([, v]) => KNOWHOW_WORDS.has(bare(v)));

describe("the Knows tab is Know-how, seen from one agent", () => {
  it("repeats no Know-how word, in either locale", () => {
    const words = knowsWords(read("app/_lib/object/views/copy.ts"));
    expect(words.length).toBeGreaterThan(0);
    expect(copies(words)).toEqual([]);
  });

  it("draws no row or chip of its own", () => {
    const source = read("app/_lib/object/views/agent-tabs.tsx");
    const list = source.slice(
      source.indexOf("function ReachList("),
      source.indexOf("export function personalityHref(")
    );
    expect(list).toContain("<SkillLine");
    expect(list).toContain("<RuleLine");
    expect(list).not.toMatch(/<li\b|<Link\b|<span\b|<ResourceRow\b/);
  });

  it("would catch the copies it replaced", () => {
    expect(
      copies(
        knowsWords(
          '"agent.knows.must": "Must",\n"agent.knows.skillOff": "Sa compétence est désactivée",'
        )
      )
    ).toHaveLength(2);
  });
});
