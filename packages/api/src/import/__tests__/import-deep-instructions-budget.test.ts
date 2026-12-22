/**
 * The IS refuses `instructions` over 2000 chars, which fails the call (and
 * its retry) and lands every note as a plain note. The import must send the
 * assembled instructions as they are, never append to them.
 */
import { describe, it, expect } from "vitest";
import { STRUCTURE_INSTRUCTIONS_BUDGET } from "@synap/database";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const note: ImportItem = {
  title: "Plan",
  path: [],
  metadata: {},
  body: "Ship on Monday.",
  links: [],
  labels: [],
};

describe("deepStructureImportItems: instructions budget", () => {
  it("never sends instructions longer than the budget", async () => {
    const received: Array<string | undefined> = [];
    const client: StructureCapableClient = {
      async structure(input) {
        received.push(input.instructions);
        return { entities: [], relations: [] };
      },
    };
    const instructions = "x".repeat(STRUCTURE_INSTRUCTIONS_BUDGET);
    await deepStructureImportItems(
      [note],
      client,
      { validSlugs: new Set(["note"]), instructions },
      { logger: { warn: () => {} } }
    );
    expect(received.length).toBeGreaterThan(0);
    for (const sent of received) {
      expect((sent ?? "").length).toBeLessThanOrEqual(
        STRUCTURE_INSTRUCTIONS_BUDGET
      );
      expect(sent).toBe(instructions);
    }
  });
});
