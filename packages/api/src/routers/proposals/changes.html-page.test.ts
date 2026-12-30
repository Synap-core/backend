import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildProposalChanges } from "./changes.js";

const shareView = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/share-view-as-filed.json", import.meta.url),
    "utf8"
  )
) as {
  data: Record<string, unknown> & { copy: Record<string, unknown> };
  review: { changes: unknown[] };
};

/**
 * An HTML page's review card says what the page reads, when approving also
 * places it as a cell, and, for a publish, which reads are frozen onto the
 * public web (surfaces review D2 / S2, security M2, 27 Nov 2026).
 *
 * Rows, each ruling out a wrong outcome:
 *  - a page that declares reads: one "What this page reads" row with each
 *    read as words, no raw `reads` blob (rules out "the reviewer sees JSON or
 *    nothing");
 *  - a page that declares nothing: the row says it can read anything the
 *    viewer sees (rules out "undeclared reads as harmless");
 *  - `placeAs`: an "Also placed as a cell" row, no raw blob;
 *  - an html surface create: its `spec.reads` named the same way;
 *  - a publish carrying `pageReads`: the frozen reads, the withheld reads with
 *    their reason, or "holds no data" for an undeclared page;
 *  - a markdown document: no page rows (rules out "every document gets them").
 */

const byPath = (changes: ReturnType<typeof buildProposalChanges>) =>
  new Map(changes.map((c) => [c.path, c]));

describe("buildProposalChanges — an HTML page's reads", () => {
  it("a page that declares reads: the reads as words, no raw blob", () => {
    const rows = byPath(
      buildProposalChanges(
        {
          title: "Pipeline page",
          type: "html",
          content: "<p>hi</p>",
          reads: [
            { op: "entities.list", params: { profileSlug: "deal" } },
            { op: "lifecycle.board" },
          ],
        },
        "create"
      )
    );
    expect(rows.get("reads")).toMatchObject({
      label: "What this page reads",
      after: ["entities.list (profileSlug: deal)", "lifecycle.board"],
    });
    expect([...rows.keys()].filter((p) => p === "reads")).toHaveLength(1);
  });

  it("a page that declares nothing: it can read anything you can see", () => {
    const rows = byPath(
      buildProposalChanges(
        { title: "Page", type: "html", content: "<p/>" },
        "create"
      )
    );
    expect(String(rows.get("reads")?.after)).toContain(
      "can read anything you can see"
    );
  });

  it("placeAs: approving also places it as a cell", () => {
    const rows = byPath(
      buildProposalChanges(
        {
          title: "Page",
          type: "html",
          content: "<p/>",
          reads: [],
          placeAs: { cellId: "c1", workspaceId: "w" },
        },
        "create"
      )
    );
    expect(rows.get("placeAs")).toMatchObject({
      label: "Also placed as a cell",
    });
    expect(typeof rows.get("placeAs")?.after).toBe("string");
  });

  it("an html surface create names its spec.reads", () => {
    const rows = byPath(
      buildProposalChanges(
        {
          name: "Radar",
          body: "html",
          spec: {
            content: "<p/>",
            reads: [{ op: "views.get", params: { id: "*" } }],
          },
        },
        "create"
      )
    );
    expect(rows.get("reads")?.after).toEqual(["views.get (id: *)"]);
  });

  it("a markdown document: no page rows", () => {
    const rows = byPath(
      buildProposalChanges(
        { title: "Notes", type: "markdown", content: "hi" },
        "create"
      )
    );
    expect(rows.has("reads")).toBe(false);
  });
});

