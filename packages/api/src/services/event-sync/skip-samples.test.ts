/**
 * The skipped items a sync keeps per rule (Sources design be766def §3, S4;
 * founder: counts per rule + the newest 20 per rule): the mapping reader names
 * each whole item it skips, the run keeps the newest per reason.
 *
 * Since the run state is the connection's own record (0547), a sample also
 * keeps what lets its owner recognise the item (task 20dfc718): its subject,
 * title or name and who it is from, read through the mapping's record paths
 * from the item the run holds, bounded.
 *
 * SEAM: the REAL mapping reader (`mapDeclaredItems`) over a declared contact
 * mapping and the REAL Google mappings, and the pure merge.
 */
import { describe, it, expect } from "vitest";
import { mapDeclaredItems } from "./declared-sync-kind.js";
import { syncKindMappingSchema, type IntakeRule } from "./sync-mapping.js";
import {
  SKIP_SAMPLES_PER_REASON,
  SKIP_SAMPLE_REASONS_MAX,
  SKIP_SAMPLE_TITLE_MAX,
  mergeSkipSamples,
  type SkipSamples,
} from "./skip-samples.js";
import {
  GOOGLE_EVENT_MAPPING,
  GOOGLE_THREAD_MAPPING,
} from "./google-sync-mappings.js";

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
    // Identity, why, and the contact's name for its owner.
    expect(mapped.skippedItems).toEqual([
      { reason: "intake_rule:acme", externalId: "c-ana", title: "Ana" },
      { reason: "no_identity", externalId: "c-bo", title: "Bo" },
    ]);
  });

  it("a Gmail thread keeps its subject and first sender, read from the thread the run holds", () => {
    const thread = syncKindMappingSchema.parse(GOOGLE_THREAD_MAPPING);
    const promo = {
      id: "t-promo",
      messages: [
        {
          id: "m-1",
          labelIds: ["CATEGORY_PROMOTIONS"],
          headers: [
            { name: "From", value: '"Shop Deals" <deals@shop.example>' },
            { name: "Subject", value: "  50% off\n  everything  " },
          ],
        },
        {
          id: "m-2",
          labelIds: ["SENT"],
          headers: [
            { name: "From", value: "me@perso.me" },
            { name: "Subject", value: "Re: 50% off everything" },
          ],
        },
      ],
    };
    const mapped = mapDeclaredItems(thread, [promo], "google", [
      {
        key: "promotions",
        label: "Promotions",
        when: [
          {
            any: "messages",
            path: "labelIds",
            contains: "CATEGORY_PROMOTIONS",
          },
        ],
      },
    ]);
    expect(mapped.skippedItems).toEqual([
      {
        reason: "intake_rule:promotions",
        externalId: "t-promo",
        title: "50% off everything",
        from: "Shop Deals",
      },
    ]);
  });

  it("a calendar event keeps its title and organiser; a bare sender keeps its address", () => {
    const events = syncKindMappingSchema.parse(GOOGLE_EVENT_MAPPING);
    const mapped = mapDeclaredItems(
      events,
      [
        {
          id: "e-1",
          status: "cancelled",
          summary: "Board review",
          organizer: { email: "ceo@acme.io", displayName: "Dana CEO" },
          start: { dateTime: "2026-12-01T10:00:00Z" },
        },
        {
          id: "e-2",
          status: "cancelled",
          summary: "Standup",
          organizer: { email: "lead@acme.io" },
          start: { dateTime: "2026-12-01T10:00:00Z" },
        },
      ],
      "google"
    );
    expect(mapped.skippedItems).toEqual([
      {
        reason: "skip_when:status=cancelled",
        externalId: "e-1",
        title: "Board review",
        from: "Dana CEO",
      },
      {
        reason: "skip_when:status=cancelled",
        externalId: "e-2",
        title: "Standup",
        from: "lead@acme.io",
      },
    ]);
  });

  it("a long subject is cut to one bounded line; an item with no name keeps only its id", () => {
    const mapped = mapDeclaredItems(
      CONTACTS,
      [
        { id: "c-long", name: "x".repeat(500), email: "l@acme.io" },
        { id: "c-anon", email: "anon@acme.io" },
      ],
      "google",
      [ACME]
    );
    const [long, anon] = mapped.skippedItems!;
    expect(long!.title).toHaveLength(SKIP_SAMPLE_TITLE_MAX);
    expect(long!.title!.endsWith("…")).toBe(true);
    // No name: the contact is named by its address.
    expect(anon).toEqual({
      reason: "intake_rule:acme",
      externalId: "c-anon",
      title: "anon@acme.io",
    });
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

  it("keeps each sample's subject and sender; a sample stored before them keeps its id alone", () => {
    const stored: SkipSamples = {
      r: [{ externalId: "old", at: "2026-11-30T00:00:00.000Z" }],
    };
    const out = mergeSkipSamples(
      stored,
      [{ reason: "r", externalId: "t-1", title: "Invoice", from: "Ana" }],
      "2026-12-01T00:00:00.000Z"
    );
    expect(out.r).toEqual([
      {
        externalId: "t-1",
        at: "2026-12-01T00:00:00.000Z",
        title: "Invoice",
        from: "Ana",
      },
      { externalId: "old", at: "2026-11-30T00:00:00.000Z" },
    ]);
    // Kept across the next run's merge.
    expect(mergeSkipSamples(out, [], "2026-12-02T00:00:00.000Z")).toEqual(out);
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
