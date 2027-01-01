/**
 * `import.applyImport` records the import under the caller's own session: a
 * `sessionId` in the body that is not theirs is refused before anything is
 * written, with or without a stored proposal; an owned one, or none, goes on.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a foreign id, no proposal: refused, the orchestrator never built (rules
 *    out "the import is recorded under somebody else's session");
 *  - a foreign id with a proposal: refused too (rules out "only the echoed-ops
 *    path is judged");
 *  - an owned id reaches the orchestrator as the session it records under, and
 *    no id reaches it as none (rules out "a refusal on every call").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const OWNED = "11111111-1111-4111-8111-111111111111";
const FOREIGN = "22222222-2222-4222-8222-222222222222";
const PROPOSAL = "33333333-3333-4333-8333-333333333333";

const built = vi.fn();
const applied = vi.fn();

vi.mock("./hub-protocol/_middleware/session.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireOwnedSessionHandle: async (
    _userId: string,
    _header: string | null | undefined,
    body: string | null | undefined
  ) => {
    if (!body) return undefined;
    if (body === OWNED) return body;
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "The session named on this request is not yours.",
    });
  },
}));

// The procedures' own middleware (pod access, read-only floor) reads the
// database: the router is driven through the bare procedure.
vi.mock("../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../trpc.js")>();
  return {
    ...actual,
    podProcedure: actual.t.procedure,
    workspaceProcedure: actual.t.procedure,
  };
});

vi.mock("../services/import-orchestrator.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ImportOrchestrator: class {
    constructor(ctx: unknown) {
      built(ctx);
    }
    async apply(input: unknown) {
      applied(input);
      return { applied: true };
    }
  },
}));

const { importRouter } = await import("./import.js");

const ctx = { userId: "user-1", authenticated: true } as never;
const ops = [
  { type: "create_entity", ref: "a", data: { title: "A" } },
] as unknown[];
const apply = (input: Record<string, unknown>) =>
  importRouter.createCaller(ctx).applyImport({
    source: "markdown",
    ...input,
  } as never);

beforeEach(() => vi.clearAllMocks());

describe("import.applyImport and the session it records under", () => {
  it("refuses a session that is not the caller's, before anything is built", async () => {
    await expect(
      apply({ operations: ops, sessionId: FOREIGN })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(built).not.toHaveBeenCalled();
    expect(applied).not.toHaveBeenCalled();
  });

  it("refuses it with a stored proposal too", async () => {
    await expect(
      apply({ proposalId: PROPOSAL, sessionId: FOREIGN })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(applied).not.toHaveBeenCalled();
  });

  it("control: the caller's own session is the one it records under", async () => {
    await apply({ operations: ops, sessionId: OWNED });
    expect(built).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: OWNED })
    );
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("control: no session records under none", async () => {
    await apply({ operations: ops });
    expect(built).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: null })
    );
  });
});
