import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * THE RUN SEAM of the one door for outside media (design a16285af): a verb
 * that DECLARES `metadata.media` has the media its delivered run handed back
 * held as pod files, inside the REAL `runResolvedSkill`, before the
 * write-back, for both doors (a direct run and an approved proposal).
 *
 * Driven from a real skill row's metadata through the real parser
 * (`declaredMediaOutput` → `parseDeclaredMediaOutput`) and the real result
 * reader (`readCapabilityMediaOut`); only the door itself
 * (`holdExternalMedia`) and the database are stubbed. The door's own
 * behaviour is `hold-external-media.pglite.test.ts`.
 *
 * UNRUN on the authoring machine. Revert reasoning, per row: delete the seam
 * block in `runResolvedSkill` and "a declared verb" goes red (no
 * `heldMedia`, the door never called); call the seam outside the
 * `outcomeDidTheWork` branch and "a proposed envelope" goes red (the door is
 * called for a run that did not happen); drop the try/catch inside
 * `holdDeclaredRunMedia` (run-media.ts: the ONLY guard; the seam has no
 * outer `.catch`) and the door-failure row goes red (the run becomes an
 * exception); read `result.media` instead of the declared `from` and the
 * `from` row goes red; drop the unlinkable-link report and the "not an
 * entity id" row goes red (a GIVEN parameter that is no entity id is a failed
 * link, never silence); an OMITTED parameter is not a failure (the "OMITTED"
 * row goes red if the old rule returns).
 *
 * NOT covered: the door module failing to LOAD (the lazy import sits inside
 * the same try, so it takes the door-failure path by construction; a module
 * that throws at import is not simulated here).
 */

const h = vi.hoisted(() => ({
  hold: vi.fn(),
}));

vi.mock("./execute-provider-verb.js", () => ({
  executeProviderVerb: vi.fn(async () => ({ ran: "provider" })),
}));
vi.mock("../skills/run-skill.js", () => ({
  runSkill: vi.fn(async () => ({ success: true, result: { ran: "is" } })),
}));
vi.mock("@synap/database", async (importActual) => {
  const actual = await importActual<typeof import("@synap/database")>();
  return {
    ...actual,
    getWorkspaceMembership: vi.fn(),
    db: {
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    },
  };
});
vi.mock("../media-copy/hold-external-media.js", () => ({
  holdExternalMedia: h.hold,
}));

import {
  runResolvedSkill,
  type ResolvedSkillRow,
} from "./execute-capability.js";
import { BUILTIN_VERBS } from "./builtin-verbs.js";

const POST = "6f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f";
const ctx = {
  userId: "u1",
  workspaceId: "ws-1",
  agentUserId: "agent-1",
  sessionId: "session-1",
};

/** A real catalog-shaped declaration, as the applier installs it. */
const DECLARED = {
  media: {
    kinds: ["image"],
    hosts: ["*.fal.media"],
    role: "generated",
    linkTo: { entityParam: "postId" },
  },
};

function row(metadata: unknown): ResolvedSkillRow {
  return {
    id: "s1",
    name: "fal_generate_image",
    kind: "builtin",
    providerSpec: null,
    metadata,
    parameters: null,
    executionMode: "sync",
    intent: null,
    inputMap: null,
    liveSource: false,
  };
}

const HELD = {
  items: [
    {
      index: 0,
      status: "held",
      fileEntityId: "file-1",
      documentId: "doc-1",
      links: [],
    },
  ],
  held: 1,
  reused: 0,
  proposed: 0,
  failed: 0,
};

beforeEach(() => {
  h.hold.mockReset();
  for (const k of Object.keys(BUILTIN_VERBS)) delete BUILTIN_VERBS[k];
});

