/**
 * An update of an existing record, as the review reads it (S3 run 6121331d,
 * proposal f656542e, 17 Dec 2026): the page drew "Update · Entity", a
 * properties patch as one JSON object, and two cards for one note (its fill
 * and its text). The pod's projection (`buildProposalGraph`) now names the
 * record and its kind, draws each property it sets as its own field with
 * what it holds now, and folds one record's updates into ONE card, unless
 * they are decided apart (a text filed off keeps its own "Put back").
 */
import { describe, expect, it } from "vitest";
import type { CompositeProposalData } from "@synap-core/types/proposals";
import { buildProposalGraph, type UpdateTargetResolver } from "../display.js";

const NOTE = "e20904b4-7878-400d-b02f-ad26499544f8";
const OLD_TEXT = "#Started_project\n\n3 services: clients normaux";
const NEW_TEXT = "#Started_project\n\n3 services: clients normaux et pro";

const graph = (dispositions: Record<string, unknown> = {}) =>
  ({
    operations: [
      {
        op: "update_entity",
        ref: "c0_src78-fill",
        entityId: NOTE,
        patch: {
          properties: {
            tags: ["Started_project"],
            folder: "5. Projects/Started projects/Hashguard",
          },
        },
      },
      {
        op: "update_entity",
        ref: "c0_src78~text",
        entityId: NOTE,
        patch: { properties: { content: NEW_TEXT } },
      },
    ],
    dispositions,
  }) as unknown as CompositeProposalData;

/** The record as the pod read it for this viewer, while pending. */
const resolve: UpdateTargetResolver = (kind, id) =>
  kind === "entity" && id === NOTE
    ? {
        name: "Hashguard",
        profileSlug: "note",
        values: { title: "Hashguard", properties: { content: OLD_TEXT } },
      }
    : undefined;

describe("an update of an existing record", () => {
  it("is ONE card named by the record, each property its own field, never JSON", () => {
    const updates = buildProposalGraph(
      graph(),
      undefined,
      undefined,
      resolve
    ).updates!;
    expect(updates).toHaveLength(1);
    const [card] = updates;
    expect(card).toMatchObject({
      ref: "c0_src78-fill",
      refs: ["c0_src78-fill", "c0_src78~text"],
      kind: "entity",
      profileSlug: "note",
      targetName: "Hashguard",
    });
    expect(card!.fields.map((f) => f.key)).toEqual([
      "tags",
      "folder",
      "content",
    ]);
    const content = card!.fields.find((f) => f.key === "content")!;
    expect(content).toMatchObject({
      value: NEW_TEXT,
      before: OLD_TEXT,
      beforeTruncated: false,
    });
    // Read and empty: said so (proposal d9eade6c), never left unsaid.
    expect(card!.fields.find((f) => f.key === "folder")).toMatchObject({
      beforeEmpty: true,
    });
    expect(content.beforeEmpty).toBeUndefined();
    // Nothing is said as a JSON object of the patch.
    for (const f of card!.fields) {
      expect(f.value.startsWith("{")).toBe(false);
      expect(f.key).not.toBe("properties");
    }
  });

  it("keeps a text filed off as its own card, so it is put back on its own", () => {
    const updates = buildProposalGraph(
      graph({
        "c0_src78~text": { status: "reject", reasonCode: "not_confirmed" },
      }),
      undefined,
      undefined,
      resolve
    ).updates!;
    expect(updates.map((u) => [u.ref, u.refs ?? null])).toEqual([
      ["c0_src78-fill", null],
      ["c0_src78~text", null],
    ]);
  });
});

describe("an update the pod could not read", () => {
  it("says nothing of what it held (never 'was empty' for a value not read)", () => {
    const fields = buildProposalGraph(graph(), undefined, undefined, () => ({
      name: "Hashguard",
    })).updates![0]!.fields;
    for (const f of fields) expect(f.beforeEmpty).toBeUndefined();
  });
});
