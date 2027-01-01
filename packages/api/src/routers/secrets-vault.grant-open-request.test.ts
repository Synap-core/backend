/**
 * `secretsVault.grantAIAccess` (the desktop vault card) grants only an OPEN
 * request.
 *
 * THE DEFECT (founder, 2026-10-27). The card stayed on screen after its
 * request was rejected elsewhere, and the door checked no status: a grant on a
 * decided request would have handed the agent the secret anyway. A request
 * that is still pending, or whose approval failed, stays grantable.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "44444444-4444-4444-8444-444444444444";
const PROPOSAL = "55555555-5555-4555-8555-555555555555";
const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  proposalStatus: "pending",
  /** Whose request it is. */
  person: "11111111-1111-4111-8111-111111111111",
  inserts: [] as Array<Record<string, unknown>>,
  sets: [] as Array<Record<string, unknown>>,
  // What the status door's UPDATE matches: none = decided meanwhile.
  approvedRows: [{ id: "55555555-5555-4555-8555-555555555555" }] as unknown[],
}));

// The proof-of-presence mode (W3 slice 3) is a pod setting read from the
// database this file mocks: follow the env, as before the setting existed.
vi.mock("../services/presence/mode.js", async () =>
  (
    await import("../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // Nobody here is an agent: each id stands for itself.
    personOfOwner: async (_db: unknown, id: string) => id,
    db: {
      // The proposal door's one statement (`WITH … UPDATE`).
      $with: () => ({ as: () => ({}) }),
      with() {
        return this;
      },
      query: {
        secrets: {
          findFirst: vi.fn(async () => ({
            id: "44444444-4444-4444-8444-444444444444",
            userId: "11111111-1111-4111-8111-111111111111",
            encryptionMode: "server",
          })),
        },
        proposals: {
          findFirst: vi.fn(async () => ({
            id: "55555555-5555-4555-8555-555555555555",
            status: h.proposalStatus,
            data: { ttl: 60 },
            createdBy: "22222222-2222-4222-8222-222222222222",
            agentUserId: "22222222-2222-4222-8222-222222222222",
            workspaceId: null,
            projectId: null,
            targetId: "fal.ai:api_key",
            subjectUserId: h.person,
          })),
        },
      },
      transaction: vi.fn(async (fn: (tx: unknown) => unknown) => {
        const tx = {
          // The proposal door's one statement (`WITH … UPDATE`).
          $with: () => ({ as: () => ({}) }),
          with() {
            return this;
          },
          insert: () => ({
            values: (v: Record<string, unknown>) => {
              h.inserts.push(v);
              return { returning: async () => [{ id: "grant-1" }] };
            },
          }),
          update: () => ({
            set: (v: Record<string, unknown>) => {
              h.sets.push(v);
              return {
                where: () => ({ returning: async () => h.approvedRows }),
              };
            },
          }),
        };
        return fn(tx);
      }),
    },
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
// The read-only guard runs before every mutation; a writable pod here.
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

const { secretsVaultRouter } = await import("./secrets-vault.js");

const sessionCtx = {
  authenticated: true,
  userId: USER,
  user: { id: USER },
  session: { id: "kratos-session" },
  req: undefined,
  workspaceId: null,
} as never;

const grant = () =>
  secretsVaultRouter.createCaller(sessionCtx).grantAIAccess({
    secretId: SECRET,
    proposalId: PROPOSAL,
    scope: "permanent",
  });

beforeEach(() => {
  h.proposalStatus = "pending";
  h.person = USER;
  h.inserts.length = 0;
  h.sets.length = 0;
  h.approvedRows = [{ id: PROPOSAL }];
});

describe("grantAIAccess grants an open request only", () => {
  it("grants a pending request to the agent that asked (non-vacuity)", async () => {
    await expect(grant()).resolves.toMatchObject({ grantId: "grant-1" });
    expect(h.inserts).toEqual([
      expect.objectContaining({ grantableId: SECRET, grantedTo: AGENT }),
    ]);
  });

  it("the approval goes through the status door, attributed to the approver", async () => {
    await grant();
    expect(h.sets).toEqual([
      expect.objectContaining({ status: "approved", reviewedBy: USER }),
    ]);
    expect(h.sets[0]!.reviewedAt).toBeInstanceOf(Date);
  });

  it("a request decided between the read and the write is refused (the grant rolls back with it)", async () => {
    h.approvedRows = [];
    await expect(grant()).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("a request whose approval failed is still grantable", async () => {
    h.proposalStatus = "approval_failed";
    await expect(grant()).resolves.toMatchObject({ grantId: "grant-1" });
  });

  it.each(["rejected", "approved", "withdrawn", "expired"])(
    "a %s request is refused and nothing is granted",
    async (status) => {
      h.proposalStatus = status;
      await expect(grant()).rejects.toMatchObject({ code: "CONFLICT" });
      expect(h.inserts).toHaveLength(0);
    }
  );

  it("a request of another person answers as a missing one, and nothing is granted", async () => {
    h.person = "33333333-3333-4333-8333-333333333333";
    await expect(grant()).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Proposal not found",
    });
    expect(h.inserts).toHaveLength(0);
    expect(h.sets).toHaveLength(0);
  });
});
