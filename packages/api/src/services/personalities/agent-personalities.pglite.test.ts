/**
 * An agent's personalities (0506: duties and personalities are one object)
 * on PGlite, through the real tRPC doors (`personalities.forAgent`,
 * `setAgentDefault`, `addToAgent`, `removeFromAgent`, `usedBy`) on the real
 * migrations 0471 and 0506:
 *
 *   - an agent holds ONE default (its `users.agent_role`, set through the
 *     duty door, which attaches its skills as the `duty` preset) or none, and
 *     several it can also be; the default is never listed twice;
 *   - it may hold a pod-wide personality or one of its PERSON's own, never
 *     another person's;
 *   - reading is its person or a pod admin; changing is its person, signed
 *     in: another person, a pod admin and every key are refused;
 *   - who uses a personality: the agents holding it (default or not) that
 *     the reader may see, and the playbook steps naming it that the reader
 *     can read.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    getRequestGrant: () => null,
  };
});
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === "admin",
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: async () => null }));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { personalitiesRouter } from "../../routers/personalities.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (f: string) =>
  readFileSync(resolve(HERE, "../../../../database/migrations", f), "utf8");

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const P = "person-p";
const Q = "person-q";
const ADMIN = "admin";
const AGENT = randomUUID();
const THEIRS = randomUUID();
const COMPUTER = randomUUID();
const WS = randomUUID();
const WS_ELSEWHERE = randomUUID();
const BOOK = randomUUID();
const BOOK_ELSEWHERE = randomUUID();

const as = (userId: string, extra: Record<string, unknown> = {}) =>
  personalitiesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { id: "s" },
    ...extra,
  } as never);

const agentRole = async (id: string) =>
  (
    await q<{ agent_role: string | null }>(
      `SELECT agent_role FROM users WHERE id = $1`,
      [id]
    )
  )[0]!.agent_role;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The real tables from the real migrations: checks, the pod-wide slug
  // index, agent_personalities' primary key and foreign keys, the seeds.
  await h.client!.exec(`DROP TABLE personalities`);
  await h.client!.exec(`DROP TABLE agent_personalities`);
  await h.client!.exec(migration("0471_personalities.sql"));
  await h.client!.exec(migration("0506_personalities_one_object.sql"));
  await q(
    `INSERT INTO users (id, email, name, user_type, agent_type, created_by_user_id, email_verified, timezone, locale, is_personal_agent) VALUES
      ($1, 'p@x', 'P', 'human', NULL, NULL, true, 'UTC', 'en', false),
      ($2, 'q@x', 'Q', 'human', NULL, NULL, true, 'UTC', 'en', false),
      ($3, 'admin@x', 'Admin', 'human', NULL, NULL, true, 'UTC', 'en', false),
      ($4, 'a@x', 'Claude Code', 'agent', 'claude-code', $1, true, 'UTC', 'en', false),
      ($5, 't@x', 'Their Codex', 'agent', 'codex', $2, true, 'UTC', 'en', false),
      ($6, 'm@x', 'MacBook', 'agent', 'machine', $1, true, 'UTC', 'en', false)`,
    [P, Q, ADMIN, AGENT, THEIRS, COMPUTER]
  );
  await q(
    `INSERT INTO workspaces (id, name) VALUES ($1, 'Build'), ($2, 'Theirs')`,
    [WS, WS_ELSEWHERE]
  );
  await q(
    `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($3, $4, 'owner')`,
    [WS, P, WS_ELSEWHERE, Q]
  );
  // Two playbooks naming "reviewer": one P can read (its runner and one
  // step), one in a space P is not in.
  await q(
    `INSERT INTO playbooks (id, workspace_id, created_by, name, goal_template, runner, stages) VALUES
      ($1, $2, $3, 'Ship a change', 'Ship it', '[{"role":"reviewer"},"synap_ai"]'::jsonb,
       '[{"key":"build","name":"Build","runner":{"role":"developer"}},{"key":"review","name":"Review","runner":{"role":"reviewer","computer":"devbox"}}]'::jsonb),
      ($4, $5, $6, 'Their review', 'Review it', '{"role":"reviewer"}'::jsonb, '[]'::jsonb)`,
    [BOOK, WS, P, BOOK_ELSEWHERE, WS_ELSEWHERE, Q]
  );
  // A personality of P's own, and one of Q's.
  await as(P).upsert({ slug: "my-closer", name: "My closer" });
  await as(Q).upsert({ slug: "q-only", name: "Q only" });
}, 120_000);

describe("an agent's default and what it can also be", () => {
  it("starts with none", async () => {
    expect(await as(P).forAgent({ agentUserId: AGENT })).toEqual({
      agentUserId: AGENT,
      defaultSlug: null,
      default: null,
      available: [],
    });
  });

  it("sets its default through the duty door: the role, the skills preset", async () => {
    const view = await as(P).setAgentDefault({
      agentUserId: AGENT,
      slug: "developer",
    });
    expect(view.defaultSlug).toBe("developer");
    expect(view.default).toMatchObject({
      slug: "developer",
      name: "Developer",
      writeMode: "create-with-undo",
      worker: true,
      scope: "pod",
    });
    expect(await agentRole(AGENT)).toBe("developer");
    const presets = await q<{ preset_key: string; skill_slugs: string[] }>(
      `SELECT preset_key, skill_slugs FROM agent_configs WHERE user_id = $1`,
      [AGENT]
    );
    expect(presets).toEqual([
      {
        preset_key: "duty",
        skill_slugs: ["system/synap/focus-sessions", "system/synap/work-flow"],
      },
    ]);
  });

  it("adds what it can also be, once; its default is never listed twice", async () => {
    const first = await as(P).addToAgent({
      agentUserId: AGENT,
      slug: "reviewer",
    });
    expect(first.status).toBe("added");
    expect(first.agent.available.map((p) => p.slug)).toEqual(["reviewer"]);
    expect(
      (await as(P).addToAgent({ agentUserId: AGENT, slug: "reviewer" })).status
    ).toBe("unchanged");
    const again = await as(P).addToAgent({
      agentUserId: AGENT,
      slug: "developer",
    });
    expect(again.status).toBe("unchanged");
    expect(again.agent.available.map((p) => p.slug)).toEqual(["reviewer"]);
  });

  it("may hold its person's own personality, never another person's", async () => {
    const own = await as(P).addToAgent({
      agentUserId: AGENT,
      slug: "my-closer",
    });
    expect(own.status).toBe("added");
    expect(
      own.agent.available.find((p) => p.slug === "my-closer")
    ).toMatchObject({ scope: "person", mine: true });
    await expect(
      as(P).addToAgent({ agentUserId: AGENT, slug: "q-only" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      as(P).addToAgent({ agentUserId: AGENT, slug: "no-such-one" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A default it may not hold is refused by the duty door, with the list.
    await expect(
      as(P).setAgentDefault({ agentUserId: AGENT, slug: "q-only" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await agentRole(AGENT)).toBe("developer");
  });

  it("a new default leaves the 'can also be' list", async () => {
    const view = await as(P).setAgentDefault({
      agentUserId: AGENT,
      slug: "reviewer",
    });
    expect(view.default?.slug).toBe("reviewer");
    expect(view.available.map((p) => p.slug)).toEqual(["my-closer"]);
    const rows = await q(
      `SELECT 1 FROM agent_personalities ap JOIN personalities p ON p.id = ap.personality_id
        WHERE ap.agent_user_id = $1 AND p.slug = 'reviewer'`,
      [AGENT]
    );
    expect(rows).toEqual([]);
  });

  it("removes one, once", async () => {
    expect(
      (await as(P).removeFromAgent({ agentUserId: AGENT, slug: "my-closer" }))
        .status
    ).toBe("removed");
    const again = await as(P).removeFromAgent({
      agentUserId: AGENT,
      slug: "my-closer",
    });
    expect(again.status).toBe("unchanged");
    expect(again.agent.available).toEqual([]);
  });
});

describe("who reads and who changes it", () => {
  it("its person or a pod admin reads it; another person does not, nor a computer's page", async () => {
    expect((await as(ADMIN).forAgent({ agentUserId: AGENT })).defaultSlug).toBe(
      "reviewer"
    );
    await expect(as(Q).forAgent({ agentUserId: AGENT })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      as(P).forAgent({ agentUserId: COMPUTER })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("only its person changes it: another person and a pod admin get NOT_FOUND", async () => {
    for (const caller of [Q, ADMIN]) {
      await expect(
        as(caller).setAgentDefault({ agentUserId: AGENT, slug: "editor" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        as(caller).addToAgent({ agentUserId: AGENT, slug: "editor" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        as(caller).removeFromAgent({ agentUserId: AGENT, slug: "editor" })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(await agentRole(AGENT)).toBe("reviewer");
  });

  it("every key is refused, the agent's own included", async () => {
    for (const extra of [
      { keyType: "agent", agentUserId: AGENT },
      { keyType: "user_pat" },
      { isHubProtocol: true },
    ]) {
      await expect(
        as(P, extra).setAgentDefault({ agentUserId: AGENT, slug: null })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        as(P, extra).addToAgent({ agentUserId: AGENT, slug: "editor" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        as(P, extra).removeFromAgent({ agentUserId: AGENT, slug: "editor" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await agentRole(AGENT)).toBe("reviewer");
    expect((await as(P).forAgent({ agentUserId: AGENT })).available).toEqual(
      []
    );
  });
});

describe("who uses a personality", () => {
  it("the agents holding it and the playbook steps naming it, as the reader sees them", async () => {
    await as(P).addToAgent({ agentUserId: AGENT, slug: "researcher" });
    const used = await as(P).usedBy({ slug: "reviewer" });
    expect(used.agents).toEqual([
      {
        agentUserId: AGENT,
        name: "Claude Code",
        isDefault: true,
        delivery: "connects",
      },
    ]);
    // P reads its playbook (runner and the review step), not Q's.
    expect(used.playbookSteps).toEqual([
      {
        playbookId: BOOK,
        playbookName: "Ship a change",
        stageKey: null,
        stageName: null,
      },
      {
        playbookId: BOOK,
        playbookName: "Ship a change",
        stageKey: "review",
        stageName: "Review",
      },
    ]);
    // Held, not its default.
    expect((await as(P).usedBy({ slug: "researcher" })).agents).toEqual([
      {
        agentUserId: AGENT,
        name: "Claude Code",
        isDefault: false,
        delivery: "connects",
      },
    ]);
    // Q sees neither P's agent nor P's playbook, only their own.
    const theirs = await as(Q).usedBy({ slug: "reviewer" });
    expect(theirs.agents).toEqual([]);
    expect(theirs.playbookSteps.map((s) => s.playbookId)).toEqual([
      BOOK_ELSEWHERE,
    ]);
    // A pod admin sees every agent.
    expect(
      (await as(ADMIN).usedBy({ slug: "reviewer" })).agents.map(
        (a) => a.agentUserId
      )
    ).toEqual([AGENT]);
    await expect(as(P).usedBy({ slug: "q-only" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("names a person's own Synap AI, so it is drawn as the AI tile", async () => {
    const QAI = randomUUID();
    await q(
      `INSERT INTO users (id, email, name, user_type, agent_type, created_by_user_id, email_verified, timezone, locale, is_personal_agent, agent_role) VALUES
        ($1, 'qai@x', 'Q AI', 'agent', 'synap', $2, true, 'UTC', 'en', true, 'reviewer')`,
      [QAI, Q]
    );
    expect((await as(Q).usedBy({ slug: "reviewer" })).agents).toEqual([
      {
        agentUserId: QAI,
        name: "Q AI",
        synapAi: true,
        isDefault: true,
        delivery: "turn",
      },
    ]);
    await q(`DELETE FROM users WHERE id = $1`, [QAI]);
  });

  it("its default may be its person's own, and can be set back to none", async () => {
    const own = await as(P).setAgentDefault({
      agentUserId: AGENT,
      slug: "my-closer",
    });
    expect(own.default).toMatchObject({ slug: "my-closer", scope: "person" });
    expect(await agentRole(AGENT)).toBe("my-closer");
    const view = await as(P).setAgentDefault({
      agentUserId: AGENT,
      slug: null,
    });
    expect(view).toMatchObject({ defaultSlug: null, default: null });
    expect(await agentRole(AGENT)).toBeNull();
  });
});
