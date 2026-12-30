/**
 * A RECORD is called by its kind's own name, never by the pod object that
 * happens to share its slug: a music space's `track` is a song, while the
 * pod's own `track` is a goal. A removal of 6,379 songs read "Delete 6,379
 * goals", and the person thought their goals were touched.
 */
import { afterEach, describe, expect, it } from "vitest";
import { setAmbientCatalogLocale } from "../i18n/index.js";
import { DELETE_PACK_SCHEMA } from "../proposals/item-pack.js";
import { proposalHeading } from "../proposals/readings/index.js";
import {
  buildObjectActionTitle,
  resolveObjectNoun,
  resolveObjectNounPlural,
  resolveRecordKind,
  resolveRecordKindPlural,
  resolveRecordNoun,
} from "./index.js";

afterEach(() => setAmbientCatalogLocale("en"));

/** A removal of `n` records of `kind`, as a list row carries it. */
const removal = (kind: string, n: number, name?: string) => {
  const data = {
    schema: DELETE_PACK_SCHEMA,
    batchId: "b",
    filedAt: "2026-12-30T00:00:00.000Z",
    total: n,
    kinds: [{ kind, count: n, ...(name ? { name } : {}) }],
  };
  return proposalHeading(
    {
      targetType: "entity",
      proposalType: "delete_pack",
      data: { data },
      request: { data },
    },
    data
  ).heading;
};

describe("a record's kind that shares its slug with one of the pod's objects", () => {
  it("many tracks to delete say tracks, in English and French; never goals", () => {
    expect(removal("track", 6379)).toBe("Delete 6,379 tracks");
    expect(removal("track", 6379, "Song")).toBe("Delete 6,379 songs");
    setAmbientCatalogLocale("fr");
    const fr = removal("track", 6379);
    expect(fr).toMatch(/6\s379 tracks/);
    expect(fr).not.toMatch(/objectif/i);
  });

  it("one record's request says its kind; a real goal still says goal", () => {
    const title = (targetType: string, payload: Record<string, unknown>) =>
      proposalHeading({ targetType, proposalType: "create" }, payload).heading;
    expect(title("entity", { profileSlug: "track" })).toBe("Create Track");
    expect(title("track", {})).toBe("Create Goal");
    setAmbientCatalogLocale("fr");
    expect(title("entity", { profileSlug: "track" })).toContain("Track");
    expect(title("track", {})).toMatch(/objectif/i);
  });

  it("the object door is unchanged, in both languages", () => {
    expect(resolveObjectNoun("track")).toBe("Goal");
    expect(resolveObjectNounPlural("track")).toBe("Goals");
    expect(resolveObjectNoun("track", "fr")).toBe("Objectif");
    expect(
      buildObjectActionTitle({ action: "delete", objectKind: "track" })
    ).toBe("Delete Goal");
  });

  it.each([
    ["track", "Track", "Tracks"],
    ["skill", "Skill", "Skills"],
    ["workflow", "Workflow", "Workflows"],
  ])("%s", (slug, one, other) => {
    expect(resolveRecordKind(slug)).toBe(one);
    expect(resolveRecordKindPlural(slug)).toBe(other);
  });
});

describe("every other record keeps the catalog's word", () => {
  it("curated and translated", () => {
    expect(resolveRecordKindPlural("person")).toBe("People");
    expect(resolveRecordKind("task", "fr")).toBe("Tâche");
    expect(
      resolveRecordNoun("task", { name: "Task", locale: "fr" })
    ).toMatchObject({
      one: "Tâche",
      gender: "f",
    });
    // One of the pod's objects whose word is the same: still translated.
    expect(resolveRecordKind("project", "fr")).toBe(
      resolveObjectNoun("project", "fr")
    );
  });

  it("a kind its people renamed is said by its new name", () => {
    expect(resolveRecordNoun("deal", { name: "Mandate" })).toMatchObject({
      one: "Mandate",
      other: "Mandates",
    });
  });

  it("no kind says nothing", () => {
    expect(resolveRecordKind(null)).toBe("");
  });
});
