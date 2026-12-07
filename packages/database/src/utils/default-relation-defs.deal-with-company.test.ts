/**
 * `deal_with_company` — the pod-wide deal -> company relation type.
 *
 * Why it exists: the CRM deal kind's `company` property creates no graph link
 * because no pod-wide deal-to-company type existed (`deal_for` is the CONTACT's:
 * one property per relation per kind). A template cannot create a pod-wide type
 * (its relationDefs are workspace-scoped), so the type lives HERE.
 *
 * Behaviours proven:
 *   1. the default exists with the agreed shape (directional, readable inverse);
 *   2. it did not replace `deal_for` (the contact's type is unchanged);
 *   3. an ALREADY-PROVISIONED pod (every other default present, rows customised
 *      by a workspace) gains exactly this one pod-wide row at boot, and no
 *      existing row is written to.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

type Row = {
  id: string;
  slug: string;
  workspaceId: string | null;
  uiHints: Record<string, unknown> | null;
};
let rows: Row[] = [];
const inserts: Array<Record<string, unknown>> = [];
const updates: Array<Record<string, unknown>> = [];

vi.mock("../client-pg.js", () => {
  const db = {
    query: {
      relationDefs: {
        findMany: async () => rows,
        findFirst: async () => undefined,
      },
    },
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        inserts.push(v);
        return { returning: async () => [{ id: "new-id", ...v }] };
      },
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            updates.push(v);
            return [{ id: "x", ...v }];
          },
        }),
      }),
    }),
  };
  return { getDb: async () => db, sql: {} };
});

const { ensureDefaultRelationDefs } =
  await import("./ensure-default-relation-defs.js");
const { DEFAULT_RELATION_DEFS } = await import("./default-relation-defs.js");

const bySlug = (slug: string) =>
  DEFAULT_RELATION_DEFS.find((d) => d.slug === slug);

beforeEach(() => {
  rows = [];
  inserts.length = 0;
  updates.length = 0;
});

describe("deal_with_company default relation def", () => {
  it("is a directional deal -> company default with a readable inverse", () => {
    const def = bySlug("deal_with_company");
    expect(def).toMatchObject({
      slug: "deal_with_company",
      displayName: "Deal With Company",
      description: "Sales deal with a company",
      isDirectional: true,
      uiHints: { category: "workflow", inverseLabel: "Has Deal" },
    });
    expect(
      DEFAULT_RELATION_DEFS.filter((d) => d.slug === "deal_with_company")
    ).toHaveLength(1);
  });

  it("leaves deal_for as the CONTACT's type", () => {
    expect(bySlug("deal_for")?.description).toBe(
      "Sales deal associated with a contact"
    );
  });

  it("reaches an already-provisioned pod at boot as ONE pod-wide row, touching no existing row", async () => {
    // A pod seeded before this type existed: every other default present, one
    // of them customised by a workspace (own label, own displayName).
    rows = DEFAULT_RELATION_DEFS.filter(
      (d) => d.slug !== "deal_with_company"
    ).map((d) => ({
      id: `base-${d.slug}`,
      slug: d.slug,
      workspaceId: null,
      uiHints: { ...d.uiHints },
    }));
    rows.push({
      id: "ws-deal-for",
      slug: "deal_for",
      workspaceId: "ws-1",
      uiHints: { category: "workflow", inverseLabel: "Our deals" },
    });

    const result = await ensureDefaultRelationDefs(null, "system");

    expect(result.status).toBe("created");
    expect(result.defsCreated).toBe(1);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      slug: "deal_with_company",
      workspaceId: null,
      isDirectional: true,
    });
    // Existing rows are never rewritten (the workspace's own label survives).
    expect(updates).toEqual([]);

    // A second boot (the row now exists) writes nothing.
    rows.push({
      id: "base-deal_with_company",
      slug: "deal_with_company",
      workspaceId: null,
      uiHints: { ...bySlug("deal_with_company")!.uiHints },
    });
    inserts.length = 0;
    const again = await ensureDefaultRelationDefs(null, "system");
    expect(again.status).toBe("skipped");
    expect(inserts).toEqual([]);
    expect(updates).toEqual([]);
  });
});
