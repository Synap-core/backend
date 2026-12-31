/**
 * Which titles are versions of one document. The titles are real ones, from
 * the pod where agents made a new document per version (Dec 2026).
 *
 * Negative controls: empty `VERSION_MARKS` and every "a version of" case goes
 * red; drop the numbers check in `mostWordsShared` and "act 1 / act 2" goes
 * red; compare no dates and the weekly report goes red.
 */
import { describe, expect, it } from "vitest";
import {
  lookupWord,
  siblingMatch,
  titleKey,
  type SiblingPlace,
} from "./title-match.js";

const HERE: SiblingPlace = {
  sameSession: false,
  sameSpace: true,
  forAnObject: false,
};
const match = (
  created: string,
  existing: string,
  place: Partial<SiblingPlace> = {}
) => siblingMatch(titleKey(created), titleKey(existing), { ...HERE, ...place });

describe("siblingMatch: a version of an existing document", () => {
  it.each([
    [
      "Plan v3: markdown as the write surface, layouts and outputs (extends plan v2)",
      "Plan: markdown as the write surface, layouts and outputs",
    ],
    [
      "Launch film v2 · act 1 v3 (planned slots and paths, audit passed)",
      "Launch film v2 · act 1 revised (données → pod → structurées → rôles)",
    ],
    [
      "Launch film v3 · board r5 contact sheet (14 frames)",
      "Launch film v3 · board r4 contact sheet (13 frames)",
    ],
    [
      "Launch film v3 · board r2 b04a (beat 4 · signature reply → action)",
      "Launch film v3 · board b04a (beat 4 · signature reply → action)",
    ],
    [
      "Plan v2: agent templates as a catalog kind",
      "Plan: agent templates as a catalog kind",
    ],
    ["Pod admin UX round 2: final report", "Pod admin UX round 2: report"],
    ["Stratégie de marque v2", "Strategie de marque"],
    ["Segment-first import: the plan", "Segment-first import: the plan"],
  ])("%s  <-  %s", (created, existing) => {
    expect(match(created, existing)).toBe("same");
  });
});

describe("siblingMatch: an API's version next to the document's", () => {
  it("one title without the API's version is still a version of the other", () => {
    expect(match("Plan: documents API v2", "Plan: documents API")).toBe("same");
  });

  it("the same API's version, another version of the document", () => {
    expect(match("Plan v2: move to API v3", "Plan: move to API v3")).toBe(
      "same"
    );
  });

  it("KNOWN FALSE POSITIVE: another product's version reads as the document's", () => {
    expect(match("Migrate to Tailwind v4", "Migrate to Tailwind v3")).toBe(
      "same"
    );
  });
});

describe("siblingMatch: another document passes", () => {
  it.each([
    [
      "Report: what the document editor cannot do",
      "Report: agent costs in December",
    ],
    [
      "Wave report: renderer plans implemented (plan card, bundle updates, CI build, first cells)",
      "Wave report: proposals open the object, honest approvals, one request per plan (7–8 Dec 2026)",
    ],
    [
      "Launch film v2 · act 2 (S05–S09: statut → tableau → liste → action → méthode)",
      "Launch film v2 · act 1 v3 (planned slots and paths, audit passed)",
    ],
    [
      "Launch film v2 · board S15 (v2, h1: data → work, one and a hundred)",
      "Launch film v2 · board S11 (v2, current run card, FR)",
    ],
    [
      "Plan v2: computers and adjuncts (after review)",
      "Plan v2: agent templates as a catalog kind",
    ],
    [
      "Surface audit, appendix B: types, frame bridge, markdown, DB, security",
      "Report and plan v2: documents, layouts and outputs as one system",
    ],
  ])("%s  |  %s", (created, existing) => {
    expect(match(created, existing)).toBeNull();
  });
});

describe("siblingMatch: named, never refused", () => {
  it.each([
    // The same report for another week is a new report.
    ["Weekly report 2026-12-27", "Weekly report 2026-12-20"],
    ["Pod health: 27 Dec 2026", "Pod health: 26 Dec 2026"],
    ["Pod health (27 Dec 2026)", "Pod health (26 Dec 2026)"],
    // The version is the API's, not the document's.
    ["Migrate to API v3", "Migrate to API v2"],
    ["Notes on the SDK v2.1 upgrade", "Notes on the SDK v2.0 upgrade"],
    // Most of the words shared.
    [
      "Control Plane Feedback Consolidation — Report",
      "Control Plane Feedback — Report",
    ],
  ])("%s  ~  %s", (created, existing) => {
    expect(match(created, existing)).toBe("similar");
  });

  it("the same name in another space, unless it is the same session", () => {
    const pair = ["Studio plan v2", "Studio plan"] as const;
    expect(match(...pair, { sameSpace: false })).toBe("similar");
    expect(match(...pair, { sameSpace: false, sameSession: true })).toBe(
      "same"
    );
  });

  it("a title of general words only, unless it is the same session", () => {
    expect(match("Plan v2", "Plan")).toBe("similar");
    expect(match("Meeting notes", "Meeting notes")).toBe("similar");
    expect(match("Plan v2", "Plan", { sameSession: true })).toBe("same");
  });

  it("one name on two objects, unless one is marked as a version", () => {
    expect(match("Homepage copy", "Homepage copy", { forAnObject: true })).toBe(
      "similar"
    );
    expect(
      match("Homepage copy v2", "Homepage copy", { forAnObject: true })
    ).toBe("same");
  });
});

describe("titleKey", () => {
  it("keeps an upper-case R number: it names a work item", () => {
    expect(titleKey("Research R5: triage").key).toBe("research r5 triage");
  });

  it("a title that is only marks gives no key, so nothing matches it", () => {
    expect(titleKey("v2").key).toBe("");
    expect(match("v2", "v3")).toBeNull();
  });

  it("looks up by the longest subject word SQL can find as written", () => {
    const title = "Plan v2 : stratégie éditoriale du site";
    expect(lookupWord(title, titleKey(title))).toBe("site");
  });
});