describe("buildProposalChanges — a publish freezes reads onto the public web", () => {
  it("the frozen reads and the withheld ones, no raw pageReads blob", () => {
    const rows = byPath(
      buildProposalChanges(
        {
          op: "publish",
          audience: "public",
          resourceType: "document",
          pageReads: {
            public: ["entities.list (profileSlug: deal)"],
            withheld: ["sessions.list: not a read a published page may carry"],
            undeclared: false,
          },
        },
        "create"
      )
    );
    expect(rows.get("pageReads.public")).toMatchObject({
      label: "Frozen onto the public page",
      after: ["entities.list (profileSlug: deal)"],
    });
    expect(rows.get("pageReads.withheld")?.after).toEqual([
      "sessions.list: not a read a published page may carry",
    ]);
    expect(rows.has("pageReads")).toBe(false);
  });

  it("a publication says what goes public, which version, and who can read it", () => {
    const filed = {
      id: "0c000000-0000-4000-8000-000000000001",
      op: "publish",
      audience: "public",
      resourceType: "entity",
      resourceId: "0c000000-0000-4000-8000-000000000002",
      resolvedResourceType: "entity",
      resolvedResourceId: "0c000000-0000-4000-8000-000000000002",
      workspaceId: "0c000000-0000-4000-8000-000000000003",
      publicTitle: "Offer",
      versionId: "0c000000-0000-4000-8000-000000000004",
      versionNumber: 3,
      versionReleased: true,
      publicFields: ["tagline", "title"],
      publicationFingerprint: "0".repeat(64),
    };
    const said = (data: Record<string, unknown>) =>
      buildProposalChanges(data, "create").map((c) => [c.label, c.after]);
    expect(said(filed)).toEqual([
      ["Goes public", "Offer"],
      ["Who can read it", "Anyone with the link"],
      ["Version", "Version 3, released"],
      ["Fields shown", ["tagline", "title"]],
    ]);
    expect(said({ ...filed, versionReleased: false })[2]).toEqual([
      "Version",
      "Version 3, not released",
    ]);
    expect(
      said({ ...filed, versionId: null, versionNumber: null, publicFields: [] })
    ).toEqual([
      ["Goes public", "Offer"],
      ["Who can read it", "Anyone with the link"],
      ["Version", "None: it has no saved text"],
      ["Fields shown", "None"],
    ]);
  });

  it("a page for one person: what holds it to the request is not shown raw", () => {
    const rows = byPath(
      buildProposalChanges(
        {
          op: "share_page",
          audience: "person",
          pageTitle: "Quarterly update",
          pageFingerprint: "0".repeat(64),
          pageReads: { public: [], withheld: [], undeclared: true },
        },
        "create"
      )
    );
    expect(rows.get("pageTitle")?.after).toBe("Quarterly update");
    expect(rows.has("pageFingerprint")).toBe(false);
  });

  it("an undeclared page: its public copy holds no data", () => {
    const rows = byPath(
      buildProposalChanges(
        {
          op: "publish",
          audience: "public",
          pageReads: { public: [], withheld: [], undeclared: true },
        },
        "create"
      )
    );
    expect(String(rows.get("pageReads.public")?.after)).toContain(
      "holds no data"
    );
  });
});

describe("buildProposalChanges — records published into a site", () => {
  it("each record, with its version and the fields it shows, and no raw payload", () => {
    const id = (n: number) => `0c000000-0000-4000-8000-00000000000${n}`;
    const changes = buildProposalChanges(
      {
        id: id(1),
        op: "publish_records",
        audience: "public",
        resourceType: "entity",
        siteId: id(2),
        entityIds: [id(3), id(4)],
        records: [
          {
            entityId: id(3),
            versionId: id(5),
            versionNumber: 3,
            versionReleased: true,
            publicFields: ["title", "year"],
            fingerprint: "0".repeat(64),
          },
          {
            entityId: id(4),
            versionId: null,
            versionNumber: null,
            versionReleased: false,
            publicFields: [],
            fingerprint: "1".repeat(64),
          },
        ],
        workspaceId: id(6),
      },
      "create"
    );
    // `entityIds.<n>` is the path the pod resolves to the record's name.
    expect(changes.map((c) => [c.path, c.label, c.after])).toEqual([
      ["total", "In all", "2 items go public"],
      ["audience", "Who can read them", "Anyone who opens the site"],
      ["entityIds.0", "Record 1", id(3)],
      ["records.0", "Goes public", "Version 3, released. Fields: title, year"],
      ["entityIds.1", "Record 2", id(4)],
      ["records.1", "Goes public", "No text. No fields"],
    ]);
  });
});

