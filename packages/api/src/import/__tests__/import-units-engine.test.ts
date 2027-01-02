/**
 * The units engine of a deep import (plan 4ad38d8f "segment first, the AI
 * labels", founder decisions of 27 Dec 2026), behind its switch, with the
 * IS label route faked (no AI). Each note is cut into units by rule
 * (`noteUnits`), each unit is labelled once, and every unit ends made, merged
 * or skipped with its reason. Today's engine stays the default and is not
 * touched when the switch is off.
 */
import { describe, it, expect } from "vitest";
import type {
  ImportLabelOutcome,
  ImportLabelRequest,
  ImportUnitLabel,
} from "@synap/intelligence-client";
import { createUnitsRun, labelKinds } from "../import-units.js";
import {
  deepStructureImportItems,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";
import { noteUnits } from "../note-units.js";
import {
  DRAWN_FROM_NOTE_RELATION,
  NAMED_RECORD_RELATION,
  namedRecordLinks,
} from "../extracted-records.js";
import { buildImportQualityReport } from "../quality-report.js";
import {
  mergeRunManifest,
  readSessionRunManifest,
  runFactsFromStructureMeta,
} from "../../services/intake/record-session-run-manifest.js";

const note = (title: string, body: string): ImportItem => ({
  title,
  path: [],
  metadata: {},
  body,
  links: [],
  labels: [],
  sourceFile: `${title}.md`,
});

const KINDS = new Set([
  "note",
  "knowledge",
  "decision",
  "question",
  "task",
  "person",
  "company",
]);
const logger = { warn: () => {} };

type LabelFor = (unit: ImportLabelRequest["units"][number]) => ImportUnitLabel;

/** A fake IS: the label route answers each unit with `labelFor`. */
function fakeIs(
  labelFor: LabelFor,
  opts: {
    model?: string;
    route?: "missing";
    /** The model a call answers with (default: the pinned one, else `model`). */
    modelFor?: (call: number, req: ImportLabelRequest) => string;
    /** From this call on (1-based), the IS refuses with this code. */
    failFrom?: { call: number; code: string };
    /** The code one call is refused with, if any. */
    codeOn?: (call: number) => string | undefined;
    /** What a call's answer holds, whatever the units it was asked for. */
    unitsFor?: (call: number, answered: ImportUnitLabel[]) => ImportUnitLabel[];
  } = {}
) {
  const labelCalls: ImportLabelRequest[] = [];
  let structureCalls = 0;
  const client: StructureCapableClient & {
    importLabel: (req: ImportLabelRequest) => Promise<ImportLabelOutcome>;
  } = {
    async structure() {
      structureCalls++;
      return {
        entities: [
          {
            tempId: "t1",
            profileSlug: "knowledge",
            title: "Drawn by the old engine",
            excerpt: "The first version ships in spring with three screens.",
            confidence: 0.9,
          },
        ],
        relations: [],
      };
    },
    async importLabel(req) {
      labelCalls.push(req);
      const call = labelCalls.length;
      const code = opts.codeOn?.(call);
      if (code)
        return {
          ok: false,
          status: code === "is_route_missing" ? 404 : 503,
          code,
          error: "refused",
        };
      if (opts.failFrom && call >= opts.failFrom.call)
        return {
          ok: false,
          status: 503,
          code: opts.failFrom.code,
          error: "refused",
        };
      if (opts.route === "missing")
        return {
          ok: false,
          status: 404,
          code: "is_route_missing",
          error: "Not Found",
        };
      return {
        ok: true,
        answer: {
          units: (opts.unitsFor ?? ((_, all) => all))(
            call,
            req.units.map(labelFor)
          ),
          meta: {
            model:
              opts.modelFor?.(call, req) ??
              req.model ??
              opts.model ??
              "model-a",
            provider: "fake",
            promptVersion: "import-label-v1",
          },
        },
      };
    },
  };
  return {
    client,
    labelCalls,
    structureCalls: () => structureCalls,
  };
}

const HEADED = [
  "## Goals",
  "",
  "The first version ships in spring with three screens.",
  "",
  "## Team",
  "",
  "The design work stays small for now.",
  "",
].join("\n");

const keepAsKnowledge: LabelFor = (u) => ({
  n: u.n,
  keep: true,
  reason: "states an idea",
  kind: "knowledge",
  title: `Idea ${u.n}`,
  claim: u.text,
});

type Create = {
  op: "create_entity";
  ref: string;
  profileSlug: string;
  title: string;
  content?: string;
  description?: string;
  properties?: Record<string, unknown>;
};
const creates = (ops: ReadonlyArray<{ op: string }>): Create[] =>
  ops.filter((o) => o.op === "create_entity") as unknown as Create[];

describe("units engine: a note of headed sections", () => {
  it("makes one record per unit, its unit as body, keyed by its unit", async () => {
    const is = fakeIs(keepAsKnowledge);
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const units = noteUnits(HEADED, "Alpha.md");
    expect(units).toHaveLength(2);
    expect(is.structureCalls()).toBe(0);
    expect(is.labelCalls).toHaveLength(1);
    // Each unit is sent with its headings and its neighbours.
    expect(is.labelCalls[0]!.units[0]).toEqual({
      n: 1,
      text: units[0]!.text,
      headingPath: ["Goals"],
      next: units[1]!.text,
    });
    expect(is.labelCalls[0]!.note).toEqual({
      path: "Alpha.md",
      title: "Alpha",
    });
    const records = creates(res.operations).filter((o) => o.ref !== "src0");
    expect(records.map((r) => r.title)).toEqual(["Idea 1", "Idea 2"]);
    expect(records.map((r) => r.content)).toEqual(units.map((u) => u.text));
    expect(records.map((r) => r.properties?.importUnitKey)).toEqual(
      units.map((u) => u.key)
    );
    // The claim the unit says is the knowledge claim.
    expect(records[0]!.properties?.ek_claim).toBe(units[0]!.text);
    // Each record is drawn from its note.
    for (const r of records)
      expect(
        res.operations.some(
          (o) =>
            o.op === "create_relation" &&
            o.type === "derived_from" &&
            o.sourceRef === r.ref &&
            o.targetRef === "src0"
        )
      ).toBe(true);
    expect(res.stats.importEngine).toBe("units");
    expect(res.stats.units).toMatchObject({ units: 2, skipped: 0, batches: 1 });
    expect(res.stats.extractedDrawn).toBe(2);
    expect(res.structureMeta).toMatchObject({
      engine: "structure",
      model: "model-a",
      importEngine: "units",
    });
  });
});

describe("units engine: a short note stays its note", () => {
  it("labels nothing and makes no record", async () => {
    const is = fakeIs(keepAsKnowledge);
    const res = await deepStructureImportItems(
      [note("Seed", "A small thought about the garden.")],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(is.labelCalls).toHaveLength(0);
    expect(is.structureCalls()).toBe(0);
    expect(creates(res.operations).map((o) => o.ref)).toEqual(["src0"]);
    expect(res.stats.notStructured).toEqual([]);
    expect(res.stats.units).toMatchObject({ units: 0, stubNotes: 1 });
  });
});

describe("units engine: a note of 45 units", () => {
  const body = Array.from(
    { length: 45 },
    (_, k) =>
      `## Point ${k + 1}\n\nStep number ${k + 1} of the plan is written here.\n`
  ).join("\n");

  it("is labelled in two batches, the first batch's model pinned", async () => {
    const is = fakeIs(keepAsKnowledge, { model: "model-a" });
    const res = await deepStructureImportItems(
      [note("Plan", body)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(noteUnits(body, "Plan.md")).toHaveLength(45);
    expect(is.labelCalls.map((c) => c.units.length)).toEqual([40, 5]);
    expect(is.labelCalls[0]!.model).toBeUndefined();
    expect(is.labelCalls[1]!.model).toBe("model-a");
    expect(res.stats.units).toMatchObject({ units: 45, batches: 2 });
    expect(creates(res.operations)).toHaveLength(46);
  });

  it("pins the model for the import's later notes too", async () => {
    const is = fakeIs(keepAsKnowledge, { model: "model-b" });
    await deepStructureImportItems(
      [note("Alpha", HEADED), note("Plan", body)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(is.labelCalls[0]!.model).toBeUndefined();
    expect(is.labelCalls.slice(1).map((c) => c.model)).toEqual([
      "model-b",
      "model-b",
    ]);
  });
});

describe("units engine: a short link list", () => {
  const LINKS = [
    "Liens gardés pour plus tard.",
    "",
    "- https://example.org/slow-email : an essay on answering email twice a day; claims it halves interruptions.",
    "- https://example.org/carnet-de-bord : un modèle de carnet de bord hebdomadaire, simple, à tester.",
    "- https://example.com/sqlite-tips : ten small SQLite tips, the one about WAL mode is worth it.",
    "- https://example.net/compost : guide du compost en appartement, à lire avant la réunion de copropriété de mardi.",
    "- https://example.org/maps-old : old city maps scanned in high resolution, just nice to look at.",
    "- https://example.com/typing : a typing speed test.",
  ].join("\n");

  it("labels each described line, and the report names the model", async () => {
    const is = fakeIs(keepAsKnowledge, { model: "model-b" });
    const res = await deepStructureImportItems(
      [note("Links", LINKS)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const sent = is.labelCalls.flatMap((c) => c.units.map((u) => u.text));
    const compost = LINKS.split("\n").find((l) => l.includes("compost"))!;
    expect(sent).toContain(compost);
    expect(creates(res.operations).map((o) => o.content)).toContain(compost);
    const quality = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
    });
    expect(quality.counts.unitsModel).toBe("model-b");
  });

  it("the report's model is null when no batch was answered", async () => {
    const is = fakeIs(keepAsKnowledge, {
      failFrom: { call: 1, code: "is_error" },
    });
    const res = await deepStructureImportItems(
      [note("Links", LINKS)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const quality = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
    });
    expect(quality.counts.unitsModel).toBeNull();
  });
});

describe("units engine: a unit left out", () => {
  it("is skipped with its reason, and units = made + merged + skipped", async () => {
    const is = fakeIs((u) =>
      u.n === 2
        ? { n: 2, keep: false, reason: "a remark with no idea of its own" }
        : keepAsKnowledge(u)
    );
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(res.stats.extractedFolded).toEqual([
      {
        title: "The design work stays small for now.",
        file: "Alpha.md",
        reason: "skipped",
        skipReason: "a remark with no idea of its own",
        unit: 2,
        text: "The design work stays small for now.",
      },
    ]);
    expect(res.stats.units).toMatchObject({ units: 2, skipped: 1 });
    const quality = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
      fileRefs: new Set(["src0"]),
      drawn: { refs: res.drawnRecordRefs ?? new Set(), mergedRows: [] },
    });
    expect(quality.counts).toMatchObject({
      units: 2,
      unitsMade: 1,
      unitsMerged: 0,
      unitsSkipped: 1,
    });
    expect(quality.foldedRecords).toEqual([
      {
        title: "The design work stays small for now.",
        file: "Alpha.md",
        reason: "left out: a remark with no idea of its own",
        unit: 2,
        text: "The design work stays small for now.",
      },
    ]);
    const ids = quality.findings.map((f) => f.id);
    // Listed by the review from `foldedRecords`; the finding only counts them.
    const leftOut = quality.findings.find((f) => f.id === "units-left-out");
    expect(leftOut?.metric).toBe(1);
    expect(leftOut?.message).not.toContain("The design work");
    expect(ids).not.toContain("folded-records");
    expect(ids).not.toContain("drawn-unaccounted");
  });

  it("a batch answered with fewer units than asked is a failed read, not skipped units", async () => {
    const is = fakeIs(keepAsKnowledge, {
      unitsFor: (_, all) => all.slice(0, 1),
    });
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    // Tried once more, then the note is not structured with the reason.
    expect(is.labelCalls).toHaveLength(2);
    expect(res.stats.notStructured).toEqual(["Alpha.md"]);
    expect(res.stats.notStructuredWhy?.["Alpha.md"]).toMatch(
      /is_invalid_response.*1 of 2/
    );
    expect(res.stats.extractedFolded).toEqual([]);
    expect(creates(res.operations).filter((o) => o.ref !== "src0")).toEqual([]);
  });

  it("a batch answered with no unit at all is a failed read too", async () => {
    const is = fakeIs(keepAsKnowledge, { unitsFor: () => [] });
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(res.stats.notStructured).toEqual(["Alpha.md"]);
    expect(res.stats.notStructuredWhy?.["Alpha.md"]).toMatch(/0 of 2/);
    expect(res.stats.extractedFolded).toEqual([]);
  });
});

describe("units engine: a claim its unit does not say", () => {
  it("is dropped and counted; the claim comes from the unit", async () => {
    const is = fakeIs((u) => ({
      ...keepAsKnowledge(u),
      claim: "Something the note never says.",
    }));
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const records = creates(res.operations).filter((o) => o.ref !== "src0");
    expect(records).toHaveLength(2);
    for (const r of records) {
      const claim = String(r.properties?.ek_claim ?? "");
      expect(claim).not.toBe("Something the note never says.");
      expect(HEADED.includes(claim) || claim === r.title).toBe(true);
    }
    expect(res.stats.units).toMatchObject({ claimsDropped: 2 });
  });
});

describe("units engine: the kind evidence wins over the label", () => {
  it("counts the disagreement", async () => {
    const body = [
      "## Options",
      "",
      "The team weighs a hosted database or a local one.",
      "",
      "## Goals",
      "",
      "The first version ships in spring with three screens.",
      "",
    ].join("\n");
    const is = fakeIs((u) => ({
      ...keepAsKnowledge(u),
      kind: u.n === 1 ? "decision" : "knowledge",
    }));
    const res = await deepStructureImportItems(
      [note("Alpha", body)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const records = creates(res.operations).filter((o) => o.ref !== "src0");
    // No option is chosen: not a decision.
    expect(records[0]!.profileSlug).not.toBe("decision");
    expect(res.stats.units).toMatchObject({ kindDisagreements: 1 });
    expect(res.stats.changedBy[records[0]!.ref]).toEqual([
      expect.objectContaining({ rule: "kind-corrected" }),
    ]);
  });
});

describe("units engine: names in a unit", () => {
  const body = [
    "## People",
    "",
    "We met Jane Doe and Acme Holdings SAS at the fair, and Northwind too.",
    "",
    "## Goals",
    "",
    "The first version ships in spring with three screens.",
    "",
  ].join("\n");

  it("become a person or a company only when the identity rules pass", async () => {
    const is = fakeIs((u) => ({
      ...keepAsKnowledge(u),
      names:
        u.n === 1
          ? [
              { name: "Jane Doe", kind: "person" },
              { name: "Acme Holdings SAS", kind: "company" },
              // Named like a company, nothing says it is one.
              { name: "Northwind", kind: "company" },
              // Not a name.
              { name: "Blue", kind: "company" },
              // Not in the unit.
              { name: "Ghost Corp", kind: "company" },
            ]
          : [],
    }));
    const res = await deepStructureImportItems(
      [note("Alpha", body)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const made = creates(res.operations).map((o) => [o.profileSlug, o.title]);
    expect(made).toContainEqual(["person", "Jane Doe"]);
    expect(made).toContainEqual(["company", "Acme Holdings SAS"]);
    const titles = made.map(([, t]) => t);
    expect(titles).not.toContain("Northwind");
    expect(titles).not.toContain("Blue");
    expect(titles).not.toContain("Ghost Corp");
    expect(res.stats.units).toMatchObject({ namesMade: 2, namesRefused: 3 });
    // A name is no unit: units = made + merged + skipped still holds.
    expect(res.stats.extractedDrawn).toBe(2);
    expect(res.drawnRecordRefs?.size).toBe(2);
  });

  it("a name refused in a unit that does not say it is still made from a later unit that does", async () => {
    const twoUnits = [
      "## Plan",
      "",
      "The spring plan needs one more call before it is final.",
      "",
      "## Calls",
      "",
      "We called Ada Stone about the spring plan on Monday.",
      "",
    ].join("\n");
    const is = fakeIs((u) => ({
      ...keepAsKnowledge(u),
      names: [{ name: "Ada Stone", kind: "person" }],
    }));
    const res = await deepStructureImportItems(
      [note("Alpha", twoUnits)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const people = creates(res.operations).filter(
      (o) => o.profileSlug === "person"
    );
    expect(people.map((o) => o.title)).toEqual(["Ada Stone"]);
    expect(res.stats.units).toMatchObject({ namesMade: 1, namesRefused: 1 });
  });
});

describe("units engine: an IS without the label route", () => {
  it("reads the run with the draw engine and says so", async () => {
    const is = fakeIs(keepAsKnowledge, { route: "missing" });
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(is.labelCalls).toHaveLength(1);
    expect(is.structureCalls()).toBe(1);
    expect(res.stats.importEngine).toBe("units");
    expect(res.stats.engineFallback).toMatch(/no import label route/);
    expect(res.stats.units).toBeUndefined();
    expect(res.structureMeta).toMatchObject({
      importEngine: "units",
      engineFallback: res.stats.engineFallback,
    });
    // The draw engine read the note: what its model drew is accounted for.
    expect(res.stats.extractedDrawn).toBe(1);
    const quality = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
    });
    expect(quality.findings.map((f) => f.id)).toContain("engine-fallback");
  });

  it("an older client with no label call falls back the same way", async () => {
    const { client } = fakeIs(keepAsKnowledge);
    const older: StructureCapableClient = { structure: client.structure };
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      older,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(res.stats.engineFallback).toMatch(/no import label route/);
    // The draw engine read the note: what its model drew is accounted for.
    expect(res.stats.extractedDrawn).toBe(1);
  });
});

describe("today's engine stays the default", () => {
  it("never calls the label route without the switch", async () => {
    for (const engine of [undefined, "draw" as const]) {
      const is = fakeIs(keepAsKnowledge);
      const res = await deepStructureImportItems(
        [note("Alpha", HEADED)],
        is.client,
        { validSlugs: KINDS, ...(engine ? { engine } : {}) },
        { logger }
      );
      expect(is.labelCalls).toHaveLength(0);
      expect(is.structureCalls()).toBe(1);
      expect(res.stats).not.toHaveProperty("importEngine");
      expect(res.stats).not.toHaveProperty("units");
      expect(res.structureMeta).toBeNull();
    }
  });
});

describe("the run's facts keep the engine, so a rerun replays it", () => {
  it("records, merges and reads back importEngine and its fallback", () => {
    const facts = runFactsFromStructureMeta({
      engine: "structure",
      model: "model-a",
      provider: "fake",
      promptVersion: "import-label-v1",
      importEngine: "units",
      engineFallback: "why",
    });
    expect(facts).toMatchObject({
      importEngine: "units",
      engineFallback: "why",
    });
    const manifest = mergeRunManifest(undefined, facts);
    expect(manifest.importEngine).toBe("units");
    // A later patch that says nothing of it keeps it.
    expect(mergeRunManifest(manifest, { model: "x" }).importEngine).toBe(
      "units"
    );
    expect(readSessionRunManifest({ run: { ...manifest } })?.importEngine).toBe(
      "units"
    );
    expect(
      readSessionRunManifest({ run: { ...manifest, importEngine: "other" } })
    ).not.toHaveProperty("importEngine");
  });
});

describe("units engine: a unit labelled note", () => {
  it("stays a note and is no kind disagreement", async () => {
    const is = fakeIs((u) => ({ ...keepAsKnowledge(u), kind: "note" }));
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const records = creates(res.operations).filter((o) => o.ref !== "src0");
    expect(records.map((r) => r.profileSlug)).toEqual(["note", "note"]);
    expect(res.stats.units).toMatchObject({
      kindDisagreements: 0,
      invalidKinds: 0,
    });
  });

  it("a kind the model was not offered is counted apart from disagreements", async () => {
    const is = fakeIs((u) => ({ ...keepAsKnowledge(u), kind: "spaceship" }));
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(res.stats.units).toMatchObject({
      invalidKinds: 2,
      kindDisagreements: 0,
    });
    const quality = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
    });
    expect(quality.findings.map((f) => f.id)).toContain("units-invalid-kinds");
  });
});

describe("units engine: the model goes away after the pin is set", () => {
  const three = [
    note("Alpha", HEADED),
    note("Beta", HEADED),
    note("Gamma", HEADED),
  ];
  const run = async (is: ReturnType<typeof fakeIs>) =>
    deepStructureImportItems(
      three,
      is.client,
      { validSlugs: KINDS, engine: "units", concurrency: 1 },
      { logger }
    );

  it("MODEL_UNAVAILABLE labels no more notes, falls back to nothing, and says so", async () => {
    const is = fakeIs(keepAsKnowledge, {
      failFrom: { call: 2, code: "MODEL_UNAVAILABLE" },
    });
    const res = await run(is);
    // Beta failed; Gamma was never sent; the draw engine never ran.
    expect(is.labelCalls).toHaveLength(2);
    expect(is.structureCalls()).toBe(0);
    expect(res.stats.engineFallback).toBeUndefined();
    expect(res.stats.notStructured).toEqual(["Beta.md", "Gamma.md"]);
    expect(res.stats.notStructuredWhy?.["Gamma.md"]).toMatch(
      /model-a.*no longer available/
    );
    expect(res.stats.units).toMatchObject({ notLabelled: 2 });
    const quality = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
    });
    const finding = quality.findings.find((f) => f.id === "units-not-labelled");
    expect(finding?.message).toMatch(/2 note\(s\).*model-a/);
    expect(finding?.metric).toBe(2);
  });

  it("an answer from another model than the pinned one counts the same", async () => {
    const is = fakeIs(keepAsKnowledge, {
      modelFor: (call) => (call === 1 ? "model-a" : "model-b"),
    });
    const res = await run(is);
    expect(is.labelCalls[1]!.model).toBe("model-a");
    expect(is.labelCalls).toHaveLength(2);
    expect(res.stats.notStructured).toEqual(["Beta.md", "Gamma.md"]);
    expect(res.stats.notStructuredWhy?.["Beta.md"]).toMatch(/model-b.*model-a/);
    expect(res.stats.units).toMatchObject({ notLabelled: 2 });
  });
});

describe("units engine: one pin and one engine for a whole import", () => {
  it("chunks share the model pinned by the first", async () => {
    const is = fakeIs(keepAsKnowledge, { model: "model-a" });
    const unitsRun = createUnitsRun();
    for (const title of ["Alpha", "Beta"])
      await deepStructureImportItems(
        [note(title, HEADED)],
        is.client,
        { validSlugs: KINDS, engine: "units", unitsRun },
        { logger }
      );
    expect(is.labelCalls.map((c) => c.model)).toEqual([undefined, "model-a"]);
  });

  it("a route missing before any note was labelled puts every chunk on draw", async () => {
    const is = fakeIs(keepAsKnowledge, { route: "missing" });
    const unitsRun = createUnitsRun();
    const outs = [];
    for (const title of ["Alpha", "Beta"])
      outs.push(
        await deepStructureImportItems(
          [note(title, HEADED)],
          is.client,
          { validSlugs: KINDS, engine: "units", unitsRun },
          { logger }
        )
      );
    // Asked once; the second chunk did not ask again, and both drew.
    expect(is.labelCalls).toHaveLength(1);
    expect(is.structureCalls()).toBe(2);
    for (const o of outs) expect(o.stats.engineFallback).toBeDefined();
  });

  it("a route found missing after notes were labelled does not switch later chunks to draw", async () => {
    const is = fakeIs(keepAsKnowledge, {
      failFrom: { call: 2, code: "is_route_missing" },
    });
    const unitsRun = createUnitsRun();
    const first = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units", unitsRun },
      { logger }
    );
    const second = await deepStructureImportItems(
      [note("Beta", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units", unitsRun },
      { logger }
    );
    expect(first.stats.units).toMatchObject({ units: 2 });
    expect(is.structureCalls()).toBe(0);
    expect(second.stats.engineFallback).toBeUndefined();
    expect(second.stats.notStructured).toEqual(["Beta.md"]);
    expect(second.stats.units).toMatchObject({ notLabelled: 1 });
  });
});

describe("units engine: a busy model is not a gone model", () => {
  const run = async (is: ReturnType<typeof fakeIs>, items: ImportItem[]) => {
    const waits: number[] = [];
    const res = await deepStructureImportItems(
      items,
      is.client,
      { validSlugs: KINDS, engine: "units", concurrency: 1 },
      {
        logger,
        sleep: async (ms) => {
          waits.push(ms);
        },
      }
    );
    return { res, waits };
  };

  it("busy then answered: the same batch is asked again and labelled", async () => {
    const is = fakeIs(keepAsKnowledge, {
      codeOn: (call) => (call === 1 ? "MODEL_BUSY" : undefined),
    });
    const { res, waits } = await run(is, [note("Alpha", HEADED)]);
    expect(waits).toEqual([2_000]);
    expect(is.labelCalls).toHaveLength(2);
    expect(res.stats.units).toMatchObject({ units: 2, notLabelled: 0 });
  });

  it("busy three times fails that note only; the next is still labelled", async () => {
    const is = fakeIs(keepAsKnowledge, {
      codeOn: (call) => (call <= 3 ? "MODEL_BUSY" : undefined),
    });
    const { res, waits } = await run(is, [
      note("Alpha", HEADED),
      note("Beta", HEADED),
    ]);
    expect(waits).toEqual([2_000, 8_000]);
    expect(is.labelCalls).toHaveLength(4);
    expect(res.stats.notStructured).toEqual(["Alpha.md"]);
    expect(res.stats.notStructuredWhy?.["Alpha.md"]).toBe("the model was busy");
    expect(res.stats.units).toMatchObject({ units: 2, notLabelled: 0 });
    expect(res.stats).not.toHaveProperty("unitsStopped");
  });
});

describe("units engine: a refusal no retry can change", () => {
  const two = [note("Alpha", HEADED), note("Beta", HEADED)];
  const refusing = (status: number) => {
    const is = fakeIs(keepAsKnowledge);
    const timeouts: Array<number | undefined> = [];
    let calls = 0;
    const client = {
      ...is.client,
      async importLabel(
        _req: ImportLabelRequest,
        options?: { timeoutMs?: number }
      ): Promise<ImportLabelOutcome> {
        calls++;
        timeouts.push(options?.timeoutMs);
        return { ok: false, status, code: "refused", error: "refused" };
      },
    };
    return { client, calls: () => calls, timeouts };
  };
  const run = (client: ReturnType<typeof refusing>["client"]) =>
    deepStructureImportItems(
      two,
      client,
      { validSlugs: KINDS, engine: "units", concurrency: 1 },
      { logger }
    );

  it("out of credits: asked once, the run stops and says why", async () => {
    const is = refusing(402);
    const res = await run(is.client);
    expect(is.calls()).toBe(1);
    expect(res.stats.notStructured).toEqual(["Alpha.md", "Beta.md"]);
    expect(res.stats.notStructuredWhy?.["Beta.md"]).toMatch(/out of credits/);
    expect(res.stats.units).toMatchObject({ notLabelled: 2 });
  });

  it("a 400 is not asked again; the next note still is", async () => {
    const is = refusing(400);
    await run(is.client);
    expect(is.calls()).toBe(2);
  });

  it("a label call is given the time of two model calls", async () => {
    const is = refusing(400);
    await run(is.client);
    expect(is.timeouts[0]).toBe(150_000);
  });
});

describe("units engine: a grouping the IS could not do", () => {
  it("is counted per note and said in the report", async () => {
    const is = fakeIs(keepAsKnowledge);
    const client = {
      ...is.client,
      async importLabel(req: ImportLabelRequest): Promise<ImportLabelOutcome> {
        const out = await is.client.importLabel(req);
        if (out.ok && out.answer.meta && req.note.title === "Alpha")
          out.answer.meta.grouping = {
            status: "failed",
            model: null,
            promptVersion: "group-v1",
            joins: 0,
            modelMs: 1,
          };
        return out;
      },
    };
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED), note("Beta", HEADED)],
      client,
      { validSlugs: KINDS, engine: "units", concurrency: 1 },
      { logger }
    );
    expect(res.stats.units).toMatchObject({ groupingFailed: 1 });
    const finding = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
    }).findings.find((f) => f.id === "units-grouping-failed");
    expect(finding).toMatchObject({ severity: "warn", metric: 1 });
  });
});

