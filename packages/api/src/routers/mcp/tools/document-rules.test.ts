/**
 * The document rules reach an agent before its first write (investigation
 * b7d64b7e, fix 1): both document tools carry the whole block on the wire (read
 * from the committed manifest, the form every client is sent), the block stays
 * within its character budget, and each rule is still in it.
 *
 * Negative controls: drop `DOCUMENT_RULES` from either description (the
 * manifest regenerated) and its case goes red; lengthen the block past its
 * budget and the budget case goes red; delete one rule and its case goes red;
 * take the skill out of the teaching map, or put the plain decision bullet back
 * in the skill's meeting-notes example, and its case goes red.
 *
 * Not in the entry instructions' Depth list on purpose: the entry text must
 * stay within the full reflexes' bytes (`instructions-entry.test.ts`, worst-case
 * grounding), and 19 more bytes dropped the pod grounding.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCUMENT_RULES, DOCUMENT_RULES_MAX_CHARS } from "./document-rules.js";
import {
  findRawIds,
  findUnlinkedDecisions,
} from "../../../services/document-patch/__evals__/document-richness/check.js";

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(resolve(here, "mcp-tools.manifest.json"), "utf8")
) as { tools: Array<{ name: string; description: string }> };

describe("document rules in the document tool descriptions", () => {
  for (const name of ["synap_create_document", "synap_update_document"]) {
    it(`${name} carries the whole rule block`, () => {
      const tool = manifest.tools.find((t) => t.name === name);
      expect(tool, `${name} is not in the manifest`).toBeTruthy();
      expect(tool!.description).toContain(DOCUMENT_RULES);
    });
  }

  it(`the block is at most ${DOCUMENT_RULES_MAX_CHARS} characters`, () => {
    expect(DOCUMENT_RULES.length).toBeGreaterThan(0);
    expect(DOCUMENT_RULES.length).toBeLessThanOrEqual(DOCUMENT_RULES_MAX_CHARS);
  });

  it.each([
    ["one document per subject", "One document per subject"],
    [
      "a new version is an edit, never a new document",
      "A new version of a document is an EDIT (synap_update_document = a draft revision",
    ],
    ["a person's validation makes the release", "makes release N"],
    ["where the versions are read", "synap_list_document_versions lists them"],
    ["a record is named by a marker, never a raw id", "never a raw id"],
    [
      "a record the reader must see is an entity card",
      "`:::synap-entity` card",
    ],
    ["a measured number is a snapshot cell", "snapshot `:::synap-cell`"],
    ["an open choice is an ask block", "`:::synap-ask` block"],
    ["a decision taken is a decision entity", "a `decision` entity"],
    [
      "the skill to load before a report",
      'synap_load_skill("system/synap/document-embeds")',
    ],
  ])("states the rule: %s", (_rule, words) => {
    expect(DOCUMENT_RULES).toContain(words);
  });
});

describe("the skill the rules point to is seeded, taught and follows them", () => {
  const SKILLS = resolve(here, "../../../../../../skills");
  const pointer = /synap_load_skill\("system\/([a-z-]+)\/([a-z-]+)"\)/.exec(
    DOCUMENT_RULES
  );
  const [, pkg, stem] = pointer ?? [];
  const skillFile = resolve(SKILLS, `${pkg}/${stem}.md`);

  it("names a seeded skill file, in its package order", () => {
    expect(pointer, "the rules name no system skill").toBeTruthy();
    const order = readFileSync(resolve(SKILLS, `${pkg}/_order.txt`), "utf8")
      .split("\n")
      .map((l) => l.trim());
    expect(order).toContain(`${stem}.md`);
    expect(readFileSync(skillFile, "utf8")).toMatch(
      /^### Before you write: connected, not only structured$/m
    );
  });

  it("the teaching map teaches it for both document tools", () => {
    const teaching = JSON.parse(
      readFileSync(resolve(SKILLS, "_teaching.json"), "utf8")
    ) as Record<string, { teachesTools?: string[] }>;
    expect(teaching[`${pkg}/${stem}`]?.teachesTools).toEqual(
      expect.arrayContaining(["create_document", "update_document"])
    );
  });

  it("its meeting-notes example links its decision instead of writing it as prose", () => {
    const skill = readFileSync(skillFile, "utf8");
    const example = skill
      .split("### Worked example 1")[1]!
      .split("### Worked example 2")[0]!;
    const body = /^```json\nPOST [^\n]*\n([\s\S]*?)\n```$/m.exec(example)![1]!;
    const content = (JSON.parse(body) as { content: string }).content;
    expect(content).toMatch(/^## Decisions$/m);
    expect(findUnlinkedDecisions(content)).toEqual([]);
    expect(findRawIds(content)).toEqual([]);
  });
});
