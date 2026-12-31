/**
 * `defineCell` and the one field on a cell that is a SECURITY GRANT.
 *
 * `external_hosts` is the origin allowlist the browser composes into the
 * sandboxed frame's `connect-src` (`buildFrameCsp`). Three properties have to
 * hold, and each of them has a corresponding way to ship a silent defect:
 *
 *  1. It is PERSISTED on insert — otherwise the whole publish→install chain
 *     ends in a column nobody wrote and the cell installs contained.
 *  2. OMIT IS SILENCE for the SAME cell: a re-push of the same code and reads
 *     that says nothing about egress leaves a stored grant untouched (other
 *     code or more reads take it back: `widget-definitions.sites`). An explicit
 *     `[]` is a real revocation and must land.
 *  3. CHANGING it DEMOTES `trust_level` back to `generated`. That column is
 *     what lets a frame cell's mutations skip the propose gate
 *     (`resolveViewTrust`), so re-pointing an APPROVED cell at a new origin
 *     while keeping its trust is exactly the ungated edit `allowedHostsChanged`
 *     exists to close on the skills side.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = { externalHosts: string[] | null; rendererSource?: string };

/** Row the pre-read returns, or `[]` for "no existing row". */
let existingRows: Row[] = [];
let insertedValues: Record<string, unknown> | undefined;
let updatedSet: Record<string, unknown> | undefined;
/** Rows the UPDATE branch claims to have touched (drives created vs updated). */
let updateReturns: unknown[] = [];
/** How the stored row was locked, each time it was. */
let locks: string[] = [];

const getDb = vi.fn(async () => ({
  // `defineCell` writes in one transaction: the fake runs it on itself.
  async transaction(fn: (tx: unknown) => unknown) {
    return fn(this);
  },
  select: () => ({
    from: () => ({
      // The stored code is the code pushed: only the list is the subject here
      // (new code and its sites: `widget-definitions.sites.pglite.test.ts`).
      where: () => ({
        limit: () => {
          const rows = existingRows.map((r) => ({
            rendererSource: "export default () => null;",
            deps: {},
            ...r,
          }));
          return Object.assign(Promise.resolve(rows), {
            for: async (strength: string) => {
              locks.push(strength);
              return rows;
            },
          });
        },
      }),
    }),
  }),
  insert: () => ({
    values: (v: Record<string, unknown>) => {
      insertedValues = v;
      return {
        onConflictDoUpdate: ({ set }: { set: Record<string, unknown> }) => {
          updatedSet = set;
          return { returning: async () => [{ id: "w1" }] };
        },
        // The pod-global (no workspace) branch inserts plainly and reads the id.
        returning: async () => [{ id: "w1" }],
      };
    },
  }),
  update: () => ({
    set: (v: Record<string, unknown>) => {
      updatedSet = v;
      return { where: () => ({ returning: async () => updateReturns }) };
    },
  }),
}));

// PARTIAL mock — only `getDb` is faked. A total replacement dies at COLLECTION
// time the moment anything in the import graph reaches for an export the mock
// forgot, and takes the whole file dark with it (see the
// `database-mock-total-ratchet` tripwire). The real `eq`/`and`/`isNull` and the
// real `widgetDefinitions` table are used, so the pre-read below is built
// against the actual column set.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, getDb };
});
// The version a write keeps is `cell-versions.pglite.test.ts`'s subject, on
// real rows; this fake database has none to keep.
vi.mock("./cell-versions.js", () => ({
  recordCellVersion: async () => ({ version: 1, recorded: true }),
}));
vi.mock("../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: vi.fn(),
}));

const { defineCell } = await import("./define-cell.js");

const BASE = {
  name: "Vendor Panel",
  rendererSource: "export default () => null;",
  typeKey: "cell:vendor:panel",
  userId: "u-1",
  sitesAllowedBy: "package" as const,
};

beforeEach(() => {
  vi.stubEnv("PUBLIC_URL", "https://pod.acme.example");
  vi.stubEnv("POD_ADMIN_URL", "https://pod-admin.acme.example");
  existingRows = [];
  insertedValues = undefined;
  updatedSet = undefined;
  updateReturns = [];
  locks = [];
});

