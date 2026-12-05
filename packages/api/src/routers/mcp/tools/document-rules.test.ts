/**
 * The document rules reach an agent before its first write (investigation
 * b7d64b7e, fix 1): both document tools carry the whole block on the wire (read
 * from the committed manifest, the form every client is sent), the block stays
 * within its character budget, and each rule is still in it.
 *
 * Negative controls: drop `DOCUMENT_RULES` from either description (the
 * manifest regenerated) and its case goes red; lengthen the block past 600
 * characters and the budget case goes red; delete one rule and its case goes red.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCUMENT_RULES, DOCUMENT_RULES_MAX_CHARS } from "./document-rules.js";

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
