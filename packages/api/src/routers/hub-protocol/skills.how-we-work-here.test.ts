/**
 * The generated always-on skill "how we work here" (space contract L2) reaches
 * an agent turn through the ONE read the IS builds its prompt from:
 * `skills.getSkills` with `approved: true`, active, pinned on a space.
 *
 * Pinned here: the row is served in exactly that read (and in no other: not a
 * person's skill listing, not an unpinned read), it is an instruction row the
 * IS puts in its core tier (`autoLoad`), it is marked generated, and it is not
 * stored (the in-memory skills table below never sees it).
 */
import { describe, it, expect, vi } from "vitest";

const WS = "11111111-1111-4111-8111-111111111111";

/** Which reads are started, and a gate that holds the two lists. */
const reads = vi.hoisted(() => ({
  started: [] as string[],
  lists: Promise.resolve() as Promise<void>,
}));

vi.mock("../skills.js", () => ({
  skillsRouter: {
    createCaller: () => ({
      list: async (input: { kind?: string }) => {
        reads.started.push(String(input.kind));
        await reads.lists;
        return {
          skills:
            input.kind === "instruction"
              ? [
                  {
                    id: "own-1",
                    kind: "instruction",
                    createdAt: new Date("2026-01-01T00:00:00Z"),
                  },
                ]
              : [],
        };
      },
    }),
  },
}));

const readHow = vi.fn(async () => ({
  slug: "space-how-we-work-here",
  name: "How we work here: Content",
  description: "Read first",
  body: "## How we work here: Content\nbody",
}));
vi.mock("../../services/space-contract/space-start-read.js", () => ({
  readHowWeWorkHere: (...a: unknown[]) =>
    (readHow as unknown as (...x: unknown[]) => unknown)(...a),
}));

vi.mock("./utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils.js")>()),
  createHubProtocolCallerContext: async () => ({}),
}));
vi.mock("./guard.js", () => ({ assertMayActAs: () => undefined }));
vi.mock("../../middleware/api-key-auth.js", async () => {
  const { publicProcedure } = await import("../../trpc.js");
  return {
    scopedProcedure: () =>
      publicProcedure.use(({ next }) =>
        next({ ctx: { userId: "user-1", scopes: [] } as never })
      ),
  };
});

const { skillsRouter, GENERATED_SKILL_WAIT_MS } = await import("./skills.js");
type Out = Array<Record<string, unknown>>;
const get = (input: Record<string, unknown>) =>
  skillsRouter
    .createCaller({} as never)
    .getSkills({ userId: "user-1", ...input } as never) as Promise<Out>;

describe("hub skills.getSkills serves the generated always-on skill", () => {
  it("appends it to the IS prompt read: approved, active, pinned on a space", async () => {
    const out = await get({
      workspaceId: WS,
      status: "active",
      approved: true,
    });
    const row = out.find((r) => r.slug === "space-how-we-work-here");
    expect(row).toMatchObject({
      kind: "instruction",
      status: "active",
      approved: true,
      workspaceId: WS,
      metadata: { autoLoad: true, generated: true, skillType: "instruction" },
    });
    expect(String(row!.body)).toMatch(/How we work here/);
    // The reader is the person (the IS key names no agent), the space is the
    // pinned one, and the wait is bounded under the IS's 5 s for the WHOLE read.
    expect(readHow).toHaveBeenCalledWith(
      { userId: "user-1", agentUserId: null, isHubProtocol: true },
      WS,
      { timeoutMs: GENERATED_SKILL_WAIT_MS }
    );
    expect(GENERATED_SKILL_WAIT_MS).toBeLessThanOrEqual(2_000);
    // The stored skills are all still there.
    expect(out.map((r) => r.id)).toContain("own-1");
  });

  it("the two lists and the generated skill are read together: each question waits for all three", async () => {
    readHow.mockClear();
    reads.started.length = 0;
    let open!: () => void;
    reads.lists = new Promise<void>((done) => (open = done));
    const answer = get({ workspaceId: WS, status: "active", approved: true });
    await vi.waitFor(() => {
      expect(reads.started).toEqual(["code", "instruction"]);
      expect(readHow).toHaveBeenCalledTimes(1);
    });
    open();
    expect((await answer).map((r) => r.slug ?? r.id)).toEqual([
      "own-1",
      "space-how-we-work-here",
    ]);
  });

  it("is not added to any other read", async () => {
    readHow.mockClear();
    for (const input of [
      { workspaceId: WS, status: "active" }, // a listing: not approved-only
      { status: "active", approved: true }, // no space pinned
      { workspaceId: WS, approved: true }, // not the active-only read
    ]) {
      const out = await get(input);
      expect(out.map((r) => r.slug)).not.toContain("space-how-we-work-here");
    }
    expect(readHow).not.toHaveBeenCalled();
  });

  it("serves nothing when the reader cannot see the space", async () => {
    readHow.mockResolvedValueOnce(null as never);
    const out = await get({
      workspaceId: WS,
      status: "active",
      approved: true,
    });
    expect(out.map((r) => r.id)).toEqual(["own-1"]);
  });
});
