/**
 * An op's declared `externalLinks` are registered through the caller's link
 * door (`options.idempotency.register`) on EVERY resolution path — created,
 * pinned existing, strong-signal deduped — carrying the source-app url and the
 * producing connection. This is what lets an APPROVED connection-sync import
 * land with its provider links immediately (no later sync adoption needed).
 */
import { describe, it, expect, vi } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { materializeCompositeGraph } from "./materialize-composite.js";

const LINK = {
  provider: "google",
  externalId: "ev1",
  url: "https://www.google.com/calendar/event?eid=ZXYx",
  connectionId: "conn-1",
};

function door() {
  return {
    namespace: "u1:prop-1",
    provider: "import",
    lookup: vi.fn(async () => null),
    register: vi.fn(async () => undefined),
    relationExists: vi.fn(async () => false),
  };
}

const relationCaller = { create: vi.fn(async () => ({ id: "rel" })) };

describe("materializeCompositeGraph — declared externalLinks", () => {
  it("registers the link on a CREATED entity, with url + connection, beside the op key", async () => {
    const idempotency = door();
    const entityCaller = { create: vi.fn(async () => ({ id: "new-ev1" })) };
    const ops: CompositeProposalOperation[] = [
      {
        op: "create_entity",
        ref: "event:ev1",
        profileSlug: "event",
        title: "Acme sync",
        externalLinks: [LINK],
      },
    ];

    await materializeCompositeGraph(
      ops,
      entityCaller,
      relationCaller,
      undefined,
      { idempotency }
    );

    expect(idempotency.register).toHaveBeenCalledWith(
      "new-ev1",
      "google",
      "ev1",
      {
        url: LINK.url,
        connectionId: "conn-1",
      }
    );
    // The op-keyed retry key is still registered (unchanged behaviour).
    expect(idempotency.register).toHaveBeenCalledWith(
      "new-ev1",
      "import",
      "u1:prop-1:event:ev1"
    );
  });

  it("registers the link on a PINNED existing entity (existingEntityId)", async () => {
    const idempotency = door();
    const entityCaller = { create: vi.fn() };
    const ops: CompositeProposalOperation[] = [
      {
        op: "create_entity",
        ref: "person:jelle@acme-corp.io",
        profileSlug: "person",
        title: "Jelle",
        existingEntityId: "existing-person",
        externalLinks: [
          {
            provider: "email",
            externalId: "jelle@acme-corp.io",
            url: null,
            connectionId: "conn-1",
          },
        ],
      },
    ];

    await materializeCompositeGraph(
      ops,
      entityCaller,
      relationCaller,
      undefined,
      { idempotency }
    );

    expect(entityCaller.create).not.toHaveBeenCalled();
    expect(idempotency.register).toHaveBeenCalledWith(
      "existing-person",
      "email",
      "jelle@acme-corp.io",
      {
        url: null,
        connectionId: "conn-1",
      }
    );
  });

  it("registers the link on a strong-signal DEDUPED entity", async () => {
    const idempotency = door();
    const entityCaller = {
      create: vi.fn(async () => ({ id: "matched-person", deduplicated: true })),
    };
    const ops: CompositeProposalOperation[] = [
      {
        op: "create_entity",
        ref: "contact:people/c1",
        profileSlug: "person",
        title: "Jelle",
        externalLinks: [
          {
            provider: "google",
            externalId: "people/c1",
            connectionId: "conn-1",
          },
        ],
      },
    ];

    await materializeCompositeGraph(
      ops,
      entityCaller,
      relationCaller,
      undefined,
      { idempotency }
    );

    expect(idempotency.register).toHaveBeenCalledWith(
      "matched-person",
      "google",
      "people/c1",
      {
        url: null,
        connectionId: "conn-1",
      }
    );
  });

  it("an op without a link door does not throw (links cannot be registered; logged)", async () => {
    const entityCaller = { create: vi.fn(async () => ({ id: "new-ev1" })) };
    const ops: CompositeProposalOperation[] = [
      {
        op: "create_entity",
        ref: "event:ev1",
        profileSlug: "event",
        title: "Acme sync",
        externalLinks: [LINK],
      },
    ];
    await expect(
      materializeCompositeGraph(ops, entityCaller, relationCaller)
    ).resolves.toMatchObject({ created: 1 });
  });
});

