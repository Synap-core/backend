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
  OFFER_CAP,
  madeOnPodModel,
  recordStatus,
  shownOffers,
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
        mine: false,
      },
    ],
  },
  sites: {
    status: "ok",
    rows: [
      {
        siteId: "s1",
        projectId: PROJ,
        name: "Portfolio",
        state: "draft",
        mine: true,
      },
    ],
  },
  claimable: { status: "ok", rows: [] },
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
      status: { kind: "healthy", label: "Live", quiet: true },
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
      claimable: { status: "error" },
    });
    expect(none.allFailed).toBe(true);
    expect(none.cards).toEqual([]);
  });

  it("an empty pod is empty, not failed", () => {
    const m = madeOnPodModel({
      records: { status: "ok", rows: [] },
      sites: { status: "ok", rows: [] },
      claimable: { status: "ok", rows: [] },
    });
    expect(m.cards).toEqual([]);
    expect(m.failed).toEqual([]);
    expect(m.offers).toEqual([]);
    expect(m.offersFailed).toBe(false);
  });
});

/**
 * The founder's pod on 8 Dec 2026: nothing recorded yet, his own apps are
 * connections he signed in to. They arrive as OFFERS (each with the record the
 * pod decided), never as made cards; the member page draws only what the
 * reader made.
 */
describe("made by you, and the offers to record", () => {
  const offer = (name: string, host: string) => ({
    publicId: `app_${host}`,
    name,
    address: `https://${host}`,
    via: "pod-app" as const,
    record: {
      profileSlug: "app",
      title: name,
      properties: { appType: "private-app", address: `https://${host}` },
    },
  });
  const FOUNDER: MadeOnPodWire = {
    records: { status: "ok", rows: [] },
    sites: { status: "ok", rows: [] },
    claimable: {
      status: "ok",
      rows: [
        offer("Content Studio", "content-studio.synap.live"),
        offer("Synap AI Chat", "chat.synap.live"),
        offer("CRM", "crm.synap.live"),
      ],
    },
  };

  it("an unrecorded app the person connected is an offer, never a made card", () => {
    const m = madeOnPodModel(FOUNDER);
    expect(m.cards).toEqual([]);
    expect(m.offers.map((o) => o.name)).toEqual([
      "Content Studio",
      "Synap AI Chat",
      "CRM",
    ]);
    // The click writes what the pod decided, untouched.
    expect(m.offers[0]!.record).toEqual(
      FOUNDER.claimable.status === "ok"
        ? FOUNDER.claimable.rows[0]!.record
        : null
    );
  });

  it("a failed offers read is said, never shown as nothing to record", () => {
    const m = madeOnPodModel({ ...FOUNDER, claimable: { status: "error" } });
    expect(m.offersFailed).toBe(true);
    expect(m.offers).toEqual([]);
    // The made cards are not failed by it.
    expect(m.failed).toEqual([]);
  });

  it("the member page draws only what the reader made", () => {
    const all = madeOnPodModel(WIRE);
    const mine = madeOnPodModel(WIRE, { onlyMine: true });
    expect(all.cards.map((c) => c.key)).toEqual([`record:${REC}`, "site:s1"]);
    expect(mine.cards.map((c) => c.key)).toEqual(["site:s1"]);
    expect(mine.cards[0]!.mine).toBe(true);
  });
});

describe("shownOffers", () => {
  it("draws at most OFFER_CAP offers until Show all", () => {
    const six = ["a", "b", "c", "d", "e", "f"];
    expect(OFFER_CAP).toBe(3);
    expect(shownOffers(six, false)).toEqual(["a", "b", "c"]);
    expect(shownOffers(six, true)).toHaveLength(6);
  });
});
