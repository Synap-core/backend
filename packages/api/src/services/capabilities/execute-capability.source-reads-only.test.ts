/**
 * A source is only ever read (`requireReadOnly`, said by `readVerbPage`): the
 * verb a mapping names is refused at the run door, before the gate and the
 * provider, unless it changes nothing: a GET, a declared read, a read builtin.
 * Driven through the real `executeCapability`; the row it loads, the gate and
 * the provider are stood in. The same write verb runs for a caller that does
 * not say it only reads.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const row = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getWorkspaceMembership: async () => ({ role: "owner" }),
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: async () => [row.current] }),
        }),
      }),
    }),
    insert: () => {
      throw new Error("no receipt store");
    },
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  },
}));
const gate = vi.fn(async () => ({ decision: "run" }));
vi.mock("./gate-capability-execution.js", () => ({
  gateCapabilityExecution: (...a: unknown[]) => gate(...(a as [])),
  CAPABILITY_RUN_PROPOSAL: {
    targetType: "capability",
    proposalType: "capability.run",
  },
}));
vi.mock("../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: async () => undefined,
}));
const provider = vi.fn(async () => ({ items: [] }));
vi.mock("./execute-provider-verb.js", () => ({
  executeProviderVerb: (...a: unknown[]) => provider(...(a as [])),
}));

const { executeCapability, verbOnlyReads } =
  await import("./execute-capability.js");

const verb = (over: Record<string, unknown>) => ({
  id: "33333333-3333-4333-8333-333333333333",
  name: "acme_list_items",
  approved: true,
  userId: "user-1",
  kind: "declarative",
  providerSpec: { method: "GET" },
  metadata: null,
  liveSource: false,
  ...over,
});
const call = (requireReadOnly?: boolean) =>
  executeCapability({
    verbId: "acme_list_items",
    parameters: {},
    workspaceId: null,
    userId: "user-1",
    observability: "mirror",
    ...(requireReadOnly ? { requireReadOnly } : {}),
  });

beforeEach(() => vi.clearAllMocks());

describe("a source's read refuses a verb that may change something", () => {
  it("a POST named by a mapping is refused before the gate, and runs for a caller that means it", async () => {
    row.current = verb({ providerSpec: { method: "POST" } });
    expect(await call(true)).toMatchObject({
      kind: "error",
      errorClass: "permission",
    });
    expect(gate).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();

    expect((await call()).kind).toBe("run");
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("a GET an older installed package never declared read-only still runs", async () => {
    // What the first Google package shipped: the method, no `readOnly`.
    row.current = verb({ metadata: null });
    expect((await call(true)).kind).toBe("run");
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("a send written as code, which declares nothing, is refused before the gate", async () => {
    row.current = verb({ kind: "code", providerSpec: null, metadata: null });
    expect(await call(true)).toMatchObject({ errorClass: "permission" });
    expect(gate).not.toHaveBeenCalled();
  });

  it("the rule: a GET or a declared read; code, a write method and a writing builtin are not", () => {
    const reads = (over: Record<string, unknown>) =>
      verbOnlyReads(verb(over) as never);
    expect(reads({})).toBe(true);
    // The shipped mail body read is code, declared read-only.
    expect(
      reads({ kind: "code", providerSpec: null, metadata: { readOnly: true } })
    ).toBe(true);
    expect(
      reads({
        providerSpec: { method: "POST" },
        metadata: { readOnly: true },
      })
    ).toBe(true);
    expect(reads({ kind: "code", providerSpec: null })).toBe(false);
    expect(reads({ providerSpec: { method: "DELETE" } })).toBe(false);
    expect(reads({ providerSpec: null })).toBe(false);
    expect(reads({ kind: "builtin", name: "entity.create" })).toBe(false);
  });
});
