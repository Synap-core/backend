import { describe, expect, it } from "vitest";
import { formatMessage } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  IMPORT_FINDING_IDS,
  IMPORT_FINDINGS_UNCOUNTED,
  cleanLeftOutReason,
  importAdditions,
  importApproveCount,
  importChangesOf,
  importFindingWords,
  importLeftOutCount,
  itemWriteFailure,
  readImportLeftOut,
  readImportQuality,
} from "./import-review-model";

const structure = {
  projects: [{ ref: "p1" }],
  views: [{ ref: "v1", projectRef: "p1" }],
} as never;

describe("import review model", () => {
  it("the approve count follows what is left out, views go with their project", () => {
    const refs = ["p1", "v1", "e1", "e2"];
    expect(importApproveCount({ refs, dispositions: {}, structure })).toEqual({
      ticked: 4,
      total: 4,
    });
    expect(
      importApproveCount({
        refs,
        dispositions: { e1: { status: "reject" } },
        structure,
      })
    ).toEqual({ ticked: 3, total: 4 });
    expect(
      importApproveCount({
        refs,
        dispositions: { p1: { status: "reject" } },
        structure,
      })
    ).toEqual({ ticked: 2, total: 4 });
    expect(
      importApproveCount({
        refs: ["e1", "e2"],
        dispositions: { e1: { status: "reject" } },
        structure: null,
      })
    ).toEqual({ ticked: 1, total: 2 });
  });

  it("a passage still left out is no item; one made a record counts in both numbers", () => {
    const passageRefs = new Set(["left-1", "left-2"]);
    // left-1 still dropped, left-2 made a record (its reject taken back).
    expect(
      importApproveCount({
        refs: ["e1", "e2", "left-1", "left-2"],
        dispositions: { "left-1": { status: "reject" } },
        structure: null,
        passageRefs,
      })
    ).toEqual({ ticked: 3, total: 3 });
    // Any other item left out still counts in the total.
    expect(
      importApproveCount({
        refs: ["e1", "e2", "left-1", "left-2"],
        dispositions: {
          e1: { status: "reject" },
          "left-1": { status: "reject" },
        },
        structure: null,
        passageRefs,
      })
    ).toEqual({ ticked: 2, total: 3 });
  });

  it("the left-out count is what the pod still holds dropped, and all of them once declined", () => {
    const items = [{ ref: "left-1" }, { ref: "left-2" }, { ref: null }];
    const dispositions = { "left-1": { status: "reject" } };
    expect(importLeftOutCount({ items, dispositions, declined: false })).toBe(
      2
    );
    expect(
      importLeftOutCount({ items, dispositions: {}, declined: false })
    ).toBe(1);
    expect(importLeftOutCount({ items, dispositions, declined: true })).toBe(3);
  });

  it("a per-item write's failure: decided, refused, or worth another try", () => {
    const err = (code: string) => ({ data: { code } });
    expect(itemWriteFailure(err("CONFLICT"))).toBe("decided");
    expect(itemWriteFailure(err("PRECONDITION_FAILED"))).toBe("decided");
    expect(itemWriteFailure(err("FORBIDDEN"))).toBe("refused");
    expect(itemWriteFailure(err("NOT_FOUND"))).toBe("refused");
    expect(itemWriteFailure(err("INTERNAL_SERVER_ERROR"))).toBe("failed");
    expect(itemWriteFailure(new Error("network"))).toBe("failed");
    expect(itemWriteFailure(null)).toBe("failed");
  });

  it("every finding the pod files has a sentence in English and in French", () => {
    expect(new Set(IMPORT_FINDING_IDS).size).toBe(IMPORT_FINDING_IDS.length);
    for (const id of IMPORT_FINDING_IDS) {
      const key = `import.finding.${id}` as const;
      const counted = !IMPORT_FINDINGS_UNCOUNTED.has(id);
      for (const [locale, catalog] of [
        ["en", en],
        ["fr", fr],
      ] as const) {
        const message: string = catalog[key];
        expect(message, `${locale} ${key}`).toEqual(expect.any(String));
        // The count is said exactly when the finding counts something.
        expect(message.includes("{n"), `${locale} ${key} counts`).toBe(counted);
        for (const n of [1, 3]) {
          const said = formatMessage(message, { n }, locale);
          expect(said, `${locale} ${key} n=${n}`).not.toMatch(/[{}]|\(s\)/);
          if (counted) expect(said).toContain(String(n));
        }
      }
      expect(fr[key], `${key} is translated`).not.toBe(en[key]);
    }
  });

  it("a finding's words: the catalog's for an id it knows, the pod's otherwise", () => {
    expect(importFindingWords({ id: "lost-bodies", metric: 2 })).toEqual({
      key: "import.finding.lost-bodies",
      n: 2,
    });
    expect(importFindingWords({ id: "empty-graph", metric: null })).toEqual({
      key: "import.finding.empty-graph",
      n: null,
    });
    // A counted sentence with no count, or an id not known: the pod's words.
    expect(importFindingWords({ id: "lost-bodies", metric: null })).toBeNull();
    expect(importFindingWords({ id: "new-check", metric: 4 })).toBeNull();
    const q = readImportQuality({
      quality: {
        score: 80,
        summary: "x",
        findings: [
          { id: "lost-bodies", severity: "blocker", message: "m", metric: 2 },
          { id: "drawn-as-note", severity: "warn", message: "m", metric: "3" },
        ],
      },
    });
    expect(q?.findings.map((f) => f.metric)).toEqual([2, null]);
  });

  it("the quality line is read as filed, blockers first, info left out", () => {
    const q = readImportQuality({
      quality: {
        score: 82,
        summary: "Quality 82/100 — 2 warning(s)",
        findings: [
          { id: "a", severity: "warn", message: "26 hollow records" },
          { id: "b", severity: "info", message: "fyi" },
          { id: "c", severity: "blocker", message: "no hierarchy" },
        ],
      },
    });
    expect(q?.summary).toBe("Quality 82/100 — 2 warning(s)");
    expect(q?.findings.map((f) => f.id)).toEqual(["c", "a"]);
    expect(readImportQuality({})).toBeNull();
    expect(readImportQuality({ quality: { score: "x" } })).toBeNull();
  });

  it("left-out passages are read with their text, malformed ones skipped", () => {
    const data = {
      quality: {
        score: 90,
        summary: "Quality 90/100",
        findings: [],
        foldedRecords: [
          {
            title: "Lanterns are lit at dusk.",
            file: "Fair.md",
            reason: "left out: a greeting",
            unit: 2,
            text: "Lanterns are lit at dusk. See you there!",
          },
          { title: "no file", reason: "left out: x", unit: 3 },
          "junk",
          // A record folded into its note is not a passage left out.
          { title: "Fair", file: "Fair.md", reason: "it only copied" },
        ],
      },
    };
    expect(readImportLeftOut(data)).toEqual({
      count: 1,
      items: [
        {
          ref: null,
          title: "Lanterns are lit at dusk.",
          file: "Fair.md",
          reason: "a greeting",
          text: "Lanterns are lit at dusk. See you there!",
        },
      ],
    });
    expect(readImportLeftOut({})).toBeNull();
    expect(
      readImportLeftOut({ quality: { foldedRecords: [null] } })
    ).toBeNull();
  });

  it("a left-out reason loses markdown marks and unit numbers", () => {
    expect(cleanLeftOutReason("left out: beyond unit 1 context")).toBe("");
    expect(
      cleanLeftOutReason("left out: only a heading, already in units 2, 3")
    ).toBe("only a heading");
    expect(
      cleanLeftOutReason('left out: the title "Bike rides\n=====" alone')
    ).toBe('the title "Bike rides " alone');
    expect(cleanLeftOutReason("## A list\n---\nof  errands")).toBe(
      "A list of errands"
    );
    expect(
      cleanLeftOutReason("the import's checks left it out (no-own-content)")
    ).toBe("the import's checks left it out");
  });

  it("a passage opens only when it says more than its title", () => {
    const row = (title: string, text: string) =>
      readImportLeftOut({
        quality: {
          foldedRecords: [{ title, text, file: "R.md", reason: "x", unit: 1 }],
        },
      })?.items[0];
    expect(row("Saturday ride", "Saturday ride\n=====")?.text).toBeNull();
    expect(row("Saturday ride", "## Saturday ride.")?.text).toBeNull();
    expect(row("## Saturday ride", "## Saturday ride")?.title).toBe(
      "Saturday ride"
    );
    expect(row("Saturday ride…", "Saturday ride along the river")?.text).toBe(
      "Saturday ride along the river"
    );
  });

  it("additions count by kind what is created and not left out", () => {
    const records = [
      { ref: "p1", kind: "project", op: "create" },
      { ref: "v1", kind: "view", op: "create" },
      { ref: "e1", kind: "note", op: "create" },
      { ref: "e2", kind: "note", op: "create" },
      { ref: "e3", kind: "note", op: "update" },
    ];
    expect(importAdditions({ records, dispositions: {}, structure })).toEqual([
      { kind: "note", n: 2 },
      { kind: "project", n: 1 },
      { kind: "view", n: 1 },
    ]);
    // A project left out takes its view with it.
    expect(
      importAdditions({
        records,
        dispositions: { p1: { status: "reject" } },
        structure,
      })
    ).toEqual([{ kind: "note", n: 2 }]);
  });

  it("what the import changed is read per ref", () => {
    const data = {
      changedBy: {
        e1: [
          { rule: "kind-corrected", why: "Made a Note instead of a Person." },
        ],
        e2: "junk",
      },
    };
    expect(importChangesOf(data, "e1")).toHaveLength(1);
    expect(importChangesOf(data, "e2")).toEqual([]);
    expect(importChangesOf(data, "zz")).toEqual([]);
  });
});
