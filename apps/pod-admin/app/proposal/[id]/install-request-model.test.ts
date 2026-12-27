/**
 * A template install request that brings personalities shows each one with
 * its FULL words (founder, 26 Dec 2026, option A: "One card showing each
 * personality's full words"): an approval writes only what the card showed,
 * so a count or a summary would have it approve words nobody read.
 */
import { afterEach, describe, expect, it } from "vitest";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { installRequestRecord } from "./install-request-model";
import type { ProposedRecord } from "./proposal-record-model";

const WORDS = "Read every change twice.\nSay what breaks, then why.";

const data = {
  slug: "dev",
  kind: "template",
  name: "Dev",
  installReach: "pod",
  personalities: [
    {
      slug: "pack-reviewer",
      name: "Reviewer",
      instructions: WORDS,
      skills: ["review-checklist"],
    },
    { slug: "pack-planner", name: "Planner", instructions: "", skills: [] },
  ],
};

/** The record as the generic reading drafts it: one raw row per key. */
const drafted: ProposedRecord = {
  ref: "single",
  title: null,
  kind: "capability",
  op: "update",
  fields: ["slug", "kind", "name", "installReach", "personalities"].map(
    (key) => ({
      key,
      label: key,
      op: "add" as const,
      before: undefined,
      after: { kind: "text" as const, text: "2 items", long: false },
      stale: false,
      wide: false,
    })
  ),
};

const read = () =>
  installRequestRecord(drafted, { data, workspaceId: null, spaceName: null });

afterEach(() => setAmbientCatalogLocale("en"));

describe("a template install that brings personalities", () => {
  it("says each personality with its full words, never the raw list", () => {
    const fields = read().fields;
    expect(fields.map((f) => f.key)).toEqual([
      "install.what",
      "install.where",
      "install.personality.pack-reviewer",
      "install.personality.pack-planner",
    ]);
    const reviewer = fields[2]!;
    expect(reviewer.label).toBe("Adds the personality Reviewer");
    expect(reviewer.after).toEqual({ kind: "text", text: WORDS, long: true });
    expect(reviewer.wide).toBe(true);
    expect(fields.some((f) => f.key === "personalities")).toBe(false);
  });

  it("speaks French", () => {
    setAmbientCatalogLocale("fr");
    expect(read().fields[2]!.label).toBe("Ajoute la personnalité Reviewer");
  });

  it("a request that brings none has no personality row", () => {
    const { personalities: _none, ...rest } = data;
    const r = installRequestRecord(drafted, {
      data: rest,
      workspaceId: null,
      spaceName: null,
    });
    expect(r.fields.some((f) => f.key.startsWith("install.personality"))).toBe(
      false
    );
  });
});
