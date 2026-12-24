/**
 * The document-richness checker scores each rule on its own. Every rule has a
 * case where the GOOD fixture with exactly one defect added fails THAT rule
 * and no other: deleting a rule's check (making it always pass) turns its case
 * red, which is the negative control for each rule.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkAll,
  checkDocument,
  findRawIds,
  RICHNESS_RULES,
  type RichnessPrompt,
  type RichnessRule,
} from "./check.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(resolve(here, p), "utf8");
const prompts = JSON.parse(read("prompts.json")) as RichnessPrompt[];
const GOOD = read("__fixtures__/good.md");
const BAD = read("__fixtures__/bad.md");
const EMBED = { expectEmbed: true };

const failed = (content: string, diagnostics: unknown[] | null = []) => {
  const v = checkDocument({ content, diagnostics }, EMBED);
  return RICHNESS_RULES.filter((r) => !v.rules[r].pass);
};

describe("document-richness checker: the fixtures", () => {
  it("the good document passes every rule", () => {
    expect(failed(GOOD)).toEqual([]);
  });

  it("the bad document (the shape of the 15 sampled) fails every content rule", () => {
    expect(failed(BAD)).toEqual(["markers", "asks", "decisions", "embed"]);
  });

  it("the five fixed prompts are a status report, a decision brief, a research summary, meeting notes and a plan", () => {
    expect(prompts.map((p) => p.kind)).toEqual([
      "status report",
      "decision brief",
      "research summary",
      "meeting notes",
      "plan",
    ]);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(prompts.length);
  });

  it("an agent that writes like the good fixture passes every prompt; a missing output fails", () => {
    const outputs = Object.fromEntries(
      prompts.map((p) => [p.id, { content: GOOD, diagnostics: [] }])
    );
    const all = checkAll(prompts, outputs);
    expect(all.passed).toBe(all.total);
    expect(checkAll(prompts, {}).passed).toBe(0);
  });
});

describe("document-richness checker: one defect fails exactly its rule", () => {
  const only = (rule: RichnessRule) => [rule];

  it("markers: a raw uuid in the text", () => {
    expect(
      failed(`${GOOD}\nSee 4f1c2a9e-7b3d-4e8a-9c21-5d6e7f8a9b0c.\n`)
    ).toEqual(only("markers"));
  });

  it("markers: an 8-character short id, even in inline code", () => {
    expect(failed(`${GOOD}\nMerged at \`3b656ae7\`.\n`)).toEqual(
      only("markers")
    );
  });

  it("markers: an id inside a marker, a directive or a fenced block is not raw", () => {
    expect(findRawIds(GOOD)).toEqual([]);
    expect(findRawIds("Word deadbeef, date 20261205.\n")).toEqual([]);
    expect(findRawIds("```\n3b656ae7\n```\n")).toEqual([]);
  });

  it("asks: a question left in prose", () => {
    expect(
      failed(
        `${GOOD}\n## Open questions\n\n- Should the retry wait double each time?\n`
      )
    ).toEqual(only("asks"));
  });

  it("asks: choices for the person as a table, with no ask block", () => {
    const table = GOOD.replace(
      /:::synap-ask[\s\S]*?\n:::\n/,
      "| Question | Default |\n|---|---|\n| Ship on Friday | Yes |\n"
    );
    expect(table).not.toContain(":::synap-ask");
    expect(failed(table)).toEqual(only("asks"));
  });

  it("asks: an ask block that does not validate", () => {
    const broken = GOOD.replace('"mode":"confirm"', '"mode":"guess"');
    expect(broken).not.toBe(GOOD);
    expect(failed(broken)).toEqual(only("asks"));
  });

  it("decisions: a decision taken written as prose", () => {
    expect(
      failed(
        GOOD.replace(
          "- [[entity:0b1c2d3e-3333-4f44-9a55-666677778888|Retries stop after three attempts]]",
          "- Retries stop after three attempts"
        )
      )
    ).toEqual(only("decisions"));
  });

  it("decisions: with the fixture pod's ids, a marker that names no decision fails", () => {
    const content = GOOD;
    const known = new Set([
      "9a7b6c5d-2222-4e33-8f44-555566667777",
      "0b1c2d3e-3333-4f44-9a55-666677778888",
    ]);
    const pass = checkDocument(
      { content, diagnostics: [] },
      { ...EMBED, decisionIds: known }
    );
    expect(pass.rules.decisions.pass).toBe(true);
    const fail = checkDocument(
      { content, diagnostics: [] },
      {
        ...EMBED,
        decisionIds: new Set(["9a7b6c5d-2222-4e33-8f44-555566667777"]),
      }
    );
    expect(fail.rules.decisions.pass).toBe(false);
  });

  it("embed: a central record or count with no block embed", () => {
    const flat = GOOD.replace(
      /:::synap-entity[\s\S]*?\n:::\n/,
      "[[entity:21c87ef5-9127-4fbf-968f-867ca0fea627|Invoice export]] merged.\n"
    ).replace(/:::synap-cell[\s\S]*?\n:::\n/, "Open tasks fell this week.\n");
    expect(flat).not.toMatch(/synap-(entity|cell)\{/);
    expect(failed(flat)).toEqual(only("embed"));
    expect(
      checkDocument({ content: flat, diagnostics: [] }, { expectEmbed: false })
        .pass
    ).toBe(true);
  });

  it("diagnostics: one diagnostic fails, and not reading them fails too", () => {
    expect(failed(GOOD, [{ fix: "synap_list_cells" }])).toEqual(
      only("diagnostics")
    );
    expect(failed(GOOD, null)).toEqual(only("diagnostics"));
  });
});
