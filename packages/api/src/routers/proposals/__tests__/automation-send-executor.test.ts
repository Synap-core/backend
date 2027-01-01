/**
 * Approving an `automation.send` — a send an automation that ASKS FIRST
 * planned instead of making (filed by @synap/jobs `proposeAsksFirstSend`).
 *
 * What must hold, each tried on its own:
 *   - the automation's OWNER approves; anyone else is refused, nothing sent;
 *   - a post into a space takes a writing seat there; one to the owner's own
 *     thread does not;
 *   - a lapsed plan (past `expiresAt`) is refused, nothing sent;
 *   - AT MOST ONCE: the real `dispatchExternalOnce` claim. A second approval
 *     after it was sent sends nothing; one whose earlier attempt may have
 *     reached the far side sends nothing either;
 *   - a definite "not sent" releases the claim (approving again retries) and
 *     is RECORDED on the request through the registry's failure path.
 *
 * The send itself (`executeApprovedAsksFirstSend`) is a spy; its own suite
 * is `jobs/src/utils/__tests__/asks-first-send.execute.test.ts`. The plan is
 * read by the real `readAsksFirstSendPayload`. The db is an in-memory row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const OWNER = "owner-1";

const h = vi.hoisted(() => ({
  row: {
    status: "pending",
    expiresAt: null as Date | null,
    subjectUserId: "owner-1" as string | null,
    externalDispatchedAt: null as Date | null,
    reviewedAt: null as Date | null,
  },
  mayWriteIn: vi.fn(async (_db: unknown, _user: string, _row: unknown) => {}),
  automation: { createdBy: "owner-1" } as { createdBy: string } | null,
  tables: { automations: null as unknown },
  transitions: [] as Array<Record<string, unknown>>,
  sendMock: vi.fn(
    async (): Promise<
      | { delivered: true; result: Record<string, unknown> }
      | { delivered: false; reason: string }
    > => ({ delivered: true, result: { statusCode: 200 } })
  ),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  h.tables.automations = actual.automations;
  const select = () => {
    let table: unknown;
    const rows = () =>
      table === h.tables.automations
        ? h.automation
          ? [h.automation]
          : []
        : [{ ...h.row }];
    const chain = {
      from: (t: unknown) => {
        table = t;
        return chain;
      },
      where: () => chain,
      limit: async () => rows(),
    };
    return chain;
  };
  const update = () => ({
    set: (v: Record<string, unknown>) => ({
      where: () => {
        let done = false;
        let out: Array<{ id: string }> = [];
        const run = () => {
          if (done) return out;
          done = true;
          if ("externalDispatchedAt" in v) {
            if (v.externalDispatchedAt instanceof Date) {
              // The claim: compare-and-set on a free column.
              if (h.row.externalDispatchedAt === null) {
                h.row.externalDispatchedAt = v.externalDispatchedAt;
                out = [{ id: "p-1" }];
              }
            } else {
              h.row.externalDispatchedAt = null;
            }
          }
          return out;
        };
        return {
          returning: async () => run(),
          then: (res: (x: unknown) => unknown, rej: (e: unknown) => unknown) =>
            Promise.resolve(run()).then(res, rej),
        };
      },
    }),
  });
  return {
    ...actual,
    db: { select, update },
    transitionProposal: vi.fn(
      async (_db: unknown, t: { to: string; set: Record<string, unknown> }) => {
        h.transitions.push(t);
        h.row.status = t.to;
        return [];
      }
    ),
  };
});
vi.mock("@synap/jobs/utils/asks-first-send.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/jobs/utils/asks-first-send.js")
  >()),
  executeApprovedAsksFirstSend: h.sendMock,
}));
vi.mock("../../../utils/workspace-write-access.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/workspace-write-access.js")
  >()),
  assertWorkspaceWrite: h.mayWriteIn,
}));
vi.mock("../../../services/proposals/approved-act.js", () => ({
  runApprovedAct: async (_p: unknown, _u: unknown, run: () => unknown) => run(),
}));

const { proposalExecRegistry, dispatchProposalApproval } =
  await import("../execution-registry.js");
const { registerAutomationSendExecutors } =
  await import("../executors/automation-send.js");
registerAutomationSendExecutors();

const PLAN = {
  kind: "http",
  step: "webhook",
  method: "POST",
  url: "https://hooks.example.com/in",
  authoredUrl: "https://hooks.example.com/in",
  headers: { Authorization: "vault://secret-1" },
  authoredHeaders: { Authorization: "vault://secret-1" },
  body: "{}",
  automationId: "auto-1",
  runWorkspaceId: "ws-1",
};

const post = (destination: Record<string, unknown>) => ({
  kind: "channel_post",
  destination,
  content: "Done",
  metadata: {},
  automationId: "auto-1",
  runWorkspaceId: "ws-1",
});

const args = (userId = OWNER, plan: Record<string, unknown> = PLAN) =>
  ({
    proposal: {
      id: "p-1",
      targetType: "webhook",
      targetId: "t-1",
      proposalType: "automation.send",
      workspaceId: null,
      sessionId: null,
      projectId: null,
      agentUserId: OWNER,
      sourceMessageId: null,
      // The envelope the filing door stores: the plan under `data`.
      data: {
        targetType: "webhook",
        targetId: "t-1",
        changeType: "automation.send",
        data: plan,
        source: "automation",
      },
    },
    payload: null,
    userId,
    input: { proposalId: "p-1" },
    deps: {
      emitProposalReviewed: () => undefined,
      reportProposalOutcome: () => undefined,
    },
  }) as never;

const approve = (userId = OWNER, plan?: Record<string, unknown>) =>
  proposalExecRegistry
    .resolve("webhook/automation.send", "automation.send")!
    .execute(args(userId, plan));

beforeEach(() => {
  h.row = {
    status: "pending",
    expiresAt: new Date(Date.now() + 3_600_000),
    subjectUserId: OWNER,
    externalDispatchedAt: null,
    reviewedAt: null,
  };
  h.automation = { createdBy: OWNER };
  h.transitions = [];
  h.mayWriteIn.mockReset();
  h.mayWriteIn.mockResolvedValue(undefined);
  h.sendMock.mockClear();
  h.sendMock.mockImplementation(async () => ({
    delivered: true,
    result: { statusCode: 200 },
  }));
});

describe("approving a planned send", () => {
  it("resolves to its own executor, never the catch-all", () => {
    const exec = proposalExecRegistry.resolve(
      "webhook/automation.send",
      "automation.send"
    );
    expect(exec?.key).toBe("automation.send");
  });

  it("the owner's yes sends the stored plan once, under the owner, and marks it approved", async () => {
    await expect(approve()).resolves.toEqual({ success: true });
    expect(h.sendMock).toHaveBeenCalledTimes(1);
    expect(h.sendMock.mock.calls[0]).toEqual([
      expect.objectContaining({
        proposalId: "p-1",
        ownerId: OWNER,
        payload: expect.objectContaining({
          url: "https://hooks.example.com/in",
          headers: { Authorization: "vault://secret-1" },
        }),
      }),
    ]);
    expect(h.row.status).toBe("approved");
    expect(h.row.externalDispatchedAt).not.toBeNull();
  });

  it("a second approval after it was sent sends nothing", async () => {
    await approve();
    await expect(approve()).resolves.toMatchObject({ alreadyApproved: true });
    expect(h.sendMock).toHaveBeenCalledTimes(1);
  });

  it("an earlier attempt that may have reached the far side holds its claim: approving again sends nothing", async () => {
    h.sendMock.mockImplementationOnce(async () => {
      throw new Error("socket hang up");
    });
    await expect(approve()).rejects.toThrow(/socket hang up/);
    expect(h.row.externalDispatchedAt).not.toBeNull();
    await expect(approve()).rejects.toThrow();
    expect(h.sendMock).toHaveBeenCalledTimes(1);
  });

  it("another person, an admin included, is refused: nothing sent, no claim taken", async () => {
    await expect(approve("admin-2")).rejects.toThrow(
      /Only the person this automation runs for/
    );
    expect(h.sendMock).not.toHaveBeenCalled();
    expect(h.row.externalDispatchedAt).toBeNull();
  });

  it("a post into a space asks for a writing seat there, before any claim", async () => {
    h.mayWriteIn.mockRejectedValueOnce(new Error("no seat"));
    await expect(approve(OWNER, post({ kind: "run_channel" }))).rejects.toThrow(
      /no seat/
    );
    expect(h.mayWriteIn).toHaveBeenCalledWith(expect.anything(), OWNER, {
      workspaceId: "ws-1",
    });
    expect(h.sendMock).not.toHaveBeenCalled();
    expect(h.row.externalDispatchedAt).toBeNull();
    await approve(OWNER, post({ kind: "entity_room", entityId: "e-1" }));
    expect(h.mayWriteIn).toHaveBeenCalledTimes(2);
    expect(h.sendMock).toHaveBeenCalledTimes(1);
  });

  it.each(["personal_thread", "proactive"])(
    "a post to the owner's own %s asks for no seat",
    async (kind) => {
      await approve(OWNER, post({ kind }));
      expect(h.mayWriteIn).not.toHaveBeenCalled();
      expect(h.sendMock).toHaveBeenCalledTimes(1);
    }
  );

  it("a lapsed plan is refused, nothing sent", async () => {
    h.row.expiresAt = new Date(Date.now() - 1000);
    await expect(approve()).rejects.toThrow(/has lapsed/);
    expect(h.sendMock).not.toHaveBeenCalled();
  });

  it("an automation that is gone, or changed hands, sends nothing", async () => {
    h.automation = null;
    await expect(approve()).rejects.toThrow(/is gone/);
    h.automation = { createdBy: "someone-else" };
    await expect(approve("someone-else")).rejects.toThrow(/changed hands/);
    expect(h.sendMock).not.toHaveBeenCalled();
  });

  it("a definite not-sent releases the claim and is recorded on the request; approving again retries", async () => {
    h.sendMock.mockImplementationOnce(async () => ({
      delivered: false,
      reason: "hooks.example.com answered 401 Unauthorized",
    }));
    const recorded: Array<[string, string]> = [];
    await expect(
      dispatchProposalApproval(args(), async (id, sentence) => {
        recorded.push([id, sentence]);
      })
    ).rejects.toThrow();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]![0]).toBe("p-1");
    expect(recorded[0]![1]).toMatch(/hooks\.example\.com answered 401/);
    expect(h.row.externalDispatchedAt).toBeNull();
    await expect(approve()).resolves.toEqual({ success: true });
    expect(h.sendMock).toHaveBeenCalledTimes(2);
  });
});