describe("runResolvedSkill holds a verb's declared media", () => {
  it("a declared verb: the door gets each URL with the declaration's policy and link; the report rides the result", async () => {
    h.hold.mockResolvedValue(HELD);
    BUILTIN_VERBS["fal_generate_image"] = vi.fn(async () => ({
      media: ["https://v3.fal.media/files/a.png"],
      imageUrls: ["https://v3.fal.media/files/a.png"],
    }));
    const out = await runResolvedSkill(row(DECLARED), { postId: POST }, ctx);
    expect(out.kind).toBe("run");
    expect(h.hold).toHaveBeenCalledTimes(1);
    const input = h.hold.mock.calls[0]![0];
    expect(input.sources).toEqual([
      { url: "https://v3.fal.media/files/a.png", kind: "image" },
    ]);
    expect(input.origin).toEqual({
      kind: "capability",
      verb: "fal_generate_image",
    });
    expect(input.actor).toMatchObject({
      userId: "u1",
      workspaceId: "ws-1",
      agentUserId: "agent-1",
      sessionId: "session-1",
    });
    expect(input.policy).toMatchObject({
      kinds: ["image"],
      hosts: ["*.fal.media"],
      role: "generated",
      maxItems: 8,
    });
    expect(input.links).toEqual({
      entities: [{ entityId: POST, relation: "media_for" }],
    });
    expect(
      (out as { result: { heldMedia?: unknown } }).result.heldMedia
    ).toEqual(HELD);
  });

  it("reads the media at the declared `from` path", async () => {
    h.hold.mockResolvedValue(HELD);
    BUILTIN_VERBS["fal_generate_image"] = vi.fn(async () => ({
      output: {
        images: [
          { url: "https://v3.fal.media/files/b.png", mime: "image/png" },
        ],
      },
    }));
    await runResolvedSkill(
      row({ media: { ...DECLARED.media, from: "output.images" } }),
      {},
      ctx
    );
    expect(h.hold.mock.calls[0]![0].sources).toEqual([
      {
        url: "https://v3.fal.media/files/b.png",
        kind: "image",
        mime: "image/png",
      },
    ]);
  });

  it("a verb that declares no media: the door is not called", async () => {
    BUILTIN_VERBS["fal_generate_image"] = vi.fn(async () => ({
      media: ["https://v3.fal.media/files/a.png"],
    }));
    const out = await runResolvedSkill(row(null), {}, ctx);
    expect(out.kind).toBe("run");
    expect(h.hold).not.toHaveBeenCalled();
    expect(
      (out as { result: Record<string, unknown> }).result
    ).not.toHaveProperty("heldMedia");
  });

  it("a proposed envelope did no work: the door is not called", async () => {
    BUILTIN_VERBS["fal_generate_image"] = vi.fn(async () => ({
      status: "proposed",
      proposalId: "p1",
      media: ["https://v3.fal.media/files/a.png"],
    }));
    const out = await runResolvedSkill(row(DECLARED), {}, ctx);
    expect(out.kind).toBe("run");
    expect(h.hold).not.toHaveBeenCalled();
  });

  it("the door failing never turns a delivered run into an error: every item is reported failed", async () => {
    h.hold.mockRejectedValue(new Error("storage exploded"));
    BUILTIN_VERBS["fal_generate_image"] = vi.fn(async () => ({
      media: [
        "https://v3.fal.media/files/a.png",
        "https://v3.fal.media/files/b.png",
      ],
    }));
    const out = await runResolvedSkill(row(DECLARED), {}, ctx);
    expect(out.kind).toBe("run");
    const held = (
      out as { result: { heldMedia: { failed: number; items: unknown[] } } }
    ).result.heldMedia;
    expect(held.failed).toBe(2);
    expect(held.items).toEqual([
      expect.objectContaining({
        index: 0,
        status: "failed",
        reason: "store_failed",
      }),
      expect.objectContaining({
        index: 1,
        status: "failed",
        reason: "store_failed",
      }),
    ]);
  });
  // Founder-visible rule (media door PR 2b): the post parameter of a fal verb
  // is OPTIONAL. Omitted = no link was asked for: nothing attempted, nothing
  // reported as a failed link. Fails with the fix reverted (the old rule put a
  // "parameter is missing" failed link on every run that names no post).
  it("a declared linkTo whose parameter is OMITTED: no link attempted, none reported failed", async () => {
    h.hold.mockResolvedValue(HELD);
    BUILTIN_VERBS["fal_generate_image"] = vi.fn(async () => ({
      media: ["https://v3.fal.media/files/a.png"],
    }));
    const out = await runResolvedSkill(row(DECLARED), {}, ctx);
    expect(h.hold.mock.calls[0]![0]).not.toHaveProperty("links");
    const held = (
      out as {
        result: { heldMedia: { items: Array<{ links: unknown[] }> } };
      }
    ).result.heldMedia;
    expect(held.items[0]!.links).toEqual([]);
  });

  it("a declared linkTo whose parameter is not an entity id: a failed link", async () => {
    h.hold.mockResolvedValue(HELD);
    BUILTIN_VERBS["fal_generate_image"] = vi.fn(async () => ({
      media: ["https://v3.fal.media/files/a.png"],
    }));
    const out = await runResolvedSkill(
      row(DECLARED),
      { postId: "my latest post" },
      ctx
    );
    const held = (
      out as {
        result: { heldMedia: { items: Array<{ links: unknown[] }> } };
      }
    ).result.heldMedia;
    expect(held.items[0]!.links).toEqual([
      expect.objectContaining({
        state: "failed",
        error: "the run's `postId` parameter is not an entity id",
      }),
    ]);
  });
});