describe("materializeCompositeGraph — a personal connection's rule on a retry and on edges", () => {
  const ops: CompositeProposalOperation[] = [
    {
      op: "create_entity",
      ref: "event:ev1",
      profileSlug: "event",
      title: "Acme sync",
      externalLinks: [LINK],
    },
    {
      op: "create_entity",
      ref: "person:jelle",
      profileSlug: "person",
      title: "Jelle",
      existingEntityId: "11111111-1111-4111-8111-111111111111",
    },
    {
      op: "create_relation",
      sourceRef: "event:ev1",
      targetRef: "person:jelle",
      type: "attended_by",
    },
  ];
  /** `held`: records the guard holds when asked; `edgeHeld`: the ones an edge may not touch. */
  const rule = (held: string[], edgeHeld: string[] = []) => ({
    guardFor: () => async (id: string) =>
      held.includes(id) ? ("held" as const) : ("own" as const),
    held: vi.fn(async () => undefined),
    edgeEnds: vi.fn(
      async (ends: { ref: string; id: string }[]) =>
        new Set(ends.map((e) => e.id).filter((id) => edgeHeld.includes(id)))
    ),
  });

  it("a record the first attempt made and others read since is left alone by the retry", async () => {
    const idempotency = door();
    idempotency.lookup.mockResolvedValue("made-by-first-attempt" as never);
    const entityCaller = { create: vi.fn() };
    const matchRule = rule(["made-by-first-attempt"]);
    await materializeCompositeGraph(
      ops.slice(0, 1),
      entityCaller,
      relationCaller,
      undefined,
      { idempotency, matchRule }
    );
    expect(matchRule.held).toHaveBeenCalledWith(
      expect.anything(),
      "event:ev1",
      "made-by-first-attempt"
    );
    expect(idempotency.register).not.toHaveBeenCalledWith(
      "made-by-first-attempt",
      "google",
      "ev1",
      expect.anything()
    );
    expect(entityCaller.create).not.toHaveBeenCalled();
  });

  it("an edge to a record others read is not written, and is no failure", async () => {
    const entityCaller = { create: vi.fn(async () => ({ id: "new-ev1" })) };
    const create = vi.fn(async () => ({ id: "rel" }));
    // Asked once at the pin (the owner's alone), a colleague shares it before the edges.
    const matchRule = rule([], ["11111111-1111-4111-8111-111111111111"]);
    const out = await materializeCompositeGraph(
      ops,
      entityCaller,
      { create },
      undefined,
      { idempotency: door(), matchRule }
    );
    expect(create).not.toHaveBeenCalled();
    expect(out.relationsFailed).toEqual([]);
  });

  it("an edge to a record left out at approval is skipped with its reason, not failed", async () => {
    const entityCaller = { create: vi.fn(async () => ({ id: "new-ev1" })) };
    const create = vi.fn(async () => ({ id: "rel" }));
    // The pinned record is asked at the pin and is read by others by then.
    const matchRule = rule(["11111111-1111-4111-8111-111111111111"]);
    const out = await materializeCompositeGraph(
      ops,
      entityCaller,
      { create },
      undefined,
      { idempotency: door(), matchRule }
    );
    expect(create).not.toHaveBeenCalled();
    expect(out.relationsFailed).toEqual([]);
    expect(out.opNotes).toContainEqual(
      expect.objectContaining({
        opIndex: 2,
        outcome: "skipped",
        reason: expect.stringContaining("yours to change"),
      })
    );
  });

  it("a change to a record others read is left out at approval, with the edge to it, and the owner's own record is still changed", async () => {
    const HELD = "33333333-3333-4333-8333-333333333333";
    const OWN = "44444444-4444-4444-8444-444444444444";
    const apply = vi.fn(async () => ({ before: {}, after: {} }));
    const create = vi.fn(async () => ({ id: "rel" }));
    const matchRule = rule([HELD]);
    const out = await materializeCompositeGraph(
      [
        {
          op: "update_entity",
          ref: "u-held",
          entityId: HELD,
          patch: { title: "x" },
        },
        {
          op: "update_entity",
          ref: "u-own",
          entityId: OWN,
          patch: { title: "y" },
        },
        {
          op: "create_relation",
          sourceRef: "u-held",
          targetRef: "u-own",
          type: "related_to",
        },
      ],
      { create: vi.fn() },
      { create },
      undefined,
      { idempotency: door(), matchRule, updateCaller: { apply } as never }
    );
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: OWN })
    );
    expect(create).not.toHaveBeenCalled();
    expect(out.relationsFailed).toEqual([]);
    expect(out.opNotes).toContainEqual(
      expect.objectContaining({ opIndex: 0, outcome: "skipped" })
    );
  });

  it("the same graph with every end the owner's alone writes its edge", async () => {
    const entityCaller = { create: vi.fn(async () => ({ id: "new-ev1" })) };
    const create = vi.fn(async () => ({ id: "rel" }));
    await materializeCompositeGraph(ops, entityCaller, { create }, undefined, {
      idempotency: door(),
      matchRule: rule([]),
    });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
