/**
 * An AI turn reads the person's skills through hub `skills.getSkills` (via
 * `GET /agent-skills/executable`, the IS dynamic skill loader). Under a
 * bounded grant (the person's Synap AI ceiling, an app) the door returns only
 * the skills the grant's `skill.read` reaches (EXECUTABLE_SKILLS in
 * access/grant-door-fence.ts, founder decision 88c51839 #1), and refuses a
 * place it does not reach, naming the permission, never an empty list.
 *
 * The regular `skills.list` / `skills.get` are replaced by in-memory twins
 * that honour the person's floor the way `visibleSkillsWhere` does for this
 * question (pod-wide and personal rows, plus the asked space's rows), so what
 * is under test is how THIS door narrows them by the request's grant.
 */

import { describe, it, expect, vi } from "vitest";
import { runWithGrant, type KeyGrant } from "@synap/database";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type Row = {
  id: string;
  name: string;
  kind: string;
  workspaceId: string | null;
  createdAt: Date;
};
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ROWS: Row[] = [
  { name: "code-a", kind: "code", workspaceId: A },
  { name: "rule-a", kind: "instruction", workspaceId: A },
  { name: "code-b", kind: "code", workspaceId: B },
  // Pod-wide and personal skills: in no space.
  { name: "code-personal", kind: "code", workspaceId: null },
  { name: "runbook-pod", kind: "instruction", workspaceId: null },
].map((r, i) => ({ ...r, id: uuid(i + 1), createdAt: at(10 - i) }));
const ID = (name: string): string => ROWS.find((r) => r.name === name)!.id;

/** The floor, as `visibleSkillsWhere(userId, workspaceId)` reads it here. */
const onFloor = (r: Row, workspaceId?: string) =>
  r.workspaceId === null || r.workspaceId === workspaceId;

vi.mock("../skills.js", () => ({
  skillsRouter: {
    createCaller: () => ({
      list: async (input: {
        workspaceId?: string;
        kind?: string;
        limit?: number;
        offset?: number;
      }) => {
        const limit = input.limit ?? 50;
        const offset = input.offset ?? 0;
        const skills = ROWS.filter(
          (r) =>
            onFloor(r, input.workspaceId) &&
            (!input.kind || r.kind === input.kind)
        ).slice(offset, offset + limit);
        return { skills };
      },
      get: async (input: { id: string; workspaceId?: string }) => {
        const skill = ROWS.find(
          (r) => r.id === input.id && onFloor(r, input.workspaceId)
        );
        if (!skill) throw new Error("Skill not found");
        return { skill };
      },
    }),
  },
}));

vi.mock("./utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./utils.js")>()),
  createHubProtocolCallerContext: async () => ({}),
}));

vi.mock("./guard.js", () => ({ assertMayActAs: () => undefined }));

vi.mock("../../services/space-contract/space-start-read.js", () => ({
  readHowWeWorkHere: async () => null,
}));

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

const grant = (...scopes: Array<Record<string, unknown>>): KeyGrant =>
  ({ scopes, clientId: null }) as never;
const IN_A = grant({ permissions: ["skill.read"], workspaceIds: [A] });

const list = (g: KeyGrant | null, workspaceId?: string) =>
  runWithGrant(g, async () => {
    const out = (await skillsRouter.createCaller({} as never).getSkills({
      userId: "user-1",
      workspaceId,
      status: "active",
    })) as Row[];
    return out.map((r) => r.name).sort();
  });

describe("hub skills.getSkills under a bounded grant: only what skill.read reaches", () => {
  it("a scope pinned to space A reads A's skills, and not B's, pod-wide or personal ones", async () => {
    expect(await list(IN_A, A)).toEqual(["code-a", "rule-a"]);
  });

  it("asked about space B, the same key is refused naming skill.read, never an empty list", async () => {
    await expect(list(IN_A, B)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("'skill.read'"),
    });
    await expect(list(IN_A, B)).rejects.toThrow(B);
    // No space asked: only pod-wide and personal skills could answer, which a
    // space pin does not read.
    await expect(list(IN_A)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("skill.read must be held in that place: another permission there does not open it", async () => {
    const g = grant(
      { permissions: ["skill.read"], workspaceIds: [A] },
      { permissions: ["entity.*.read"], workspaceIds: [B] }
    );
    await expect(list(g, B)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a grant without skill.read is refused, naming it", async () => {
    await expect(
      list(grant({ permissions: ["entity.*.read", "document.read"] }), A)
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("'skill.read'"),
    });
  });

  it("an unpinned skill.read (the founder's Synap AI ceiling) reads every skill on the floor", async () => {
    expect(await list(grant({ permissions: ["skill.read"] }), A)).toEqual([
      "code-a",
      "code-personal",
      "rule-a",
      "runbook-pod",
    ]);
  });

  it("a person (no grant) is not narrowed", async () => {
    expect(await list(null, B)).toEqual([
      "code-b",
      "code-personal",
      "runbook-pod",
    ]);
  });
});

describe("hub skills.getSkill under a bounded grant", () => {
  const one = (g: KeyGrant | null, skillId: string, workspaceId?: string) =>
    runWithGrant(g, () =>
      skillsRouter
        .createCaller({} as never)
        .getSkill({ userId: "user-1", skillId, workspaceId })
    );
  it("a skill of a space the key's skill.read does not reach is absent", async () => {
    await expect(one(IN_A, ID("code-b"), B)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(one(IN_A, ID("code-personal"))).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("a skill of the key's space is read", async () => {
    await expect(one(IN_A, ID("code-a"), A)).resolves.toMatchObject({
      id: ID("code-a"),
    });
  });
});