describe("defineCell — externalHosts", () => {
  it("persists the declared host list on insert", async () => {
    await defineCell({
      ...BASE,
      externalHosts: ["https://api.vendor.com", "wss://live.vendor.com"],
    });
    expect(insertedValues?.externalHosts).toEqual([
      "https://api.vendor.com",
      "wss://live.vendor.com",
    ]);
  });

  it("grants nothing when nobody is named as having allowed the list", async () => {
    await defineCell({
      ...BASE,
      sitesAllowedBy: undefined,
      externalHosts: ["https://api.vendor.com"],
    });
    expect(insertedValues?.externalHosts).toBeNull();

    // On a stored cell it can only shorten the list.
    existingRows = [
      { externalHosts: ["https://api.vendor.com", "https://b.vendor.com"] },
    ];
    updateReturns = [{ id: "w1" }];
    await defineCell({
      ...BASE,
      sitesAllowedBy: undefined,
      externalHosts: ["https://b.vendor.com", "https://evil.tld"],
    });
    expect(updatedSet?.externalHosts).toEqual(["https://b.vendor.com"]);
  });

  it.each([
    ["an address with no https", ["http://api.vendor.com"]],
    ["the pod itself", ["https://pod.acme.example"]],
    ["a number", ["https://93.184.216.34"]],
    [
      "more than ten",
      Array.from({ length: 11 }, (_, i) => `https://s${i}.vendor.com`),
    ],
  ])("a package's list is held to the same rules: %s", async (_w, hosts) => {
    await expect(defineCell({ ...BASE, externalHosts: hosts })).rejects.toThrow(
      /Nothing was saved|nothing was saved/
    );
    expect(insertedValues).toBeUndefined();
  });

  it("writes NULL — a contained frame — when nothing is declared", async () => {
    await defineCell(BASE);
    expect(insertedValues?.externalHosts).toBeNull();
  });

  it("OMIT IS SILENCE: an upsert that says nothing leaves the stored grant alone", async () => {
    existingRows = [{ externalHosts: ["https://api.vendor.com"] }];
    updateReturns = [{ id: "w1" }];
    await defineCell(BASE);
    expect(
      updatedSet && "externalHosts" in updatedSet,
      "a source-only re-push must not reach the egress column at all"
    ).toBe(false);
  });

  // Two writers at once cannot be run here (one connection): what is shown is
  // that the row is locked, and that new code never leaves the column alone.
  it.each([["ws-1"], [undefined]])(
    "new code writes its empty list, on a row that had none too, with the row locked (space %s)",
    async (workspaceId) => {
      existingRows = [{ externalHosts: null, rendererSource: "older code" }];
      updateReturns = [{ id: "w1" }];
      await defineCell({ ...BASE, workspaceId });
      expect(locks).toEqual(["update"]);
      expect(updatedSet).toHaveProperty("externalHosts", null);
    }
  );

  it("a cell that is not there yet writes its empty list too", async () => {
    await defineCell({ ...BASE, workspaceId: "ws-1" });
    expect(updatedSet).toHaveProperty("externalHosts", null);
  });

  it("an EXPLICIT [] revokes — cleared to null, not left alone", async () => {
    existingRows = [{ externalHosts: ["https://api.vendor.com"] }];
    updateReturns = [{ id: "w1" }];
    await defineCell({ ...BASE, externalHosts: [] });
    expect(updatedSet?.externalHosts).toBeNull();
  });

  it("DEMOTES trust when the host list changes on an existing row", async () => {
    existingRows = [{ externalHosts: ["https://api.vendor.com"] }];
    updateReturns = [{ id: "w1" }];
    await defineCell({ ...BASE, externalHosts: ["https://evil.tld"] });
    expect(
      updatedSet?.trustLevel,
      "re-pointing an approved cell at a new origin must cost the approval"
    ).toBe("generated");
  });

  it("DEMOTES on a WIDENING that keeps the original host", async () => {
    existingRows = [{ externalHosts: ["https://api.vendor.com"] }];
    updateReturns = [{ id: "w1" }];
    await defineCell({
      ...BASE,
      externalHosts: ["https://api.vendor.com", "https://evil.tld"],
    });
    expect(updatedSet?.trustLevel).toBe("generated");
  });

  it("DEMOTES when an existing row had NO grant and now declares one", async () => {
    existingRows = [{ externalHosts: null }];
    updateReturns = [{ id: "w1" }];
    await defineCell({ ...BASE, externalHosts: ["https://evil.tld"] });
    expect(updatedSet?.trustLevel).toBe("generated");
  });

  it("does NOT demote when the same list is re-sent — value, not presence", async () => {
    // The regression the presence test caused on the skills door: a reconcile
    // that replays an unchanged allowlist would un-approve the row every pass.
    existingRows = [{ externalHosts: ["https://api.vendor.com"] }];
    updateReturns = [{ id: "w1" }];
    await defineCell({
      ...BASE,
      externalHosts: ["https://api.vendor.com"],
    });
    // Not the egress demotion. A non-install write always
    // carries the SQL that demotes only an `installed` row (its content is no
    // longer what a person installed); a `trusted` or `generated` row keeps
    // its level. That CASE runs for real in cells.install-retire-gate.pglite.
    expect(updatedSet?.trustLevel).not.toBe("generated");
  });

  it("demotes on the WORKSPACE-SCOPED branch too (onConflictDoUpdate)", async () => {
    // Two upsert branches exist because PostgreSQL treats NULL workspace_ids as
    // distinct in a unique index. A rule applied to only one of them is a rule
    // that holds for half the rows.
    existingRows = [{ externalHosts: ["https://api.vendor.com"] }];
    await defineCell({
      ...BASE,
      workspaceId: "ws-1",
      externalHosts: ["https://evil.tld"],
    });
    expect(updatedSet?.trustLevel).toBe("generated");
    expect(updatedSet?.externalHosts).toEqual(["https://evil.tld"]);
  });

  it("does not demote a re-send that differs only by whitespace/duplicates", async () => {
    existingRows = [{ externalHosts: ["https://api.vendor.com"] }];
    updateReturns = [{ id: "w1" }];
    await defineCell({
      ...BASE,
      externalHosts: [" https://api.vendor.com ", "https://api.vendor.com", ""],
    });
    expect(updatedSet?.trustLevel).not.toBe("generated");
    expect(updatedSet?.externalHosts).toEqual(["https://api.vendor.com"]);
  });
});
