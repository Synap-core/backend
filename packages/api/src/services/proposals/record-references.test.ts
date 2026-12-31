import { describe, it, expect } from "vitest";
import { COMPOSITE_OPERATION_KINDS } from "@synap-core/types/proposals";
import { buildImportGraphProposalData } from "../import/structuring.js";
import {
  changesHiddenRecord,
  partsNotShown,
  POINTS_AT_HIDDEN,
  UNOPENABLE_RECORD,
  REVIEW_WORDS_LEFT_OUT,
  withoutHiddenRecords,
  withoutReviewWords,
} from "./record-references.js";

const X = "0b8ce5a4-93ab-4c52-a153-ae06ece2c54e";
const hidden = new Set([X]);
const appliesUnshown = (data: unknown, ids: ReadonlySet<string>) =>
  changesHiddenRecord(data, ids) || partsNotShown(data, ids).length > 0;

describe("a request that points at a hidden record", () => {
  it("leaves that record unnamed, and nothing else", () => {
    const out = withoutHiddenRecords(
      {
        summary: "Marie owes them 40k",
        reasoning: "Marie said so",
        failure: { message: "Marie Dupont was not found" },
        targetName: "Marie Dupont",
        targetId: X,
        duplicateCheck: { candidates: [{ id: X, title: "Old name" }] },
        materialized: { byOp: { made: { op: "create_entity", entityId: X } } },
        operations: [
          {
            op: "create_entity",
            ref: "a",
            title: "Call Acme",
            properties: { n: 1, about: "Acme" },
          },
          {
            op: "create_entity",
            ref: "made",
            title: "Once mine",
            properties: { n: 1 },
          },
          {
            op: "create_entity",
            ref: "b",
            existingEntityId: X,
            title: "Old name",
          },
          { op: "create_session", ref: "s", goal: "Reply", subjectEntityId: X },
          {
            op: "update_entity",
            ref: "u",
            entityId: X,
            patch: { title: "New" },
          },
        ],
      },
      hidden
    );
    expect(out).toEqual({
      summary: POINTS_AT_HIDDEN,
      targetId: X,
      duplicateCheck: { candidates: [{ id: X, title: UNOPENABLE_RECORD }] },
      materialized: { byOp: { made: { op: "create_entity", entityId: X } } },
      operations: [
        {
          op: "create_entity",
          ref: "a",
          // Shown as it will be made.
          title: "Call Acme",
          properties: { n: 1, about: "Acme" },
        },
        { op: "create_entity", ref: "made", title: UNOPENABLE_RECORD },
        {
          op: "create_entity",
          ref: "b",
          existingEntityId: X,
          title: UNOPENABLE_RECORD,
        },
        { op: "create_session", ref: "s", goal: "Reply", subjectEntityId: X },
        {
          op: "update_entity",
          ref: "u",
          entityId: X,
          title: UNOPENABLE_RECORD,
          patch: {},
        },
      ],
    });
  });

  it("keeps the title of a new thing that merely has the same one", () => {
    const set = {
      targetName: "Acme",
      summary: "Acme, linked to Acme",
      operations: [
        { op: "create_entity", ref: "n", title: "Acme" },
        { op: "create_entity", ref: "x", title: "Acme", existingEntityId: X },
      ],
    };
    const out = withoutHiddenRecords(set, hidden);
    expect(out.targetName).toBe("Acme");
    expect(out.operations.map((o) => o.title)).toEqual([
      "Acme",
      UNOPENABLE_RECORD,
    ]);
    expect(out.summary).toBe(POINTS_AT_HIDDEN);
    // With no new thing of that title, the name can only be the record's.
    expect(
      withoutHiddenRecords(
        { targetName: "Acme", operations: [set.operations[1]] },
        hidden
      ).targetName
    ).toBeUndefined();
  });

  it("shows one new record as it will be made, and leaves the twin unnamed", () => {
    const out = withoutHiddenRecords(
      {
        targetName: "Call Acme",
        summary: "Acme asked",
        data: { title: "Call Acme", description: "About Acme", parentId: X },
        duplicateCheck: { candidates: [{ id: X, title: "Acme" }] },
      },
      hidden
    );
    expect(out).toEqual({
      targetName: "Call Acme",
      summary: POINTS_AT_HIDDEN,
      data: { title: "Call Acme", description: "About Acme", parentId: X },
      duplicateCheck: { candidates: [{ id: X, title: UNOPENABLE_RECORD }] },
    });
  });

  it("says that a reviewer wrote something, never what", () => {
    const by = { kind: "approval", by: "u1", at: "2026-12-25T07:00:00.000Z" };
    expect(
      withoutReviewWords({
        id: "p",
        comments: [{ ...by, text: "They owe us 40k" }],
        rejectionReason: "They owe us 40k",
      })
    ).toEqual({
      comments: [{ ...by, text: REVIEW_WORDS_LEFT_OUT }],
      rejectionReason: REVIEW_WORDS_LEFT_OUT,
    });
    // Nothing written stays nothing written, and no column is made up.
    expect(withoutReviewWords({ comments: [], rejectionReason: null })).toEqual(
      {
        comments: [],
        rejectionReason: null,
      }
    );
    expect(withoutReviewWords({ id: "p" })).toEqual({});
    // An odd old row that holds no list shows none of its words.
    expect(withoutReviewWords({ comments: "They owe us 40k" })).toEqual({
      comments: [],
    });
  });

  it("keeps the choices already made per item, without the words", () => {
    const out = withoutHiddenRecords(
      {
        operations: [
          { op: "create_entity", ref: "a", title: "One" },
          { op: "create_entity", ref: "b", title: "Two" },
          { op: "create_entity", ref: "x", title: "Old", existingEntityId: X },
        ],
        dispositions: {
          a: { status: "reject", reasonCode: "not_confirmed", reason: "Acme" },
          b: { status: "edit", edits: { title: "Two, edited" } },
          x: { status: "edit", edits: { title: "New name" } },
        },
      },
      hidden
    );
    expect(out.dispositions).toEqual({
      a: { status: "reject", reasonCode: "not_confirmed" },
      b: { status: "edit", edits: { title: "Two, edited" } },
      x: { status: "edit" },
    });
  });
});

