/**
 * Personalities, slice 1 (design 880e6ec7 §3-4, decision 5c657b30) on PGlite,
 * through the real doors (tRPC `personalities.*`, Hub `GET /personalities`,
 * the turn resolver), on the real migration 0471:
 *
 * SCOPE
 *   - every person reads the four seeded pod-wide lenses; a person's own
 *     personality is theirs only (another person neither lists nor gets it);
 *   - a slug the person and the pod both hold reads as the person's own;
 *   - only a pod admin writes a pod-wide personality.
 *
 * TURN RESOLUTION (`resolveTurnPersonality`)
 *   - the turn's pick › the channel's `agent_config.personality` › the space's
 *     `settings.agentPersonality` › none;
 *   - a channel's free text (no stored slug) wears none, and is not overridden
 *     by the space's;
 *   - a pick that is unknown, archived, malformed or another person's is
 *     REFUSED with a plain sentence (400 at an HTTP door); a failed read is a
 *     503 there, never "no personality".
 *
 * WRITES (slice 1: a person's Kratos-session doors only)
 *   - upsert creates, then updates the same row; archive takes it out of the
 *     list and the turn; an archived slug written again comes back to life.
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
// Setting an agent's default goes through the duty door, which audits.
vi.mock("../../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === "admin",
}));
import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { personalitiesRouter } from "../../routers/personalities.js";
import { registerPersonalitiesRoutes } from "../../routers/hub-protocol/rest/personalities.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import {
  resolveTurnPersonality,
  resolveTurnPersonalityForDoor,
} from "./personalities.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0471 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0471_personalities.sql"),
  "utf8"
);
// 0506: duties merged in (the six official duties are pod-wide personalities).
const M0506 = readFileSync(
  resolve(
    HERE,
    "../../../../database/migrations/0506_personalities_one_object.sql"
  ),
  "utf8"
);
const LENSES = ["brainstorm", "cofounder", "critic", "operator"];
const DUTIES = [
  "crm-worker",
  "developer",
  "editor",
  "researcher",
  "reviewer",
  "video-render",
];

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const A = "alice";
const B = "bob";
const ADMIN = "admin";
const WS = randomUUID();
const WS_TEXT = randomUUID();
const CH_NONE = randomUUID();
const CH_OPERATOR = randomUUID();
const CH_TEXT = randomUUID();

const as = (userId: string) =>
  personalitiesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never);

function hubAs(userId: string): HubHono {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read"]);
    c.set("userId", userId);
    await next();
  });
  registerPersonalitiesRoutes(app);
  return app;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The real table from the real migration: its checks, partial unique
  // indexes, defaults and the four seeded lenses.
  await h.client!.exec(`DROP TABLE personalities`);
  await h.client!.exec(`DROP TABLE agent_personalities`);
  await h.client!.exec(M0471);
  await h.client!.exec(M0506);
  await q(
    `INSERT INTO workspaces (id, name, settings) VALUES
      ($1, 'Builder', '{"agentPersonality":"brainstorm"}'),
      ($2, 'Notes', '{"agentPersonality":"operator"}')`,
    [WS, WS_TEXT]
  );
  await q(
    `INSERT INTO channels (id, workspace_id, agent_config) VALUES
      ($1, $4, NULL),
      ($2, $4, '{"personality":"operator"}'),
      ($3, $5, '{"personality":"be terse and kind"}')`,
    [CH_NONE, CH_OPERATOR, CH_TEXT, WS, WS_TEXT]
  );
}, 60_000);

describe("scope: who reads which personality", () => {
  it("every person reads the four seeded pod-wide lenses and the six official duties", async () => {
    const { personalities } = await as(B).list();
    expect(personalities.map((p) => p.slug).sort()).toEqual(
      [...LENSES, ...DUTIES].sort()
    );
    // A duty is a personality: its write mode and worker flag ride the view.
    expect(personalities.find((p) => p.slug === "reviewer")).toMatchObject({
      name: "Reviewer",
      writeMode: "ask-first",
      worker: true,
      origin: "system",
    });
    expect(personalities.every((p) => p.scope === "pod" && !p.mine)).toBe(true);
    expect(
      personalities.find((p) => p.slug === "critic")!.instructions
    ).toMatch(/^Pressure-test every idea/);
  });

  it("a person's own personality is theirs only, and their slug wins", async () => {
    await as(A).upsert({
      slug: "deep-work",
      name: "Deep work",
      instructions: "Protect focus.",
      skills: ["focus-blocks"],
      contextRefs: [{ kind: "document", id: randomUUID() }],
      toolEmphasis: ["synap_ask"],
      modelTier: "advanced",
    });
    await as(A).upsert({
      slug: "critic",
      name: "My critic",
      instructions: "Be brutal about numbers.",
    });

    const mine = (await as(A).list()).personalities;
    expect(mine.map((p) => p.slug).sort()).toEqual(
      [...LENSES, ...DUTIES, "deep-work"].sort()
    );
    const critic = mine.find((p) => p.slug === "critic")!;
    expect(critic).toMatchObject({
      scope: "person",
      mine: true,
      name: "My critic",
    });

    const theirs = (await as(B).list()).personalities;
    expect(theirs.map((p) => p.slug)).not.toContain("deep-work");
    expect(theirs.find((p) => p.slug === "critic")!.scope).toBe("pod");
    await expect(as(B).get({ slug: "deep-work" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    // The Hub door reads the same rows.
    const res = await hubAs(B).request("/personalities");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { personalities: { slug: string }[] };
    expect(body.personalities.map((p) => p.slug)).not.toContain("deep-work");
    expect((await hubAs(B).request("/personalities/deep-work")).status).toBe(
      404
    );
    const own = await hubAs(A).request("/personalities/deep-work");
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({
      slug: "deep-work",
      skills: ["focus-blocks"],
      toolEmphasis: ["synap_ask"],
      modelTier: "advanced",
    });
  });

  it("only a pod admin writes a pod-wide personality", async () => {
    await expect(
      as(A).upsert({ slug: "critic", name: "Critic", scope: "pod" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const done = await as(ADMIN).upsert({
      slug: "coach",
      name: "Coach",
      instructions: "Ask one question at a time.",
      scope: "pod",
    });
    expect(done.status).toBe("applied");
    expect(
      (await as(B).list()).personalities.find((p) => p.slug === "coach")
    ).toMatchObject({ scope: "pod", mine: false });
  });
});

describe("turn resolution: pick › channel › space › the agent's default › none", () => {
  const resolveFor = (
    userId: string,
    o: { pick?: string; channelId?: string; workspaceId?: string }
  ) => resolveTurnPersonality({ userId, ...o });

  it("the turn's pick wins over the channel and the space", async () => {
    const r = await resolveFor(B, {
      pick: "critic",
      channelId: CH_OPERATOR,
      workspaceId: WS,
    });
    expect(r).toMatchObject({
      ok: true,
      personality: { slug: "critic", name: "Critic" },
    });
  });

  it("the person's own row of a slug is the one worn, every field sent", async () => {
    const r = await resolveFor(A, { pick: "deep-work" });
    expect(r.ok && r.personality).toEqual({
      slug: "deep-work",
      name: "Deep work",
      instructions: "Protect focus.",
      skills: ["focus-blocks"],
      contextRefs: [expect.objectContaining({ kind: "document" })],
      toolEmphasis: ["synap_ask"],
      modelTier: "advanced",
    });
    const critic = await resolveFor(A, { pick: "critic" });
    expect(critic.ok && critic.personality?.name).toBe("My critic");
  });

  it("no pick: the channel's, else the space's, else none", async () => {
    expect(
      await resolveFor(B, { channelId: CH_OPERATOR, workspaceId: WS })
    ).toMatchObject({ personality: { slug: "operator" } });
    expect(
      await resolveFor(B, { channelId: CH_NONE, workspaceId: WS })
    ).toMatchObject({ personality: { slug: "brainstorm" } });
    expect(await resolveFor(B, { channelId: CH_NONE })).toEqual({
      ok: true,
      personality: null,
    });
    expect(await resolveFor(B, {})).toEqual({ ok: true, personality: null });
  });

  it("a channel's free text wears none and is not overridden by the space's", async () => {
    expect(
      await resolveFor(B, { channelId: CH_TEXT, workspaceId: WS_TEXT })
    ).toEqual({ ok: true, personality: null });
  });

  it("no channel or space value: the turn wears the default of the person's Synap AI (0506)", async () => {
    // C's ONE personal AI (decision 6b45c6c3): the agent every chat turn of
    // C's acts as. Its default is set through the real door.
    const C = "carol";
    const C_AI = randomUUID();
    await q(
      `INSERT INTO users (id, email, user_type, agent_type, created_by_user_id, is_personal_agent, email_verified, timezone, locale) VALUES
        ($1, 'c@x', 'human', NULL, NULL, false, true, 'UTC', 'en'),
        ($2, 'c-ai@x', 'agent', 'orchestrator', $1, true, true, 'UTC', 'en')`,
      [C, C_AI]
    );
    expect(await resolveFor(C, {})).toEqual({ ok: true, personality: null });
    await as(C).setAgentDefault({ agentUserId: C_AI, slug: "researcher" });

    // Nothing set on the channel or the space: its default, every field.
    expect(await resolveFor(C, { channelId: CH_NONE })).toMatchObject({
      ok: true,
      personality: { slug: "researcher", name: "Researcher" },
    });
    expect(
      await resolveTurnPersonality({ userId: C, inheritedSlug: null })
    ).toMatchObject({ personality: { slug: "researcher" } });
    // The HTTP doors resolve through the same function.
    expect(
      await resolveTurnPersonalityForDoor({ userId: C }, () => undefined)
    ).toMatchObject({ ok: true, personality: { slug: "researcher" } });
    // What the turn, the channel or the space names wins over it.
    expect(await resolveFor(C, { pick: "critic" })).toMatchObject({
      personality: { slug: "critic" },
    });
    expect(
      await resolveFor(C, { channelId: CH_OPERATOR, workspaceId: WS })
    ).toMatchObject({ personality: { slug: "operator" } });
    expect(
      await resolveFor(C, { channelId: CH_NONE, workspaceId: WS })
    ).toMatchObject({ personality: { slug: "brainstorm" } });
    // A channel's free text is never overridden by it.
    expect(
      await resolveFor(C, { channelId: CH_TEXT, workspaceId: WS_TEXT })
    ).toEqual({ ok: true, personality: null });
    // Another person's turn does not wear C's AI's default.
    expect(await resolveFor(B, {})).toEqual({ ok: true, personality: null });
    // Back to no default: none.
    await as(C).setAgentDefault({ agentUserId: C_AI, slug: null });
    expect(await resolveFor(C, {})).toEqual({ ok: true, personality: null });
  });

  it("an inherited slug the caller already read resolves without a re-read", async () => {
    expect(
      await resolveTurnPersonality({ userId: B, inheritedSlug: "operator" })
    ).toMatchObject({ personality: { slug: "operator" } });
    expect(
      await resolveTurnPersonality({ userId: B, inheritedSlug: "be terse" })
    ).toEqual({ ok: true, personality: null });
  });

  it.each([
    ["unknown", "nobody-has-this"],
    ["another person's", "deep-work"],
    ["malformed", "Bad Slug!"],
  ])("a pick that is %s is refused with a plain sentence", async (_n, pick) => {
    const r = await resolveFor(B, { pick });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(
      `No personality "${pick}" is available to you`
    );
    const door = await resolveTurnPersonalityForDoor(
      { userId: B, pick },
      () => undefined
    );
    expect(door).toMatchObject({ ok: false, status: 400 });
  });

  it("an archived personality is never worn: its pick is refused, its channel wears none", async () => {
    await as(A).upsert({ slug: "retired", name: "Retired" });
    expect((await as(A).archive({ slug: "retired" })).status).toBe("applied");
    expect((await resolveFor(A, { pick: "retired" })).ok).toBe(false);
    expect(
      await resolveTurnPersonality({ userId: A, inheritedSlug: "retired" })
    ).toEqual({ ok: true, personality: null, missing: "retired" });
    // One word nobody ever stored is free text, not a missing personality.
    expect(
      await resolveTurnPersonality({ userId: A, inheritedSlug: "friendly" })
    ).toEqual({ ok: true, personality: null });
    expect((await as(A).list()).personalities.map((p) => p.slug)).not.toContain(
      "retired"
    );
  });

  it("a failed read is a 503 at an HTTP door, never 'no personality'", async () => {
    await h.client!.exec(
      `ALTER TABLE personalities RENAME TO personalities_gone`
    );
    try {
      const errors: unknown[] = [];
      const door = await resolveTurnPersonalityForDoor(
        { userId: B, pick: "critic" },
        (e) => errors.push(e)
      );
      expect(door).toMatchObject({ ok: false, status: 503 });
      expect(errors).toHaveLength(1);
    } finally {
      await h.client!.exec(
        `ALTER TABLE personalities_gone RENAME TO personalities`
      );
    }
  });
});

describe("writes: a person's own, on the person's doors", () => {
  it("upsert creates then updates one row; archive then upsert brings it back", async () => {
    const created = await as(B).upsert({ slug: "scout", name: "Scout" });
    expect(created).toMatchObject({
      status: "applied",
      personality: { slug: "scout", scope: "person", mine: true },
    });
    await as(B).upsert({
      slug: "scout",
      name: "Scout 2",
      instructions: "Look ahead.",
    });
    const rows = await q<{ name: string }>(
      `SELECT name FROM personalities WHERE slug = 'scout' AND owner_user_id = $1`,
      [B]
    );
    expect(rows.map((r) => r.name)).toEqual(["Scout 2"]);

    await as(B).archive({ slug: "scout" });
    expect((await as(B).list()).personalities.map((p) => p.slug)).not.toContain(
      "scout"
    );
    await expect(as(B).archive({ slug: "scout" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    await as(B).upsert({ slug: "scout", name: "Scout 3" });
    expect(
      await resolveTurnPersonality({ userId: B, pick: "scout" })
    ).toMatchObject({ personality: { name: "Scout 3" } });
  });

  it("an edit that leaves a duty's write mode and worker flag out keeps them (0506)", async () => {
    await as(ADMIN).upsert({
      slug: "reviewer",
      name: "Reviewer",
      instructions: "Say what must change, never ship.",
      scope: "pod",
    });
    expect(await as(B).get({ slug: "reviewer" })).toMatchObject({
      instructions: "Say what must change, never ship.",
      writeMode: "ask-first",
      worker: true,
    });
    await as(ADMIN).upsert({
      slug: "reviewer",
      name: "Reviewer",
      scope: "pod",
      writeMode: null,
      worker: false,
    });
    expect(await as(B).get({ slug: "reviewer" })).toMatchObject({
      writeMode: null,
      worker: false,
    });
  });
});
