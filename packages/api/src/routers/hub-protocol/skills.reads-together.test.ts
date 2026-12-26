/**
 * Every AI turn waits for `skills.getSkills` before its first word (1.06 s
 * median on a real pod, 26 Dec 2026). Its three reads (code skills, instruction
 * skills, the generated "how we work here") do not depend on each other: each
 * starts while the others are pending, never one after the other.
 */
import { describe, it, expect, vi } from "vitest";

const WS = "11111111-1111-4111-8111-111111111111";
const h = vi.hoisted(() => {
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return { started, gate, release: () => release() };
});

vi.mock("../skills.js", () => ({
  skillsRouter: {
    createCaller: () => ({
      list: async (input: { kind: string }) => {
        h.started.push(input.kind);
        await h.gate;
        return { skills: [] };
      },
    }),
  },
}));
vi.mock("../../services/space-contract/space-start-read.js", () => ({
  readHowWeWorkHere: async () => {
    h.started.push("generated");
    await h.gate;
    return null;
  },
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

const { skillsRouter } = await import("./skills.js");

describe("hub skills.getSkills", () => {
  it("starts its three reads together", async () => {
    const pending = skillsRouter.createCaller({} as never).getSkills({
      userId: "user-1",
      workspaceId: WS,
      status: "active",
      approved: true,
    });
    await vi.waitFor(() =>
      expect([...h.started].sort()).toEqual([
        "code",
        "generated",
        "instruction",
      ])
    );
    h.release();
    expect(await pending).toEqual([]);
  });
});