describe("units engine: decided by the first chunk that asked", () => {
  it("a first chunk that labelled nothing does not leave later chunks to draw", async () => {
    const is = fakeIs(keepAsKnowledge, {
      codeOn: (call) =>
        call <= 2 ? "is_invalid_response" : "is_route_missing",
    });
    const unitsRun = createUnitsRun();
    const outs = [];
    for (const title of ["Alpha", "Beta"])
      outs.push(
        await deepStructureImportItems(
          [note(title, HEADED)],
          is.client,
          { validSlugs: KINDS, engine: "units", unitsRun },
          { logger }
        )
      );
    expect(is.structureCalls()).toBe(0);
    expect(outs[1]!.stats.engineFallback).toBeUndefined();
    expect(outs[1]!.stats.notStructured).toEqual(["Beta.md"]);
    expect(outs[1]!.stats.units).toMatchObject({ notLabelled: 1 });
  });
});

describe("units engine: what the label route is told and tells", () => {
  it("sends a field's closed list, within the route's limits", () => {
    const options = [
      "x".repeat(201),
      ...Array.from({ length: 60 }, (_, i) => `o${i}`),
    ];
    const [kind] = labelKinds(
      new Set(["task"]),
      new Map([
        [
          "task",
          {
            slug: "task",
            fields: [
              { slug: "status", valueType: "string", options },
              { slug: "due", valueType: "date" },
            ],
          },
        ],
      ])
    );
    expect(kind!.fields[0]!.options).toEqual(options.slice(1, 51));
    expect(kind!.fields[1]).toEqual({ key: "due", type: "date" });
  });

  it("counts a claim the IS dropped (its claim_dropped flag)", async () => {
    const is = fakeIs((u) => ({
      ...keepAsKnowledge(u),
      claim: undefined,
      flags: ["claim_dropped"],
    }));
    const res = await deepStructureImportItems(
      [note("Alpha", HEADED)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    expect(res.stats.units).toMatchObject({ claimsDropped: 2 });
  });
});

describe("quality report: a passage left out", () => {
  it("is carried, cut at a word boundary at 600 characters", () => {
    const report = (text: string) =>
      buildImportQualityReport({
        operations: [],
        stats: {
          units: { units: 1, skipped: 1 },
          extractedFolded: [
            {
              title: "Lanterns",
              file: "Fair.md",
              reason: "skipped",
              skipReason: "a greeting",
              unit: 1,
              text,
            },
          ],
        },
        aiStructured: true,
      }).foldedRecords?.[0]?.text;

    expect(report("Lanterns are lit at dusk.")).toBe(
      "Lanterns are lit at dusk."
    );
    // 100 words of eight characters with their space: 75 whole words fit.
    expect(report("lantern ".repeat(100).trim())).toBe(
      `${"lantern ".repeat(75).trim()}…`
    );
  });
});

describe("units engine: one record per idea (a unit that joins an earlier one)", () => {
  // Invented text. Units 1-4 under "Rides", 5-6 under "Bakery".
  const CLUB = [
    "## Rides",
    "",
    "- The bike club meets near the old bakery on the river road.",
    "- Most riders in the club prefer the long flat loop.",
    "- After the ride the club shares a sourdough loaf.",
    "- The club also keeps a shared box of spare parts.",
    "",
    "## Bakery",
    "",
    "- The sourdough loaf rests in a cool place overnight.",
    "- The baker shapes each loaf by hand before dawn.",
    "",
  ].join("\n");
  const units = noteUnits(CLUB, "Club.md");
  const text = (n: number) => units[n - 1]!.text;

  const run = async (labelFor: LabelFor) => {
    const is = fakeIs(labelFor);
    const res = await deepStructureImportItems(
      [note("Club", CLUB)],
      is.client,
      { validSlugs: KINDS, engine: "units" },
      { logger }
    );
    const records = creates(res.operations).filter((o) => o.ref !== "src0");
    const quality = buildImportQualityReport({
      operations: res.operations,
      stats: res.stats as unknown as Record<string, unknown>,
      aiStructured: true,
      fileRefs: new Set(["src0"]),
      drawn: { refs: res.drawnRecordRefs ?? new Set(), mergedRows: [] },
    });
    return { res, records, quality };
  };
  /** units = made + merged + skipped + joined, and the report says nothing is unaccounted. */
  const accounted = (quality: Awaited<ReturnType<typeof run>>["quality"]) => {
    const c = quality.counts;
    expect(
      (c.unitsMade ?? 0) +
        (c.unitsMerged ?? 0) +
        (c.unitsSkipped ?? 0) +
        (c.unitsJoined ?? 0)
    ).toBe(c.units);
    expect(quality.findings.map((f) => f.id)).not.toContain(
      "drawn-unaccounted"
    );
  };
  const joining =
    (joins: Record<number, unknown>): LabelFor =>
    (u) => ({
      ...keepAsKnowledge(u),
      ...(u.n in joins ? { joins: joins[u.n] as number } : {}),
    });

  it("the fixture cuts as the tests below read it", () => {
    expect(units.map((u) => u.headingPath)).toEqual([
      ["Rides"],
      ["Rides"],
      ["Rides"],
      ["Rides"],
      ["Bakery"],
      ["Bakery"],
    ]);
  });

  it("a unit that continues the one before joins its record", async () => {
    const base = await run(keepAsKnowledge);
    const { res, records, quality } = await run(joining({ 2: 1 }));
    expect(records).toHaveLength(5);
    const root = records[0]!;
    expect(root.content).toBe(`${text(1)}\n\n${text(2)}`);
    // Title, kind, claim, fields and unit key stay unit 1's.
    expect({ ...root, content: undefined }).toEqual({
      ...base.records[0]!,
      content: undefined,
    });
    expect(root.title).toBe("Idea 1");
    expect(root.properties?.importUnitKey).toBe(units[0]!.key);
    expect(records.map((r) => r.properties?.importUnitKey)).not.toContain(
      units[1]!.key
    );
    expect(records.slice(1).map((r) => r.content)).toEqual(
      [3, 4, 5, 6].map(text)
    );
    // Each record is drawn from its note once.
    const drawnFrom = res.operations.filter(
      (o) =>
        o.op === "create_relation" &&
        (o as { type?: string }).type === DRAWN_FROM_NOTE_RELATION
    );
    expect(drawnFrom).toHaveLength(5);
    expect(res.stats.units).toMatchObject({
      units: 6,
      skipped: 0,
      joined: 1,
      joinRefused: 0,
    });
    expect(quality.counts).toMatchObject({
      units: 6,
      unitsMade: 5,
      unitsMerged: 0,
      unitsSkipped: 0,
      unitsJoined: 1,
      unitsJoinRefused: 0,
    });
    accounted(quality);
  });

  it("a chain 1 <- 2 <- 3 is one record with the three texts in order", async () => {
    const { res, records, quality } = await run(joining({ 2: 1, 3: 2 }));
    expect(records).toHaveLength(4);
    expect(records[0]!.content).toBe(`${text(1)}\n\n${text(2)}\n\n${text(3)}`);
    expect(records[0]!.title).toBe("Idea 1");
    expect(res.stats.units).toMatchObject({ joined: 2, joinRefused: 0 });
    expect(quality.counts).toMatchObject({ unitsMade: 4, unitsJoined: 2 });
    accounted(quality);
  });

  it("a join the pod refuses leaves the unit its own record, counted", async () => {
    const { res, records, quality } = await run((u) =>
      u.n === 3
        ? { n: 3, keep: false, reason: "a remark with no idea of its own" }
        : joining({
            2: 4, // a later unit
            4: 3, // a skipped unit
            5: 1, // a unit under other headings
            6: 0, // no such unit
          })(u)
    );
    expect(records.map((r) => r.title)).toEqual([
      "Idea 1",
      "Idea 2",
      "Idea 4",
      "Idea 5",
      "Idea 6",
    ]);
    expect(records.map((r) => r.content)).toEqual([1, 2, 4, 5, 6].map(text));
    expect(res.stats.units).toMatchObject({
      units: 6,
      skipped: 1,
      joined: 0,
      joinRefused: 4,
    });
    expect(quality.counts).toMatchObject({
      unitsMade: 5,
      unitsSkipped: 1,
      unitsJoined: 0,
      unitsJoinRefused: 4,
    });
    accounted(quality);
  });

  it("a label with no join, or a null one, gives the same records as before", async () => {
    const base = await run(keepAsKnowledge);
    const nulls = await run((u) => ({ ...keepAsKnowledge(u), joins: null }));
    expect(nulls.res.operations).toEqual(base.res.operations);
    expect(base.records.map((r) => r.content)).toEqual(
      units.map((u) => u.text)
    );
    expect(nulls.res.stats.units).toMatchObject({
      units: 6,
      joined: 0,
      joinRefused: 0,
    });
    expect(base.quality.counts).toMatchObject({
      unitsMade: 6,
      unitsJoined: 0,
      unitsJoinRefused: 0,
    });
  });

  it("counts a join the IS dropped (its join_dropped flag)", async () => {
    const { res, records, quality } = await run((u) => ({
      ...keepAsKnowledge(u),
      ...(u.n === 2 ? { flags: ["join_dropped"] } : {}),
    }));
    expect(records).toHaveLength(6);
    expect(res.stats.units).toMatchObject({ joined: 0, joinRefused: 1 });
    expect(quality.counts).toMatchObject({ unitsJoinRefused: 1 });
  });

  it("what a joined unit names is linked from the record it joined", async () => {
    // Unit 3 joins unit 1 across skipped unit 2: the body's parts are apart
    // in the note, each its own words.
    const { res, records } = await run((u) =>
      u.n === 2
        ? { n: 2, keep: false, reason: "an aside" }
        : u.n === 1
          ? { ...keepAsKnowledge(u), title: "Club meeting place" }
          : u.n === 3
            ? { ...keepAsKnowledge(u), joins: 1 }
            : u.n === 5
              ? { ...keepAsKnowledge(u), title: "Sourdough loaf" }
              : keepAsKnowledge(u)
    );
    const root = records.find((r) => r.title === "Club meeting place")!;
    const loaf = records.find((r) => r.title === "Sourdough loaf")!;
    expect(root.content).toBe(`${text(1)}\n\n${text(3)}`);
    const links = namedRecordLinks(res.operations);
    expect(links).toContainEqual({
      op: "create_relation",
      type: NAMED_RECORD_RELATION,
      sourceRef: root.ref,
      targetRef: loaf.ref,
    });
  });
});