describe("buildProposalChanges — a site's configuration", () => {
  it("says what of the project is public, and shows no raw value of it", () => {
    const filed = (metadataFields: string[]) => ({
      op: "configure_site",
      audience: "public",
      projectId: "0c000000-0000-4000-8000-000000000001",
      metadataFields,
      metadataFingerprint: "0".repeat(64),
    });
    const said = (fields: string[]) =>
      new Map(
        buildProposalChanges(filed(fields), "create").map((c) => [
          c.label,
          c.after,
        ])
      );
    const rows = said(["description", "title"]);
    expect(rows.get("Shown of the project")).toBe("Its description, its name");
    expect(said([]).get("Shown of the project")).toBe("Nothing");
    expect(JSON.stringify([...rows])).not.toContain(
      "0000000000000000000000000"
    );
  });
});

describe("buildProposalChanges — charts published into a site", () => {
  it("each chart: its name and address, whether it stays live, with whose access, what it reads and its settings", () => {
    const chart = (over: Record<string, unknown>) => ({
      cellInstanceId: "0c000000-0000-4000-8000-000000000001",
      slug: "papers",
      mode: "live",
      title: "Papers",
      reads: "paper",
      settings: ["groupBy: status"],
      fingerprint: "0".repeat(64),
      ...over,
    });
    const said = (
      charts: unknown[],
      readsAs: { you: boolean; name: string | null } = {
        you: false,
        name: "Ana",
      }
    ) =>
      buildProposalChanges(
        {
          op: "publish_charts",
          audience: "public",
          resourceType: "cell",
          siteId: "0c000000-0000-4000-8000-000000000002",
          charts,
          workspaceId: "0c000000-0000-4000-8000-000000000003",
        },
        "create",
        undefined,
        undefined,
        { readsAs }
      ).map((c) => [c.label, c.after]);
    expect(said([chart({})])).toEqual([
      ["In all", "1 chart goes public"],
      ["Who can see them", "Anyone who opens the site"],
      ["Chart 1", "Papers"],
      ["Its address on the site", "papers"],
      [
        "Numbers",
        "Stays live: the public sees the numbers and labels of the moment, read with Ana's access, until it is taken off the site",
      ],
      ["Reads", "paper"],
      ["Settings", ["groupBy: status"]],
    ]);
    const second = (
      over: Record<string, unknown>,
      readsAs?: { you: boolean; name: string | null }
    ) =>
      Object.fromEntries(
        said([chart(over)], readsAs) as Array<[string, unknown]>
      );
    const SHOWN = "Numbers";
    expect(second({ mode: "snapshot" })[SHOWN]).toBe(
      "A fixed copy of its numbers and labels, read with Ana's access when it is approved"
    );
    // "Your" only to the person the reads run as.
    const you = { you: true, name: "Ana" };
    expect(second({}, you)[SHOWN]).toContain("read with your access");
    expect(second({ reads: "*" }, you).Reads).toBe(
      "Every record you can see in the space"
    );
    const nobody = { you: false, name: null };
    expect(second({}, nobody)[SHOWN]).toContain(
      "read with the access of the person it was asked for"
    );
    expect(second({ reads: "*" }, nobody).Reads).toBe(
      "Every record the person it was asked for can see in the space"
    );
    expect(second({ slug: null })["Its address on the site"]).toBe(
      "Made when it is published"
    );
    expect(second({ mode: "snapshot", reads: null })).toMatchObject({
      [SHOWN]: "A fixed copy of the numbers and labels it holds",
    });
    expect(second({ mode: "snapshot", reads: null })).not.toHaveProperty(
      "Reads"
    );
    expect(second({ reads: "*" }).Reads).toBe(
      "Every record Ana can see in the space"
    );
    expect(second({ title: null })["Chart 1"]).toBe("A chart with no name");
  });
});

describe("buildProposalChanges — a copy of a view for one person", () => {
  it("who gets it and exactly what goes, each once, and no raw payload", () => {
    const changes = buildProposalChanges(shareView.data, "create");
    // The fixture is what the console's picture of this card is drawn from.
    expect(
      changes.map(({ path, label, operation, after }) => ({
        path,
        label,
        operation,
        after,
      }))
    ).toEqual(shareView.review.changes);
  });

  it("more rows than a copy holds is said", () => {
    const rows = byPath(
      buildProposalChanges(
        {
          ...shareView.data,
          copy: { ...shareView.data.copy, rows: 500, more: true, leftOut: [] },
        },
        "create"
      )
    );
    expect(rows.get("copy.rows")?.after).toBe(
      "The first 500; the view has more"
    );
    expect(rows.has("copy.leftOut")).toBe(false);
  });
});
