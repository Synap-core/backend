/**
 * The skipped items a sync keeps per rule (Sources design be766def §3, S4;
 * founder: counts per rule + the newest 20 per rule): the mapping reader names
 * each whole item it skips, the run keeps the newest per reason.
 *
 * SEAM: the REAL mapping reader (`mapDeclaredItems`) over a declared contact
 * mapping, and the pure merge.
 */
import { describe, it, expect } from "vitest";
import { mapDeclaredItems } from "./declared-sync-kind.js";
import { syncKindMappingSchema, type IntakeRule } from "./sync-mapping.js";
import {
  SKIP_SAMPLES_PER_REASON,
  SKIP_SAMPLE_REASONS_MAX,
  mergeSkipSamples,
  type SkipSamples,
} from "./skip-samples.js";

const CONTACTS = syncKindMappingSchema.parse({
  version: 1,
  read: { verb: "list_contacts", collection: "items", pageMax: 50 },
  shape: "person",
  form: "contact",
  record: { id: "id", name: "name", email: "email" },
});

const ACME: IntakeRule = {
  key: "acme",
  label: "Acme",
  when: [{ path: "email", matches: "*@acme.io" }],
};

describe("the mapping reader names each item it skips", () => {
  it("under the reason it counts the skip by: a rule's key, a mapping skip; an item that comes in is not named", () => {
    const mapped = mapDeclaredItems(
      CONTACTS,
      [
        { id: "c-ana", name: "Ana", email: "ana@acme.io" },
        { id: "c-bo", name: "Bo" },
        { id: "c-cy", name: "Cy", email: "cy@cy.example" },
        { name: "No id", email: "x@acme.io" },
      ],
      "google",
      [ACME]
    );
    expect(mapped.skippedBy).toMatchObject({
      "intake_rule:acme": 2,
      no_identity: 1,
    });
    // Identity and why only: no name, no address.
    expect(mapped.skippedItems).toEqual([
      { reason: "intake_rule:acme", externalId: "c-ana" },
      { reason: "no_identity", externalId: "c-bo" },
    ]);
    expect(JSON.stringify(mapped.skippedItems)).not.toContain("acme.io");
  });

  it("a page that skips nothing names nothing", () => {
    const mapped = mapDeclaredItems(
      CONTACTS,
      [{ id: "c-cy", name: "Cy", email: "cy@cy.example" }],
      "google",
      [ACME]
    );
    expect(mapped.skippedItems).toBeUndefined();
  });
});

describe("mergeSkipSamples: the newest per reason, bounded", () => {
  it("keeps the newest 20 per reason, newest first", () => {
    let stored: SkipSamples = {};
    for (let i = 0; i < 25; i += 1) {
      stored = mergeSkipSamples(
        stored,
        [{ reason: "intake_rule:acme", externalId: `c-${i}` }],
        new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString()
      );
    }
    const kept = stored["intake_rule:acme"]!;
    expect(kept).toHaveLength(SKIP_SAMPLES_PER_REASON);
    expect(kept[0]!.externalId).toBe("c-24");
    expect(kept[kept.length - 1]!.externalId).toBe("c-5");
  });

  it("an item skipped again moves to the front instead of being kept twice", () => {
    const first = mergeSkipSamples(
      undefined,
      [
        { reason: "r", externalId: "a" },
        { reason: "r", externalId: "b" },
      ],
      "2026-12-01T00:00:00.000Z"
    );
    const again = mergeSkipSamples(
      first,
      [{ reason: "r", externalId: "a" }],
      "2026-12-02T00:00:00.000Z"
    );
    expect(again.r).toEqual([
      { externalId: "a", at: "2026-12-02T00:00:00.000Z" },
      { externalId: "b", at: "2026-12-01T00:00:00.000Z" },
    ]);
  });

  it("keeps at most 60 reasons, dropping the one whose newest sample is oldest; malformed entries are dropped", () => {
    const stored: SkipSamples = {};
    for (let i = 0; i < SKIP_SAMPLE_REASONS_MAX; i += 1) {
      stored[`r-${i}`] = [
        {
          externalId: "x",
          at: new Date(Date.UTC(2026, 10, 1, 0, i + 1)).toISOString(),
        },
      ];
    }
    stored["r-bad"] = [{ nope: true } as never];
    const out = mergeSkipSamples(
      stored,
      [{ reason: "r-new", externalId: "y" }],
      "2026-12-01T00:00:00.000Z"
    );
    expect(Object.keys(out)).toHaveLength(SKIP_SAMPLE_REASONS_MAX);
    expect(out["r-new"]).toBeDefined();
    expect(out["r-0"]).toBeUndefined();
    expect(out["r-bad"]).toBeUndefined();
  });
});
