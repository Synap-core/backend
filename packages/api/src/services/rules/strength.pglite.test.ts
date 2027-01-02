/**
 * A rule's STRENGTH (Guidance / Must, founder 11 Dec 2026) on the REAL doors,
 * on PGlite: written by `createRuleGoverned` / `updateRuleGoverned`, read back
 * by `skills.listRules` / `skills.getRule` (the rule read doors pod admin calls)
 * from the same rows.
 *
 * What it pins (each would read "guidance" forever if its line went missing):
 *  1. create with `must` stores it, and the read doors say `must`;
 *  2. a create that names no strength reads `guidance` (the default, stored as
 *     the ABSENCE of the key, so every older rule is guidance with no backfill);
 *  3. an edit that names no strength KEEPS the stored one, `guidance` clears
 *     it;
 *  4. a PROSE rule (no `metadata.rule`) takes a strength-only edit, stays a
 *     prose rule, and any other edit is still the skill door's;
 *  5. an agent's edit is filed with the strength in its payload, so the
 *     approval replay reproduces it;
 *  6. an edit of the words names who made it on the version it writes, not
 *     the row's owner (`services/knowhow/own-rules.ts` reads it).
 *
 * Real: `createRuleGoverned`, `updateRuleGoverned`, `readRuleView`,
 * `skills.listRules`, `skills.getRule`, `visibleSkillsWhere`. Mocked: the gate
 * (its verdict is the input under test), the owner lookup (users table), and
 * the lineage/health reads a prose-only rule never reaches.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  perm: { allowed: true } as Record<string, unknown>,
  permCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema: { skills: schema.skills } as never });
  return {
    ...actual,
    db: h.db,
    // The users table is not stood up: the owner is the caller, a person.
    personOfOwner: async (_db: unknown, id: string) => id,
    ownerAndActor: async (_db: unknown, id: string, agent?: string | null) => ({
      ownerId: id,
      agentUserId: agent ?? null,
    }),
  };
});

vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === "user-admin",
}));

vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: async (args: Record<string, unknown>) => {
    h.permCalls.push(args);
    return h.perm;
  },
}));

// A prose-only rule has no behaviour: no edge to write or read.
vi.mock("./lineage.js", () => ({
  readRuleAutomationIds: async () => [],
  readRuleFactSkillId: async () => null,
  readRuleHealthBulk: async () => new Map(),
}));
vi.mock("../links/links-service.js", () => ({
  createLinks: async () => [],
  getLinksFor: async () => [],
  deleteLink: async () => undefined,
}));

import { skills } from "@synap/database/schema";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";

const { createRuleGoverned } = await import("./create.js");
const { updateRuleGoverned } = await import("./update.js");
const { skillsRouter } = await import("../../routers/skills.js");

const USER = "user-1";

function caller() {
  return skillsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: USER,
    user: null,
    session: null,
    req: undefined,
    workspaceId: null,
    agentUserId: null,
  } as never);
}

async function storedMetadata(id: string): Promise<Record<string, unknown>> {
  const { rows } = await h.client!.query<{ metadata: Record<string, unknown> }>(
    `select metadata from skills where id = $1`,
    [id]
  );
  return rows[0]!.metadata;
}

async function readStrength(id: string): Promise<{
  list: string | undefined;
  get: string | undefined;
}> {
  const { rules } = await caller().listRules({});
  const listed = rules.find((r: { id: string }) => r.id === id) as
    { strength?: string } | undefined;
  const got = await caller().getRule({ id });
  return {
    list: listed?.strength,
    get: (got.rule as { strength?: string }).strength,
  };
}

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(skills));
  await h.client!.exec(
    readFileSync(
      resolve(
        __dirname,
        "../../../../database/migrations/0554_skill_versions.sql"
      ),
      "utf8"
    )
  );
});

beforeEach(() => {
  h.perm = { allowed: true };
  h.permCalls = [];
});

async function createRule(strength?: "guidance" | "must"): Promise<string> {
  const res = await createRuleGoverned({
    userId: USER,
    workspaceId: null,
    intent: `Never delete a client file ${randomUUID()}`,
    scope: { kind: "pod" },
    automationIds: [],
    ...(strength ? { strength } : {}),
  });
  if (res.status !== "created") throw new Error(JSON.stringify(res));
  return res.ruleId;
}

describe("a rule's strength through the real write and read doors", () => {
  it("create with must stores it beside the loop blob; both read doors say must", async () => {
    const id = await createRule("must");
    const bag = await storedMetadata(id);
    expect(bag.strength).toBe("must");
    expect((bag.rule as { strength?: unknown }).strength).toBeUndefined();
    expect(await readStrength(id)).toEqual({ list: "must", get: "must" });
  });

  it("a create that names none reads guidance, with no key stored", async () => {
    const id = await createRule();
    expect("strength" in (await storedMetadata(id))).toBe(false);
    expect(await readStrength(id)).toEqual({
      list: "guidance",
      get: "guidance",
    });
  });

  it("an edit that names none keeps the stored strength; guidance clears it", async () => {
    const id = await createRule("must");
    const base = {
      userId: USER,
      ruleId: id,
      intent: "Never delete a client file, ever",
      scope: { kind: "pod" as const },
      automationIds: [],
    };
    expect((await updateRuleGoverned(base)).status).toBe("updated");
    expect(await readStrength(id)).toEqual({ list: "must", get: "must" });

    expect(
      (await updateRuleGoverned({ ...base, strength: "guidance" })).status
    ).toBe("updated");
    expect("strength" in (await storedMetadata(id))).toBe(false);
    expect(await readStrength(id)).toEqual({
      list: "guidance",
      get: "guidance",
    });
  });

  it("an agent's edit carries the strength in its payload, so the approval replays it", async () => {
    const id = await createRule();
    h.perm = { proposalId: "prop-1" };
    const res = await updateRuleGoverned({
      userId: USER,
      agentUserId: "agent-1",
      ruleId: id,
      intent: "Never delete a client file",
      scope: { kind: "pod" },
      automationIds: [],
      strength: "must",
    });
    expect(res.status).toBe("proposed");
    const data = h.permCalls.at(-1)!.data as Record<string, unknown>;
    expect(data.strength).toBe("must");
    // Proposed: nothing written yet.
    expect(await readStrength(id)).toEqual({
      list: "guidance",
      get: "guidance",
    });
  });
});

describe("who wrote a rule's words", () => {
  it("a member's edit of another's pod-wide rule is a request to a pod admin", async () => {
    const id = await createRule();
    h.perm = { granted: false, proposalId: "p-1" };
    const res = await updateRuleGoverned({
      userId: "user-2",
      ruleId: id,
      intent: "Archive every client file",
      scope: { kind: "pod" },
      automationIds: [],
    });
    expect(res.status).toBe("proposed");
    expect(h.permCalls.at(-1)).toMatchObject({
      personRequestsReview: true,
      data: { id, forPodAdmin: true },
    });
  });

  it("a pod admin's edit is on their name, though the row keeps its owner", async () => {
    const id = await createRule();
    const res = await updateRuleGoverned({
      userId: "user-admin",
      ruleId: id,
      intent: "Archive every client file",
      scope: { kind: "pod" },
      automationIds: [],
    });
    expect(res.status).toBe("updated");
    const { rows } = await h.client!.query<Record<string, string>>(
      `select v.body, v.author_id, s.user_id as owner from skill_versions v
         join skills s on s.id = v.skill_id
        where v.skill_id = $1 order by v.revision desc limit 1`,
      [id]
    );
    expect(rows[0]).toEqual({
      body: "Archive every client file",
      author_id: "user-admin",
      owner: USER,
    });
  });
});

describe("a PROSE rule takes a strength, and only a strength", () => {
  let prose = "";
  const words = "Never stash in a shared tree.";

  beforeAll(async () => {
    prose = randomUUID();
    await h.client!.query(
      `insert into skills (id, user_id, slug, kind, scope, name, body, status, approved, category, metadata)
       values ($1,$2,'rules/shared-tree','instruction','pod','Shared tree',$3,'active',true,'rule',$4)`,
      [prose, USER, words, JSON.stringify({ autoLoad: false })]
    );
  });

  it("a strength-only edit (words and scope unchanged) sets it and leaves it prose", async () => {
    const res = await updateRuleGoverned({
      userId: USER,
      ruleId: prose,
      intent: words,
      scope: { kind: "pod" },
      automationIds: [],
      strength: "must",
    });
    expect(res.status).toBe("updated");
    const bag = await storedMetadata(prose);
    expect(bag).toEqual({ autoLoad: false, strength: "must" });
    expect(await readStrength(prose)).toEqual({ list: "must", get: "must" });
    const { rules } = await caller().listRules({});
    expect(
      (rules.find((r: { id: string }) => r.id === prose) as { form: string })
        .form
    ).toBe("prose");
  });

  it("changing its words, or naming no strength, is still the skill door's", async () => {
    const reworded = await updateRuleGoverned({
      userId: USER,
      ruleId: prose,
      intent: "Never stash, never reset.",
      scope: { kind: "pod" },
      automationIds: [],
      strength: "guidance",
    });
    expect(reworded.status).toBe("denied");
    expect((reworded as { reason: string }).reason).toMatch(
      /synap_update_skill/
    );
    const noStrength = await updateRuleGoverned({
      userId: USER,
      ruleId: prose,
      intent: words,
      scope: { kind: "pod" },
      automationIds: [],
    });
    expect(noStrength.status).toBe("denied");
    // Nothing changed.
    expect(await readStrength(prose)).toEqual({ list: "must", get: "must" });
  });
});
