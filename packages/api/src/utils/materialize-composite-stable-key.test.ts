/**
 * An imported file's STABLE key (an `import:` link the op declares,
 * `import-stable-identity.ts`) is its approval idempotency key: the same file
 * applied again links the entity it already made, never a second one. An op
 * without one keeps the per-proposal `${namespace}:${ref}` key.
 */
import { describe, it, expect, vi } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { materializeCompositeGraph } from "./materialize-composite.js";

const PROVIDER = "import:user-1:vault-a";

function door(hits: Record<string, string> = {}) {
  return {
    namespace: "user-1:proposal-2",
    provider: "import",
    lookup: vi.fn(
      async (provider: string, externalId: string) =>
        hits[`${provider}|${externalId}`] ?? null
    ),
    register: vi.fn(
      async (
        _entityId: string,
        _provider: string,
        _externalId: string,
        _link?: { url?: string | null; connectionId?: string | null }
      ) => undefined
    ),
    relationExists: vi.fn(async () => false),
  };
}

const keyed = (ref: string, path: string): CompositeProposalOperation => ({
  op: "create_entity",
  ref,
  profileSlug: "note",
  title: path,
  properties: { sourcePath: path, contentHash: "h1" },
  externalLinks: [{ provider: PROVIDER, externalId: path }],
});

describe("materializeCompositeGraph — a stable import key", () => {
  it("links the entity an earlier proposal made for the same file", async () => {
    const idempotency = door({ [`${PROVIDER}|notes/a.md`]: "entity-a" });
    const entityCaller = { create: vi.fn(async () => ({ id: "twin" })) };
    const result = await materializeCompositeGraph(
      [keyed("t1", "notes/a.md")],
      entityCaller,
      { create: vi.fn(async () => ({ id: "rel" })) },
      undefined,
      { idempotency }
    );
    expect(entityCaller.create).not.toHaveBeenCalled();
    expect(idempotency.lookup).toHaveBeenCalledWith(PROVIDER, "notes/a.md");
    // Never the per-proposal key: a second run's proposal has another id.
    expect(idempotency.lookup).not.toHaveBeenCalledWith(
      "import",
      "user-1:proposal-2:t1"
    );
    expect(result.entities.map((e) => [e.entityId, e.linked])).toEqual([
      ["entity-a", true],
    ]);
  });

  it("creates on a miss and registers the stable key once, not the per-proposal key", async () => {
    const idempotency = door();
    const entityCaller = { create: vi.fn(async () => ({ id: "new-a" })) };
    await materializeCompositeGraph(
      [keyed("t1", "notes/a.md")],
      entityCaller,
      { create: vi.fn(async () => ({ id: "rel" })) },
      undefined,
      { idempotency }
    );
    expect(entityCaller.create).toHaveBeenCalledTimes(1);
    const registered = idempotency.register.mock.calls.map(
      ([entityId, provider, externalId]) => [entityId, provider, externalId]
    );
    expect(registered).toEqual([["new-a", PROVIDER, "notes/a.md"]]);
  });

  it("an op with no stable key keeps the per-proposal key (unchanged)", async () => {
    const idempotency = door();
    const entityCaller = { create: vi.fn(async () => ({ id: "new-b" })) };
    await materializeCompositeGraph(
      [{ op: "create_entity", ref: "t1", profileSlug: "note", title: "B" }],
      entityCaller,
      { create: vi.fn(async () => ({ id: "rel" })) },
      undefined,
      { idempotency }
    );
    expect(idempotency.lookup).toHaveBeenCalledWith(
      "import",
      "user-1:proposal-2:t1"
    );
    const registered = idempotency.register.mock.calls.map(
      ([entityId, provider, externalId]) => [entityId, provider, externalId]
    );
    expect(registered).toEqual([["new-b", "import", "user-1:proposal-2:t1"]]);
  });
});
