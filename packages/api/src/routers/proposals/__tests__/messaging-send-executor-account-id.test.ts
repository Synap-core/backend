/**
 * An approved `messaging.external.send` sends AS the provider account — the
 * connector's `externalAccountId` (`messaging_accounts.external_id`, e.g. the
 * Unipile `account_id`) — never the pod's own row id.
 *
 * The defect: the executor resolved the approver's account for the platform
 * and passed `msgAccount.id` (the `messaging_accounts` primary key, a pod
 * uuid) as `accountId`. Every connector's `sendMessage(externalAccountId, …)`
 * hands that straight to the provider (`UnipileConnector`: `account_id`), so
 * an approved LinkedIn / WhatsApp / mail send went out under an id the
 * provider does not know. The REST send door already floors on and passes
 * `externalId` (8430c6477).
 *
 * Two halves, each tried on its own:
 *  - the real executor passes the resolved account's `externalId`;
 *  - the real resolver reads `externalId` — driven against a fake that returns
 *    ONLY the columns asked for, as drizzle's `columns` selection does.
 * The connector, at-most-once claim and db writes are stubbed.
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({
  sendArgs: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    // The proposal door's one statement (`WITH … UPDATE`).
    $with: () => ({ as: () => ({}) }),
    with() {
      return this;
    },
    select: () => ({ from: () => ({ where: async () => [] }) }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  },
}));
vi.mock("../../../connectors/external-dispatch.js", () => ({
  sendExternalMessage: async (args: Record<string, unknown>) => {
    h.sendArgs.push(args);
    return { success: true };
  },
}));
vi.mock("../../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../connectors/index.js")>()),
  // A per-account connector (Unipile / Stalwart).
  getMessagingConnector: async () => ({ requiresAccount: () => true }),
}));
vi.mock("../../../services/capabilities/execute-capability.js", () => ({
  assertApprovalTargetResolves: async () => null,
}));
vi.mock("../executors/shared.js", () => ({
  reportApproved: () => undefined,
  dispatchExternalOnce: async (_id: string, send: () => Promise<unknown>) => {
    await send();
  },
}));

const { proposalExecRegistry } = await import("../execution-registry.js");
const { registerMessagingExecutors } =
  await import("../executors/messaging.js");
const { resolveMessagingAccountForPlatform } =
  await import("../apply-approval.js");
registerMessagingExecutors();

const ROW_ID = "8f0c2a4e-0000-4000-8000-00000000a001"; // messaging_accounts.id
const PROVIDER_ACCOUNT = "unipile-acct-Xy12"; // messaging_accounts.external_id

const ACCOUNT_ROW = {
  id: ROW_ID,
  userId: "owner-1",
  provider: "linkedin",
  status: "connected",
  externalId: PROVIDER_ACCOUNT,
};

describe("messaging.external.send approve executor", () => {
  it("sends as the provider account (externalId), not the pod row id", async () => {
    const exec = proposalExecRegistry.resolveExact("messaging.external.send")!;
    expect(exec).toBeDefined();
    const data = { threadId: "t-1", body: "hi", platform: "linkedin" };
    await exec.execute({
      proposal: { id: "p-1", workspaceId: null, sessionId: null, data },
      payload: data,
      userId: "owner-1",
      input: { proposalId: "p-1" },
      deps: {
        emitProposalReviewed: () => undefined,
        resolveMessagingAccountForPlatform: async () => ({
          id: ROW_ID,
          externalId: PROVIDER_ACCOUNT,
        }),
      },
    } as never);
    expect(h.sendArgs).toHaveLength(1);
    expect(h.sendArgs[0]!.accountId).toBe(PROVIDER_ACCOUNT);
    expect(h.sendArgs[0]!.accountId).not.toBe(ROW_ID);
  });
});

describe("the account the request was filed for", () => {
  it("is what the approval asks for", async () => {
    const asked: unknown[] = [];
    const data = {
      threadId: "t-1",
      body: "hi",
      platform: "linkedin",
      accountId: "acct-b",
    };
    await proposalExecRegistry
      .resolveExact("messaging.external.send")!
      .execute({
        proposal: { id: "p-2", workspaceId: null, sessionId: null, data },
        payload: data,
        userId: "owner-1",
        input: { proposalId: "p-2" },
        deps: {
          emitProposalReviewed: () => undefined,
          resolveMessagingAccountForPlatform: async (...a: unknown[]) => {
            asked.push(a);
            return { id: "row-b", externalId: "acct-b" };
          },
        },
      } as never);
    expect(asked).toEqual([["owner-1", "linkedin", "acct-b"]]);
    expect(h.sendArgs.at(-1)!.accountId).toBe("acct-b");
  });
});

describe("resolveMessagingAccountForPlatform", () => {
  /** A findFirst that returns only the selected columns of the one row. */
  function fakeDb(rows: Array<Record<string, string>> = [ACCOUNT_ROW]) {
    type Where = (
      f: Record<string, string>,
      ops: { and: unknown; eq: unknown }
    ) => (row: Record<string, string>) => boolean;
    return {
      query: {
        messagingAccounts: {
          findMany: async (q: {
            where: Where;
            columns: Record<string, boolean>;
            limit: number;
          }) => {
            const keep = q.where(
              {
                userId: "userId",
                provider: "provider",
                externalId: "externalId",
                status: "status",
              },
              {
                eq: (k: string, v: string) => (r: Record<string, string>) =>
                  r[k] === v,
                and:
                  (...all: Array<(r: Record<string, string>) => boolean>) =>
                  (r: Record<string, string>) =>
                    all.every((f) => f(r)),
              }
            );
            return rows
              .filter(keep)
              .slice(0, q.limit)
              .map((r) =>
                Object.fromEntries(Object.keys(q.columns).map((k) => [k, r[k]]))
              );
          },
        },
      },
    } as never;
  }
  const SECOND = { ...ACCOUNT_ROW, id: "row-b", externalId: "acct-b" };

  it("sends from the account the request names, never the other one", async () => {
    const acct = await resolveMessagingAccountForPlatform(
      fakeDb([ACCOUNT_ROW, SECOND]),
      "owner-1",
      "linkedin",
      "acct-b"
    );
    expect(acct).toMatchObject({ externalId: "acct-b" });
  });

  it("a named account that is gone, or another person's, is none: never a fallback", async () => {
    for (const rows of [
      [ACCOUNT_ROW],
      [ACCOUNT_ROW, { ...SECOND, userId: "someone-else" }],
    ]) {
      expect(
        await resolveMessagingAccountForPlatform(
          fakeDb(rows),
          "owner-1",
          "linkedin",
          "acct-b"
        )
      ).toBeNull();
    }
  });

  it("a disconnected account does not count: one connected is the one, a named dead one is none", async () => {
    const rows = [ACCOUNT_ROW, { ...SECOND, status: "disconnected" }];
    expect(
      await resolveMessagingAccountForPlatform(
        fakeDb(rows),
        "owner-1",
        "linkedin"
      )
    ).toMatchObject({ externalId: PROVIDER_ACCOUNT });
    expect(
      await resolveMessagingAccountForPlatform(
        fakeDb(rows),
        "owner-1",
        "linkedin",
        "acct-b"
      )
    ).toBeNull();
  });

  it("several accounts and none named: refused, not chosen", async () => {
    await expect(
      resolveMessagingAccountForPlatform(
        fakeDb([ACCOUNT_ROW, SECOND]),
        "owner-1",
        "linkedin"
      )
    ).rejects.toThrow(/several accounts/);
  });

  it("returns the provider account id the connector sends with", async () => {
    const acct = await resolveMessagingAccountForPlatform(
      fakeDb(),
      "owner-1",
      "linkedin"
    );
    expect(acct).toMatchObject({ externalId: PROVIDER_ACCOUNT });
  });
});
