/**
 * "Made on your pod" cards from the `apps.madeOnPod` wire (pure model). The
 * read and its floors are proven in the api's `made-on-pod.pglite.test.ts`;
 * this pins what the section DRAWS from it: each record and each unrecorded
 * site once, words from the vocabulary, a record's tone from its lifecycle
 * category (not its word), each card a door, and a failed source never shown
 * as an empty list.
 */
import { describe, expect, it } from "vitest";
import {
  madeOnPodModel,
  recordStatus,
  type MadeOnPodWire,
} from "./made-on-pod";

const REC = "3c9d2e1f-4a5b-4c6d-8e7f-a0b1c2d3e4f5";
const PROJ = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

const WIRE: MadeOnPodWire = {
  records: {
    status: "ok",
    rows: [
      {
        id: REC,
        title: "Client CRM",
        appType: "private-app",
        status: "live",
        statusCategory: "done",
        address: null,
        reads: [
          { kind: "deal", scope: "space" },
          { kind: "deal", scope: "pod" },
          { kind: "company", scope: "space" },
        ],
      },
    ],
  },
  sites: {
    status: "ok",
    rows: [
      { siteId: "s1", projectId: PROJ, name: "Portfolio", state: "draft" },
    ],
  },
};

describe("madeOnPodModel", () => {
  it("draws each record and each unrecorded site once, each a door", () => {
    const m = madeOnPodModel(WIRE);
    expect(m.failed).toEqual([]);
    expect(m.allFailed).toBe(false);
    expect(m.cards).toHaveLength(2);
    const [rec, site] = m.cards;
    expect(rec).toMatchObject({
      key: `record:${REC}`,
      name: "Client CRM",
      typeLabel: "Private app",
      status: { kind: "healthy", label: "Live" },
      address: null,
      // Each kind once, as its plural noun.
      reads: "Deals, Companies",
      unrecorded: false,
      href: `/open/entity/${REC}`,
    });
    expect(site).toMatchObject({
      key: "site:s1",
      name: "Portfolio",
      typeLabel: "Site",
      unrecorded: true,
      href: `/projects/${PROJ}`,
    });
    expect(site!.status?.label).toBe("Draft");
  });

  it("tones a record by its lifecycle category, not its status word", () => {
    // The same word, two categories: the category decides the mark.
    expect(recordStatus("shipped", "done")?.kind).toBe("healthy");
    expect(recordStatus("shipped", "lost")?.kind).not.toBe("healthy");
    expect(recordStatus(null, "done")).toBeNull();
  });

  it("a failed source is named, never shown as an empty list", () => {
    const partly = madeOnPodModel({ ...WIRE, sites: { status: "error" } });
    expect(partly.failed).toEqual(["sites"]);
    expect(partly.allFailed).toBe(false);
    expect(partly.cards.map((c) => c.key)).toEqual([`record:${REC}`]);

    const none = madeOnPodModel({
      records: { status: "error" },
      sites: { status: "error" },
    });
    expect(none.allFailed).toBe(true);
    expect(none.cards).toEqual([]);
  });

  it("an empty pod is empty, not failed", () => {
    const m = madeOnPodModel({
      records: { status: "ok", rows: [] },
      sites: { status: "ok", rows: [] },
    });
    expect(m.cards).toEqual([]);
    expect(m.failed).toEqual([]);
  });
});
