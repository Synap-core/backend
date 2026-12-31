/**
 * `withConnectionFacts` — fixture = the live pod of 2026-09-25: two Google
 * connections (one `needs_reauth`), every lane failed `permission`, and the
 * enable request those failures offer already APPROVED.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const rowsFor = vi.hoisted(() => ({
  secrets: [] as Array<{
    id: string;
    accountHint: string | null;
    connectionState: string | null;
  }>,
  proposals: [] as Array<{ id: string; status: string }>,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    inArray: () => undefined,
    db: {
      select: (cols: Record<string, unknown>) => ({
        from: () => ({
          where: async () =>
            "accountHint" in cols
              ? rowsFor.secrets
              : "status" in cols
                ? rowsFor.proposals
                : // The requests the reader may not know of: none here.
                  [],
        }),
      }),
    },
  })
);
vi.mock("@synap/database/schema", () => ({
  ProposalStatus: {
    PENDING: "pending",
    APPROVED: "approved",
    REJECTED: "rejected",
  },
  proposals: { id: "id", status: "status" },
  secrets: { id: "id", accountHint: "a", connectionState: "c" },
}));

import { withConnectionFacts } from "./sync-status-facts.js";

const failed = (connectionId: string) => ({
  provider: "google",
  sourceName: "Google",
  workspaceId: null,
  kind: "event",
  enabled: true,
  profileSlugs: ["event"],
  openableProfileSlugs: ["event"],
  connectionId,
  phase: "failed" as const,
  error: "This capability is installed but not yet enabled.",
  failure: {
    errorClass: "permission" as const,
    enableProposalId: "req-1",
    next: {
      kind: "enable" as const,
      hint: "Enable verbs",
      url: "https://pod/open/capability/x",
    },
  },
});

beforeEach(() => {
  rowsFor.secrets = [
    { id: "a6d38626", accountHint: "8324e5aa", connectionState: null },
    {
      id: "c28bb7ba",
      accountHint: "2795fc15",
      connectionState: "needs_reauth",
    },
  ];
  rowsFor.proposals = [{ id: "req-1", status: "approved" }];
});

describe("withConnectionFacts", () => {
  it("names each row's broker connection and its dead credential", async () => {
    const [a, b] = await withConnectionFacts(
      [failed("a6d38626"), failed("c28bb7ba")],
      "owner"
    );
    expect(a).toMatchObject({
      brokerConnectionId: "8324e5aa",
      connectionState: null,
    });
    expect(b).toMatchObject({
      brokerConnectionId: "2795fc15",
      connectionState: "needs_reauth",
    });
  });

  it("an APPROVED enable request is never offered again; the failure is resolved", async () => {
    const [a] = await withConnectionFacts([failed("a6d38626")], "owner");
    expect(a!.failure).toEqual({
      errorClass: "permission",
      next: {
        kind: "enable",
        hint: "Enable verbs",
        url: "https://pod/open/capability/x",
      },
      resolved: true,
      // The fix was applied after the run failed: a retry is left.
      remedy: "temporary",
    });
  });

  it("a PENDING request stays the fix; a REJECTED one is dropped but not resolved", async () => {
    rowsFor.proposals = [{ id: "req-1", status: "pending" }];
    const [p] = await withConnectionFacts([failed("a6d38626")], "owner");
    expect(p!.failure?.enableProposalId).toBe("req-1");
    expect(p!.failure?.remedy).toBe("permission");
    rowsFor.proposals = [{ id: "req-1", status: "rejected" }];
    const [r] = await withConnectionFacts([failed("a6d38626")], "owner");
    expect(r!.failure).not.toHaveProperty("enableProposalId");
    expect(r!.failure).not.toHaveProperty("resolved");
    // Its enable link is still a door the person can open.
    expect(r!.failure?.remedy).toBe("permission");
  });

  it("a permission refusal with no door left is ours (defect 5)", async () => {
    const row = failed("a6d38626");
    const { next: _link, enableProposalId: _req, ...bare } = row.failure;
    const [a] = await withConnectionFacts([{ ...row, failure: bare }], "owner");
    expect(a!.failure).toEqual({ errorClass: "permission", remedy: "our_bug" });
  });
});

describe("a review_ready row reads its phase from the decision (defect 2)", () => {
  const waiting = (proposalId: string) => ({
    provider: "google",
    sourceName: "Google",
    workspaceId: null,
    kind: "event",
    enabled: true,
    profileSlugs: ["event"],
    openableProfileSlugs: ["event"],
    connectionId: "a6d38626",
    phase: "review_ready" as const,
    proposalId,
  });

  it("an APPROVED import is synced, and says it was approved", async () => {
    rowsFor.proposals = [{ id: "imp-1", status: "approved" }];
    const [a] = await withConnectionFacts([waiting("imp-1")], "owner");
    expect(a).toMatchObject({
      phase: "synced",
      lastImport: { proposalId: "imp-1", decision: "approved" },
    });
  });

  it("a REJECTED import is synced, and says it was declined", async () => {
    rowsFor.proposals = [{ id: "imp-1", status: "rejected" }];
    const [a] = await withConnectionFacts([waiting("imp-1")], "owner");
    expect(a).toMatchObject({
      phase: "synced",
      lastImport: { proposalId: "imp-1", decision: "declined" },
    });
  });

  it("a PENDING import still waits for review", async () => {
    rowsFor.proposals = [{ id: "imp-1", status: "pending" }];
    const [a] = await withConnectionFacts([waiting("imp-1")], "owner");
    expect(a!.phase).toBe("review_ready");
    expect(a).not.toHaveProperty("lastImport");
  });
});
