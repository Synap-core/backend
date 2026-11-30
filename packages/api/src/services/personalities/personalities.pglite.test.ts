/**
 * Personalities, slice 1 (design 880e6ec7 §3-4, decision 5c657b30) on PGlite,
 * through the real doors (tRPC `personalities.*`, Hub `GET /personalities`,
 * the turn resolver, the proposal executors), on the real migration 0471:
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
 * WRITES
 *   - upsert and archive go through `checkPermissionOrPropose`
 *     (`personality/create|update|archive`); a proposed write writes nothing;
 *   - approving the proposal replays the stored payload; a stranger cannot
 *     approve another person's personality.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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
  perm: { granted: true } as Record<string, unknown>,
  gateCalls: [] as Array<Record<string, unknown>>,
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
    // The transition door's outbox is not under test here.
    transitionProposal: vi.fn(async () => undefined),
  };
});
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === "admin",
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
    h.gateCalls.push(opts);
    return h.perm;
  },
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { personalitiesRouter } from "../../routers/personalities.js";
import { registerPersonalitiesRoutes } from "../../routers/hub-protocol/rest/personalities.js";
import { registerPersonalityExecutors } from "../../routers/proposals/executors/personality.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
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
const PROPOSAL_ID = randomUUID();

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
  await h.client!.exec(M0471);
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
  registerPersonalityExecutors();
}, 60_000);

beforeEach(() => {
  h.perm = { granted: true };
  h.gateCalls = [];
});

describe("scope: who reads which personality", () => {
  it("every person reads the four seeded pod-wide lenses", async () => {
    const { personalities } = await as(B).list();
    expect(personalities.map((p) => p.slug).sort()).toEqual([
      "brainstorm",
      "cofounder",
      "critic",
      "operator",
    ]);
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
    expect(mine.map((p) => p.slug).sort()).toEqual([
      "brainstorm",
      "cofounder",
      "critic",
      "deep-work",
      "operator",
    ]);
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

describe("turn resolution: pick › channel › space › none", () => {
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

describe("writes are governed", () => {
  it("upsert and archive pass the gate on the personality doors", async () => {
    await as(B).upsert({ slug: "scout", name: "Scout" });
    await as(B).upsert({ slug: "scout", name: "Scout 2" });
    await as(B).archive({ slug: "scout" });
    expect(h.gateCalls.map((c) => `${c.subjectType}/${c.action}`)).toEqual([
      "personality/create",
      "personality/update",
      "personality/archive",
    ]);
    expect(h.gateCalls[0]!.data).toMatchObject({
      slug: "scout",
      scope: "person",
      ownerUserId: B,
    });
  });

  it("a proposed write writes nothing; approving it replays the payload", async () => {
    h.perm = { granted: false, proposalId: PROPOSAL_ID };
    const res = await as(B).upsert({
      slug: "proposed-one",
      name: "Proposed",
      instructions: "From a proposal.",
    });
    expect(res).toEqual({ status: "proposed", proposalId: PROPOSAL_ID });
    const payload = h.gateCalls[0]!.data;
    expect(
      (await q(`SELECT 1 FROM personalities WHERE slug = 'proposed-one'`))
        .length
    ).toBe(0);

    const executor = proposalExecRegistry.resolve("personality/create")!;
    const deps = {
      emitProposalReviewed: vi.fn(),
      reportProposalOutcome: vi.fn(),
    } as never;
    const proposal = {
      id: PROPOSAL_ID,
      workspaceId: null,
      targetType: "personality",
      proposalType: "create",
      data: { data: payload },
      sourceMessageId: null,
      agentUserId: null,
    } as never;

    // A stranger cannot approve Bob's personality.
    await expect(
      executor.execute({
        proposal,
        payload: undefined,
        userId: A,
        input: { proposalId: PROPOSAL_ID },
        ctx: {} as never,
        deps,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const done = await executor.execute({
      proposal,
      payload: undefined,
      userId: B,
      input: { proposalId: PROPOSAL_ID },
      ctx: {} as never,
      deps,
    });
    expect(done).toMatchObject({
      success: true,
      effect: { applied: "verified" },
    });
    expect(
      await resolveTurnPersonality({ userId: B, pick: "proposed-one" })
    ).toMatchObject({ personality: { instructions: "From a proposal." } });
  });
});