/**
 * THE RULE: what an approval applies, this reader was shown, or they may not
 * decide. Derived: every kind of operation there is, every part a request is
 * known to store, and one part nobody listed, each put beside a hidden record.
 * What is applied is said HERE, not taken from the code under test.
 */
describe("what an approval applies was shown, or it is not theirs to decide", () => {
  /** Read by a person only: no approval replays them. */
  const WORDS = [
    "summary",
    "reasoning",
    "targetName",
    "quality",
    "homes",
    "corpusMap",
    "identities",
    "reimport",
    "changedBy",
    "contentRef",
    "proposalProvenance",
    "failure",
    "duplicateCheck",
    "requiredLinks",
    "vaultStructure",
  ];
  const applied = (data: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (WORDS.includes(key)) continue;
      if (key === "operations")
        out[key] = (value as Array<Record<string, unknown>>).map((op) =>
          // A line that names an existing record creates nothing; what it
          // writes on the record is a role or an outside link.
          op.op === "create_entity" && op.existingEntityId
            ? {
                op: op.op,
                ref: op.ref,
                existingEntityId: op.existingEntityId,
                facets: op.facets,
                externalLinks: op.externalLinks,
              }
            : op
        );
      else if (key === "dispositions")
        out[key] = Object.entries(
          value as Record<string, Record<string, unknown>>
        ).map(([ref, { reason: _words, ...choice }]) => [ref, choice]);
      else out[key] = value;
    }
    return JSON.parse(JSON.stringify(out));
  };
  const said = { title: "T", content: "C", patch: { title: "P" }, goal: "G" };
  const note = { op: "create_entity", ref: "n", title: "Call Acme" };
  const link = {
    op: "create_entity",
    ref: "x",
    title: "Acme",
    existingEntityId: X,
  };
  const set = (...operations: object[]) => ({ operations });

  const requests: Array<[string, Record<string, unknown>]> = [
    ...COMPOSITE_OPERATION_KINDS.flatMap((op) =>
      [
        "entityId",
        "existingEntityId",
        "subjectEntityId",
        "toEntityId",
        "targetRef",
        "sourceRef",
      ].map((points): [string, Record<string, unknown>] => [
        `${op} by ${points}`,
        set(note, { op, ref: "o", ...said, [points]: X }),
      ])
    ),
    [
      "a role put on it",
      set(note, { ...link, facets: [{ profileSlug: "r" }] }),
    ],
    ["a link to its source", set(note, { ...link, externalLinks: [{}] })],
    ...(
      [
        ["bindings", [{ entityRef: "x", channelId: "c" }]],
        ["bindings", [{ entityRef: "n", channelId: "c" }]],
        ["dispositions", { n: { status: "reject", reason: "w" } }],
        ["dispositions", { n: { status: "edit", edits: { title: "N" } } }],
        ["dispositions", { x: { status: "edit", edits: { title: "N" } } }],
        ["proposedIdentityResolutionByRef", { n: { verb: "separate" } }],
        ["sourceDocumentIds", ["d"]],
        ["materialized", { byOp: { n: { op: "create_entity", entityId: X } } }],
        ["aPartNobodyListed", { anything: 1 }],
        ...WORDS.map((key): [string, unknown] => [key, "Acme owes 40k"]),
      ] as Array<[string, unknown]>
    ).map(([key, value]): [string, Record<string, unknown>] => [
      `a set with ${key} ${JSON.stringify(value)}`,
      { ...set(note, link), [key]: value },
    ]),
    ["one new record", { data: { title: "Call Acme", parentId: X } }],
    ["an old one, flat", { profileSlug: "note", title: "N", parentId: X }],
    ["an old one, only a title", { title: "N", parentId: X }],
  ];

  it.each(requests)("%s", (_name, data) => {
    const shown = withoutHiddenRecords(data, hidden);
    const same =
      JSON.stringify(applied(shown)) === JSON.stringify(applied(data));
    // Applied receipts are read, never replayed as they are stored.
    if (!appliesUnshown(data, hidden)) expect(same).toBe(true);
    expect(JSON.stringify(shown)).not.toContain("40k");
  });

  /**
   * As the PRODUCERS write them: an ordinary request that only points at a
   * hidden record must stay decidable, whatever its producer stores beside
   * the operations. The rows above are made up here, one part at a time; they
   * could not see that the gate stores `data` beside `operations`.
   */
  const operations = [note, link] as never;
  /** `Required`: a new part of an import does not compile until it is here. */
  const everyImportPart: Required<
    Parameters<typeof buildImportGraphProposalData>[0]
  > = {
    operations,
    source: "browser",
    sourceId: "s",
    inputKey: "k",
    sourceRootId: "r",
    workspaceId: "w",
    projectId: "p",
    idempotencyNamespace: "n",
    contentRef: { storageKey: "k" },
    reasoning: "w",
    quality: { text: "w" },
    homes: [{ name: "w" }],
    corpusMap: { text: "w" },
    sourceDocumentIds: ["d"],
    identities: { n: { text: "w" } },
    reimport: { missing: ["w"] },
    proposedIdentityResolutionByRef: { n: { verb: "separate" } },
    vaultStructure: { projects: [{ name: "Made" }] },
    changedBy: { n: { rule: "w" } },
    dispositions: { n: { status: "reject", reasonCode: "not_confirmed" } },
    leftOut: { noteRefByFile: new Map() },
  };
  it.each<[string, Record<string, unknown>]>([
    ["an import", buildImportGraphProposalData(everyImportPart)],
    [
      "a connection's import",
      {
        ...buildImportGraphProposalData(everyImportPart),
        connectionSync: { connectionId: "c", kinds: ["note"] },
      },
    ],
    [
      "a playbook's app",
      {
        operations,
        source: "agent",
        graphSource: "playbook_app",
        playbookId: "p",
        idempotencyKey: "k",
        reasoning: "w",
      },
    ],
    [
      "a pathway's new plan",
      { replanOf: "t", replanFor: ["s"], operations, source: "agent" },
    ],
  ])("%s, as it is stored, can be decided", (_name, data) => {
    expect(appliesUnshown(data, hidden)).toBe(false);
  });

  it("the copy the gate keeps of its call is judged by the same rules", () => {
    const gate = (call: object) => ({
      operations,
      data: { operations, source: "capture", ...call },
    });
    const file = { documentId: "d", storageKey: "k", filename: "a.pdf" };
    const plain = gate({ sourceFile: file, reasoning: "Acme owes 40k" });
    expect(appliesUnshown(plain, hidden)).toBe(false);
    expect(withoutHiddenRecords(plain, hidden).data).toEqual({
      source: "capture",
      sourceFile: file,
    });
    expect(appliesUnshown(gate({ aPartNobodyListed: 1 }), hidden)).toBe(true);
  });

  it("after the yes, says which parts were not made, without the stored reason", () => {
    const skipped = { key: "l0>c1", op: "create_relation", opIndex: 22 };
    const out = withoutHiddenRecords(
      {
        ...set(note, link),
        landed: [{ kind: "entity", id: "e" }],
        materialized: {
          entityIds: ["e"],
          skipped: [{ ...skipped, title: "Acme", reason: "Acme owes 40k" }],
          receipt: [{ key: "n", state: "landed", reason: "Acme stayed" }],
        },
      },
      hidden
    );
    expect(out.landed).toEqual([{ kind: "entity", id: "e" }]);
    expect(out.materialized).toEqual({
      entityIds: ["e"],
      skipped: [{ ...skipped, reason: "This part was not made." }],
      receipt: [{ key: "n", state: "landed" }],
    });
  });

  it("tells a change to the record from a part nobody listed", () => {
    const change = set(note, { ...link, facets: [{ profileSlug: "r" }] });
    expect(changesHiddenRecord(change, hidden)).toBe(true);
    expect(partsNotShown(change, hidden)).toEqual([]);
    const part = { ...set(note, link), aPartNobodyListed: "Acme owes 40k" };
    expect(changesHiddenRecord(part, hidden)).toBe(false);
    // Its name, never what it holds.
    expect(partsNotShown(part, hidden)).toEqual(["aPartNobodyListed"]);
  });

  it("asks for somebody else only when something was left out", () => {
    const theirs = requests.filter(([, d]) => !appliesUnshown(d, hidden));
    const names = theirs.map(([name]) => name);
    for (const name of [
      "create_entity by existingEntityId",
      "create_relation by targetRef",
      "create_session by subjectEntityId",
      "one new record",
      'a set with dispositions {"n":{"status":"edit","edits":{"title":"N"}}}',
    ])
      expect(names).toContain(name);
    for (const name of [
      "update_entity by entityId",
      "create_document by entityId",
      "a role put on it",
      "a link to its source",
      "an old one, flat",
      "an old one, only a title",
      'a set with aPartNobodyListed {"anything":1}',
    ])
      expect(names).not.toContain(name);
  });
});
