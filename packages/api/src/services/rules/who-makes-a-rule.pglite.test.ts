/**
 * Who makes a rule, by where it reaches: the whole pod, one space, or only
 * the person.
 *
 *   - a rule for the whole pod is made at once by a pod admin; anybody else's
 *     (a member's, their agent's) waits for a pod admin, is filed
 *     in no space, and is decided by a pod admin only: its maker's own yes and
 *     a space owner's are not enough;
 *   - a rule for a space asks the right to write in THAT space (the space the
 *     rule names, not the one the caller looks from);
 *   - a rule that is only the person's own needs nobody, and nobody else reads
 *     it.
 *
 * Real: the tRPC rule door, the rule door it calls, the gate, the approve door,
 * the review ladder, the executor and the tables. Stood in for: the event log
 * and the presence proof.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
const catalog = vi.hoisted(() => ({
  entry: null as null | Record<string, unknown>,
}));
vi.mock("../capabilities/marketplace-install.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookupCatalogEntry: async () => catalog.entry,
}));
vi.mock(
  "../capabilities/official-catalog-trust.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    admitOfficialDefinition: async () => ({ admitted: true }),
  })
);
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../services/presence/mode.js", async () =>
  (
    await import("../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { and, db, eq } from "@synap/database";
import { skills } from "@synap/database/schema";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../../routers/proposals.js";
import { skillsRouter } from "../../routers/skills.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { createRuleGoverned } from "./create.js";
import { updateRuleGoverned } from "./update.js";
import * as permissionCheck from "../../utils/permission-check.js";
import { countARun } from "../skills/count-a-run.js";
import { reconcileStandaloneConfigsToTemplates } from "../capabilities/reconcile-standalone-configs-to-templates.js";
import { isServedAsARule } from "./pod-wide.js";

const ids = (n: number) => Array.from({ length: n }, () => randomUUID());
/** In TEAM: ADMIN owns it, MATE writes, READER only reads. */
const [ADMIN, MATE, READER, OUTSIDER] = ids(4) as [
  string,
  string,
  string,
  string,
];
/** A pod admin, with no seat in TEAM. */
const [BOSS, POD_ADMIN_SPACE] = ids(2) as [string, string];
/** Agents: MATE's, BOSS's, and OUTSIDER's (its person has no seat in TEAM). */
const [MATES_AGENT, BOSSES_AGENT, OUTSIDERS_AGENT] = ids(3) as [
  string,
  string,
  string,
];
const [TEAM, READERS_OWN] = ids(2) as [string, string];

const WHOLE_POD = { kind: "pod" as const };
const IN_TEAM = { kind: "workspace" as const, workspaceId: TEAM };
const JUST_ME = { kind: "user" as const };

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // What a link's ON CONFLICT names.
  await h.client!.exec(linksUniqueEdgeDdl());
  for (const [id, type, maker] of [
    [ADMIN, "human", null],
    [MATE, "human", null],
    [READER, "human", null],
    [OUTSIDER, "human", null],
    [BOSS, "human", null],
    [MATES_AGENT, "agent", MATE],
    [BOSSES_AGENT, "agent", BOSS],
    [OUTSIDERS_AGENT, "agent", OUTSIDER],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, $3, $4)`,
      [id, `${id}@x.test`, type, maker]
    );
  for (const [id, name, owner] of [
    [TEAM, "Team", ADMIN],
    [READERS_OWN, "Mine", READER],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, owner]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Pod', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_SPACE, BOSS]
  );
  for (const [space, user, role] of [
    [POD_ADMIN_SPACE, BOSS, "owner"],
    [TEAM, ADMIN, "owner"],
    [TEAM, MATE, "editor"],
    [TEAM, READER, "viewer"],
    [READERS_OWN, READER, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from governance_rules;`);
  await h.client!.exec(`delete from proposals;`);
});

const caller = async (
  userId: string,
  lens: string | null,
  agentUserId: string | null = null
) =>
  skillsRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: lens,
    agentUserId,
  } as never);

/** A rule with nothing to run, under words nobody else has used. */
const words = () => `Replies go out in French ${randomUUID()}`;

/** Asked as `userId` looking from `lens`, through the tRPC rule door. */
const make = async (
  userId: string,
  scope: Record<string, unknown>,
  opts: {
    lens?: string | null;
    agent?: string;
    intent?: string;
    expiresAt?: string;
  } = {}
) =>
  (await caller(userId, opts.lens ?? null, opts.agent ?? null)).createRule({
    intent: opts.intent ?? words(),
    scope,
    ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
  } as never) as Promise<
    | { status: "created"; ruleId: string }
    | { status: "proposed"; proposalId: string }
    | { status: "denied"; reason: string }
  >;

const rulesOf = (intent: string) =>
  q<{
    id: string;
    scope: string;
    workspace_id: string | null;
    user_id: string;
    approved: boolean;
  }>(
    `select id, scope, workspace_id, user_id, approved from skills where category = 'rule' and body = $1`,
    [intent]
  );
const requestsOf = () =>
  q<{
    id: string;
    status: string;
    workspace_id: string | null;
    data: { data?: Record<string, unknown> };
  }>(
    `select id, status, workspace_id, data from proposals where target_type = 'rule' and proposal_type = 'create'`
  );

/** From the request's own page, which says which version it shows. */
const approve = async (userId: string, proposalId: string) => {
  const [row] = await q<{ n: number }>(
    `select jsonb_array_length(revision_history) as n from proposals where id = $1`,
    [proposalId]
  );
  return proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: null,
    } as never)
    .approve({ proposalId, expectedRevision: row!.n });
};
/** The verdict and its reason, as their own list says them. */
const verdictOf = async (userId: string, proposalId: string) => {
  const { items } = await proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: null,
    } as never)
    .list({ status: "pending", limit: 50 });
  return items
    .filter((p) => p.id === proposalId)
    .map((p) => ({ can: p.viewerCanReview, why: p.viewerCanReviewReason }));
};
/** Whether the request shows as theirs to decide, on their own list. */
const canDecide = async (userId: string, proposalId: string) => {
  const { items } = await proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId,
      workspaceId: null,
    } as never)
    .list({ status: "pending", limit: 50 });
  return items.filter((p) => p.id === proposalId).map((p) => p.viewerCanReview);
};

/**
 * The same verdict from the request's own page: a pod admin with no seat in the
 * space a request names opens it there (`assertProposalVisibleTo`), though it is
 * not on their list.
 */
const canDecideOnItsPage = async (userId: string, proposalId: string) =>
  (
    await proposalsRouter
      .createCaller({
        db: await h.init(),
        authenticated: true,
        userId,
        workspaceId: null,
      } as never)
      .get({ proposalId })
  ).viewerCanReview;

describe("a rule for the whole pod", () => {
  it("is made at once by a pod admin, for every space", async () => {
    const intent = words();
    const out = await make(BOSS, WHOLE_POD, { intent, lens: TEAM });
    expect(out.status).toBe("created");
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "pod", workspace_id: null, user_id: BOSS, approved: true },
    ]);
    expect(await requestsOf()).toEqual([]);
  });

  it.each([
    ["a member who writes in a space", MATE, TEAM],
    ["a member who only reads the space they look from", READER, TEAM],
    ["a space's owner", ADMIN, TEAM],
    ["a member looking from no space", MATE, null],
  ] as const)(
    "%s asks for it: nothing is made, a pod admin decides it, in no space",
    async (_who, person, lens) => {
      const intent = words();
      const out = await make(person, WHOLE_POD, { intent, lens });
      expect(out.status).toBe("proposed");
      expect(await rulesOf(intent)).toEqual([]);
      const [request, ...rest] = await requestsOf();
      expect(rest).toEqual([]);
      expect(request).toMatchObject({ status: "pending", workspace_id: null });
      expect(request!.data.data).toMatchObject({
        intent,
        scope: WHOLE_POD,
        forPodAdmin: true,
      });
      expect(await canDecide(BOSS, request!.id)).toEqual([true]);
      expect(await canDecide(person, request!.id)).toEqual([false]);
    }
  );

  it("a person's agent asks as its person does, and always asks", async () => {
    const intent = words();
    const out = await make(MATE, WHOLE_POD, {
      intent,
      lens: TEAM,
      agent: MATES_AGENT,
    });
    expect(out.status).toBe("proposed");
    expect(await rulesOf(intent)).toEqual([]);
    const [request] = await requestsOf();
    expect(request).toMatchObject({ workspace_id: null });
    expect(request!.data.data).toMatchObject({ forPodAdmin: true });
    // The reason is printed beside the verdict: a pod admin decides it.
    expect(await verdictOf(BOSS, request!.id)).toEqual([
      { can: true, why: "admin" },
    ]);
    expect(await canDecide(MATE, request!.id)).toEqual([false]);
  });

  it("a pod admin's agent keeps the governance it had: never made at once as the admin's own", async () => {
    const intent = words();
    const out = await make(BOSS, WHOLE_POD, {
      intent,
      agent: BOSSES_AGENT,
    });
    // An agent's rule is a request to its person, or a rule born off.
    if (out.status === "created") {
      expect(await rulesOf(intent)).toMatchObject([{ approved: false }]);
    } else {
      expect(out.status).toBe("proposed");
      expect(await rulesOf(intent)).toEqual([]);
    }
  });

  it("is made by the pod admin who approves the request, as the person it was asked for", async () => {
    const intent = words();
    const out = await make(MATE, WHOLE_POD, { intent, lens: TEAM });
    const { proposalId } = out as { proposalId: string };
    await approve(BOSS, proposalId);
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "pod", workspace_id: null, user_id: MATE, approved: true },
    ]);
  });

  it("is not approved by the one who asked, nor by a space's owner", async () => {
    const intent = words();
    const { proposalId } = (await make(MATE, WHOLE_POD, {
      intent,
      lens: TEAM,
    })) as { proposalId: string };
    for (const person of [MATE, ADMIN])
      await expect(approve(person, proposalId)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    expect(await rulesOf(intent)).toEqual([]);
    expect((await requestsOf())[0]).toMatchObject({ status: "pending" });
  });

  it("is a pod admin's to approve, whatever its payload names", async () => {
    // With no mark, and with a scope that reads as the pod's.
    const intent = words();
    const asked = async (scope: unknown) => {
      const id = randomUUID();
      await q(
        `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, agent_user_id, created_at, updated_at)
         values ($1, 'pending', 'rule', 'create', $2, $3::jsonb, '[]', '[]', $4, $5, $5, null, now(), now())`,
        [
          id,
          randomUUID(),
          JSON.stringify({
            sourceId: MATE,
            data: { intent, ...(scope === undefined ? {} : { scope }) },
          }),
          TEAM,
          MATE,
        ]
      );
      return id;
    };
    for (const scope of [WHOLE_POD, { kind: "everyone" }, undefined]) {
      const request = await asked(scope);
      await expect(approve(ADMIN, request)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(approve(MATE, request)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await rulesOf(intent)).toEqual([]);
      expect(await canDecideOnItsPage(BOSS, request)).toBe(true);
    }
    await approve(BOSS, await asked(WHOLE_POD));
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "pod", workspace_id: null, user_id: MATE },
    ]);
  });

  it("is refused, and nothing is filed, where a request is being applied by somebody who is not a pod admin", async () => {
    const intent = words();
    const out = await createRuleGoverned({
      userId: MATE,
      ownerUserId: MATE,
      workspaceId: TEAM,
      intent,
      scope: WHOLE_POD,
    });
    expect(out).toMatchObject({ status: "denied" });
    expect(await rulesOf(intent)).toEqual([]);
    expect(await requestsOf()).toEqual([]);
  });

  it("a request already waiting keeps the decision of a pod admin whichever space it names", async () => {
    // A request with no mark, named in a space.
    const intent = words();
    const id = randomUUID();
    await q(
      `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, agent_user_id, created_at, updated_at)
       values ($1, 'pending', 'rule', 'create', $2, $3::jsonb, '[]', '[]', $4, $5, $5, $6, now(), now())`,
      [
        id,
        randomUUID(),
        JSON.stringify({
          sourceId: MATE,
          data: { intent, scope: WHOLE_POD, automationIds: [] },
        }),
        TEAM,
        MATE,
        MATES_AGENT,
      ]
    );
    expect(await canDecide(ADMIN, id)).toEqual([false]);
    expect(await canDecideOnItsPage(BOSS, id)).toBe(true);
  });
});

describe("a rule for the whole pod, once it is made, changes only by a pod admin", () => {
  /** MATE's, made through a pod admin's yes. */
  const theirs = async () => {
    const intent = words();
    const { proposalId } = (await make(MATE, WHOLE_POD, {
      intent,
      lens: TEAM,
    })) as { proposalId: string };
    await approve(BOSS, proposalId);
    await h.client!.exec(`delete from proposals;`);
    const [rule] = await rulesOf(intent);
    return { intent, id: rule!.id };
  };
  const body = async (id: string) =>
    (
      await q<{ body: string }>(`select body from skills where id = $1`, [id])
    )[0]!.body;
  const draftOf = async (id: string) =>
    (
      await q<{ d: string | null }>(
        `select metadata->'rule'->>'draft' as d from skills where id = $1`,
        [id]
      )
    )[0]!.d;

  it("its own person's new words are a request, decided by a pod admin only", async () => {
    const { intent, id } = await theirs();
    const out = await (
      await caller(MATE, null)
    ).updateRule({ id, intent: `${intent} again`, scope: WHOLE_POD } as never);
    expect(out).toMatchObject({ status: "proposed" });
    expect(await body(id)).toBe(intent);
    const [request] = await q<{ id: string }>(
      `select id from proposals where target_type = 'rule' and proposal_type = 'update'`
    );
    expect(await canDecide(BOSS, request!.id)).toEqual([true]);
    expect(await canDecide(MATE, request!.id)).toEqual([false]);
    await expect(approve(MATE, request!.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await approve(BOSS, request!.id);
    expect(await body(id)).toBe(`${intent} again`);
  });

  it("its own person turns it off at once, and turning it on again is a request", async () => {
    const { intent, id } = await theirs();
    const edit = async (draft: boolean) =>
      (await caller(MATE, null)).updateRule({
        id,
        intent,
        scope: WHOLE_POD,
        draft,
      } as never);
    expect(await edit(true)).toMatchObject({ status: "updated" });
    expect(await draftOf(id)).toBe("true");
    expect(await edit(false)).toMatchObject({ status: "proposed" });
    expect(await draftOf(id)).toBe("true");
  });

  /** Runs `between` after the edit was judged and before anything is written. */
  const pausedWhile = async (id: string, intent: string, between: string) => {
    const real = permissionCheck.checkPermissionOrPropose;
    const spy = vi
      .spyOn(permissionCheck, "checkPermissionOrPropose")
      .mockImplementation(async (...args) => {
        await q(between, [id]);
        return real(...args);
      });
    try {
      return await (
        await caller(MATE, null)
      ).updateRule({ id, intent, scope: WHOLE_POD, draft: true } as never);
    } finally {
      spy.mockRestore();
    }
  };

  it("the words a pod admin wrote meanwhile survive their maker's pause", async () => {
    const { intent, id } = await theirs();
    const out = await pausedWhile(
      id,
      intent,
      `update skills set body = 'Words a pod admin chose', description = 'Words a pod admin chose' where id = $1`
    );
    expect(out).toMatchObject({ status: "denied" });
    expect(await body(id)).toBe("Words a pod admin chose");
    expect(await draftOf(id)).toBeNull();
  });

  it("a stale edit leaves the rule's automations as they were", async () => {
    const { intent, id } = await theirs();
    const automation = randomUUID();
    await q(
      `insert into automations (id, created_by, name, trigger_type, status, metadata) values ($1, $2, 'Its behaviour', 'event', 'active', $3::jsonb)`,
      [automation, MATE, JSON.stringify({ ruleId: id, kind: "rule" })]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1, 'skill', $2, 'automation', $3, 'activates')`,
      [randomUUID(), id, automation]
    );
    const out = await pausedWhile(
      id,
      intent,
      `update skills set body = 'Words a pod admin chose' where id = $1`
    );
    expect(out).toMatchObject({ status: "denied" });
    expect(
      await q(`select status from automations where id = $1`, [automation])
    ).toEqual([{ status: "active" }]);
    // The same pause with nothing in between goes through and retires it.
    const again = await (
      await caller(MATE, null)
    ).updateRule({
      id,
      intent: "Words a pod admin chose",
      scope: WHOLE_POD,
      draft: true,
    } as never);
    expect(again).toMatchObject({ status: "updated" });
    expect(
      await q(`select status from automations where id = $1`, [automation])
    ).toEqual([{ status: "archived" }]);
  });

  it("a pod admin changes it at once", async () => {
    const { intent, id } = await theirs();
    expect(
      await (
        await caller(BOSS, null)
      ).updateRule({
        id,
        intent: `${intent} again`,
        scope: WHOLE_POD,
      } as never)
    ).toMatchObject({ status: "updated" });
  });

  it("its words changed as a skill are a request too, applied by the approving pod admin", async () => {
    const { intent, id } = await theirs();
    const out = await (
      await caller(MATE, null)
    ).update({ id, body: `${intent} as a skill` } as never);
    expect(out).toMatchObject({ status: "proposed" });
    expect(await body(id)).toBe(intent);
    const [request] = await q<{ id: string }>(
      `select id from proposals where target_type = 'skill' and proposal_type = 'update'`
    );
    expect(await canDecide(BOSS, request!.id)).toEqual([true]);
    expect(await canDecide(MATE, request!.id)).toEqual([false]);
    for (const person of [MATE, ADMIN])
      await expect(approve(person, request!.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    expect(await body(id)).toBe(intent);
    await approve(BOSS, request!.id);
    expect(await body(id)).toBe(`${intent} as a skill`);
  });

  it("a later review date is a request; an earlier one is its own person's, at once; anybody else's is refused", async () => {
    const intent = words();
    const { proposalId } = (await make(MATE, WHOLE_POD, {
      intent,
      lens: TEAM,
      expiresAt: "2099-06-01T00:00:00.000Z",
    })) as { proposalId: string };
    await approve(BOSS, proposalId);
    const [{ id }] = await rulesOf(intent);
    const renew = async (person: string, expiresAt: string | null) =>
      (await caller(person, null)).renewRule({ id, expiresAt } as never);
    expect(await renew(MATE, "2099-09-01T00:00:00.000Z")).toMatchObject({
      status: "proposed",
    });
    expect(await renew(MATE, null)).toMatchObject({ status: "proposed" });
    await expect(
      renew(READER, "2099-03-01T00:00:00.000Z")
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await renew(MATE, "2099-03-01T00:00:00.000Z")).toMatchObject({
      status: "updated",
    });
    expect(await renew(BOSS, "2099-12-01T00:00:00.000Z")).toMatchObject({
      status: "updated",
    });
  });
});

describe("an agent is judged with the space it works in", () => {
  /** The pod lets the agent make rules; the space says it asks first. */
  const spaceAsksFirst = async (
    agent: string,
    spaceVerdict: "propose" | "deny" | null = "propose"
  ) => {
    await q(`delete from governance_rules where agent_user_id = $1`, [agent]);
    for (const [scope, space, verdict] of [
      ["pod", null, "auto"],
      ...(spaceVerdict ? [["workspace", TEAM, spaceVerdict] as const] : []),
    ] as const)
      await q(
        `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by)
         values ($1, 'agent', $2, $3, $4, 'action', 'rule.create', $5, $6)`,
        [randomUUID(), agent, scope, space, verdict, BOSS]
      );
  };

  it("an agent's rule that is only its person's own asks where the space asks first", async () => {
    await spaceAsksFirst(MATES_AGENT);
    const out = await make(MATE, JUST_ME, {
      lens: TEAM,
      agent: MATES_AGENT,
    });
    expect(out.status).toBe("proposed");
  });

  it("the same agent with no rule from the space makes its own rule at once: it is the space's rule that decides", async () => {
    await spaceAsksFirst(MATES_AGENT);
    await q(
      `delete from governance_rules where agent_user_id = $1 and scope_kind = 'workspace'`,
      [MATES_AGENT]
    );
    const out = await make(MATE, JUST_ME, {
      lens: TEAM,
      agent: MATES_AGENT,
    });
    expect(out.status).toBe("created");
  });

  it.each([
    ["never", "deny", "denied", 0],
    ["asks first", "propose", "proposed", 1],
    ["has no rule for it", null, "proposed", 1],
  ] as const)(
    "a member's agent's rule for the whole pod, from a space that %s: %s",
    async (_what, spaceVerdict, status, filed) => {
      await spaceAsksFirst(MATES_AGENT, spaceVerdict);
      const intent = words();
      const out = await make(MATE, WHOLE_POD, {
        intent,
        lens: TEAM,
        agent: MATES_AGENT,
      });
      expect(out.status).toBe(status);
      expect(await rulesOf(intent)).toEqual([]);
      const requests = await requestsOf();
      expect(requests).toHaveLength(filed);
      if (filed) expect(requests[0]).toMatchObject({ workspace_id: null });
    }
  );

  it("a pod admin's agent's rule for the whole pod asks where the space asks first", async () => {
    await spaceAsksFirst(BOSSES_AGENT);
    // Its person holds a seat in the space it works in: the agent acts through it.
    const seat = randomUUID();
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [seat, TEAM, BOSS]
    );
    try {
      const intent = words();
      const out = await make(BOSS, WHOLE_POD, {
        intent,
        lens: TEAM,
        agent: BOSSES_AGENT,
      });
      expect(out).toMatchObject({ status: "proposed" });
      expect(await rulesOf(intent)).toEqual([]);
    } finally {
      await q(`delete from workspace_members where id = $1`, [seat]);
    }
  });
});

describe("a rule for a space", () => {
  it("is made at once by somebody who writes there", async () => {
    const intent = words();
    const out = await make(MATE, IN_TEAM, { intent });
    expect(out.status).toBe("created");
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "workspace", workspace_id: TEAM, user_id: MATE },
    ]);
  });

  it("is asked of the space it names, not the one the caller looks from", async () => {
    // READER owns READERS_OWN and only reads TEAM.
    const intent = words();
    const out = await make(READER, IN_TEAM, { intent, lens: READERS_OWN });
    expect(out.status).toBe("proposed");
    expect(await rulesOf(intent)).toEqual([]);
    expect((await requestsOf())[0]).toMatchObject({ workspace_id: TEAM });
  });

  it("is asked of the space it names when it names none but the one the caller looks from", async () => {
    const intent = words();
    const out = await make(
      READER,
      { kind: "workspace" },
      { intent, lens: TEAM }
    );
    expect(out.status).toBe("proposed");
    expect(await rulesOf(intent)).toEqual([]);
  });

  it("goes to the space's own reviewers", async () => {
    const intent = words();
    await make(READER, IN_TEAM, { intent, lens: TEAM });
    const [request] = await requestsOf();
    expect(await canDecide(ADMIN, request!.id)).toEqual([true]);
    expect(await canDecide(READER, request!.id)).toEqual([false]);
  });

  it("is refused to somebody with no seat there, and nothing is filed", async () => {
    const intent = words();
    const out = await make(OUTSIDER, IN_TEAM, { intent });
    expect(out.status).toBe("denied");
    expect(await rulesOf(intent)).toEqual([]);
    expect(await requestsOf()).toEqual([]);
  });

  it("is refused to an agent whose person has no seat there", async () => {
    const intent = words();
    const out = await make(OUTSIDER, IN_TEAM, {
      intent,
      agent: OUTSIDERS_AGENT,
    });
    expect(out.status).toBe("denied");
    expect(await rulesOf(intent)).toEqual([]);
    expect(await requestsOf()).toEqual([]);
  });

  it("is asked by an agent of its person's right there: it proposes", async () => {
    const intent = words();
    const out = await make(MATE, IN_TEAM, { intent, agent: MATES_AGENT });
    expect(out.status).toBe("proposed");
    expect(await rulesOf(intent)).toEqual([]);
    expect((await requestsOf())[0]).toMatchObject({ workspace_id: TEAM });
  });

  it("names a space, or is refused and nothing is made", async () => {
    const intent = words();
    const out = await make(MATE, { kind: "workspace" }, { intent });
    expect(out).toMatchObject({ status: "denied" });
    expect(await rulesOf(intent)).toEqual([]);
    expect(await requestsOf()).toEqual([]);
  });
});

describe("a rule that is only the person's own", () => {
  it.each([
    ["a member who only reads the space they look from", READER, TEAM],
    ["a member looking from no space", MATE, null],
    ["somebody with no seat in the space they look from", OUTSIDER, TEAM],
  ] as const)(
    "is made at once by %s, and read by nobody else",
    async (_who, person, lens) => {
      const intent = words();
      const out = await make(person, JUST_ME, { intent, lens });
      expect(out.status).toBe("created");
      const [rule] = await rulesOf(intent);
      expect(rule).toMatchObject({
        scope: "user",
        workspace_id: null,
        user_id: person,
      });
      expect(await requestsOf()).toEqual([]);
      const readBy = async (userId: string) =>
        (
          await db
            .select({ id: skills.id })
            .from(skills)
            .where(
              and(
                eq(skills.id, rule!.id),
                visibleSkillsWhere(userId, TEAM, { includeExpired: true })
              )
            )
        ).map((r) => r.id);
      expect(await readBy(person)).toEqual([rule!.id]);
      expect(await readBy(ADMIN)).toEqual([]);
      expect(await readBy(BOSS)).toEqual([]);
    }
  );

  it("is an agent's request to its person, as any agent's rule", async () => {
    const intent = words();
    const out = await make(MATE, JUST_ME, { intent, agent: MATES_AGENT });
    expect(out.status).toBe("proposed");
    expect(await rulesOf(intent)).toEqual([]);
  });

  it("stays the person's own when they ask to make it the whole pod's: that is a request to a pod admin", async () => {
    const intent = words();
    const made = await make(MATE, JUST_ME, { intent });
    const { ruleId } = made as { ruleId: string };
    const out = await (
      await caller(MATE, null)
    ).updateRule({
      id: ruleId,
      intent,
      scope: WHOLE_POD,
    } as never);
    expect(out).toMatchObject({ status: "proposed" });
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "user", user_id: MATE },
    ]);
    // A pod admin decides it, and the request goes all the way through.
    const [request] = await q<{ id: string }>(
      `select id from proposals where target_type = 'rule' and proposal_type = 'update' and status = 'pending'`
    );
    await approve(BOSS, request!.id);
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "pod", user_id: MATE },
    ]);
  });

  it("a pod admin reaches a person's own rule only through that person's request", async () => {
    const intent = words();
    const { ruleId } = (await make(MATE, JUST_ME, { intent })) as {
      ruleId: string;
    };
    // Asked directly, with no request: nothing is found, nothing changes.
    await (
      await caller(BOSS, null)
    )
      .updateRule({ id: ruleId, intent, scope: WHOLE_POD } as never)
      .catch(() => undefined);
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "user", user_id: MATE },
    ]);
    // Applied as somebody else's request: the rule is not its person's.
    const out = await updateRuleGoverned({
      userId: BOSS,
      ownerUserId: OUTSIDER,
      ruleId,
      workspaceId: null,
      intent,
      scope: WHOLE_POD,
    } as never);
    expect(out).toMatchObject({ status: "not_found" });
    expect(await rulesOf(intent)).toMatchObject([
      { scope: "user", user_id: MATE },
    ]);
  });
});

describe("a rule made as a skill", () => {
  it("for the whole pod is a pod admin's, made new or out of a skill", async () => {
    await expect(
      (await caller(MATE, TEAM)).create({
        name: `rule-${randomUUID()}`,
        description: "Answer in French.",
        body: "Answer in French.",
        category: "rule",
        scope: "pod",
      } as never)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const [skill] = await q<{ id: string }>(
      `insert into skills (id, user_id, name, body, kind, scope, approved, status)
       values ($1, $2, 'Mine', 'Answer in French.', 'instruction', 'pod', true, 'active') returning id`,
      [randomUUID(), MATE]
    );
    await expect(
      (await caller(MATE, TEAM)).update({
        id: skill!.id,
        category: "rule",
      } as never)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      await q(`select category from skills where id = $1`, [skill!.id])
    ).toEqual([{ category: null }]);
  });
});

describe("what every agent of the pod reads is judged as the pod serves it", () => {
  /** A pod-wide row of MATE's that is a rule by what it carries, not by its category. */
  const served = async (
    carries: "slug" | "block" | "category" | "autoLoad"
  ) => {
    const [row] = await q<{ id: string }>(
      `insert into skills (id, user_id, name, body, kind, scope, approved, status, slug, category, metadata)
       values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active', $4, $5, $6::jsonb) returning id`,
      [
        randomUUID(),
        MATE,
        `Mine ${randomUUID()}`,
        carries === "slug" ? `rules/${randomUUID()}` : null,
        carries === "category" ? "rule" : null,
        carries === "block"
          ? JSON.stringify({ rule: { intent: "Answer in French." } })
          : carries === "autoLoad"
            ? JSON.stringify({ autoLoad: true })
            : "{}",
      ]
    );
    return row!.id;
  };
  const bodyOf = async (id: string) =>
    (
      await q<{ body: string }>(`select body from skills where id = $1`, [id])
    )[0]!.body;

  it.each(["slug", "block", "category", "autoLoad"] as const)(
    "a pod-wide row that is a rule by its %s is changed by a pod admin only",
    async (carries) => {
      const id = await served(carries);
      const out = await (
        await caller(MATE, null)
      ).update({ id, body: "Answer in German." } as never);
      expect(out).toMatchObject({ status: "proposed" });
      expect(await bodyOf(id)).toBe("Answer in French.");
      const [request] = await q<{ id: string }>(
        `select id from proposals where target_type = 'skill' and proposal_type = 'update'`
      );
      expect(await canDecide(MATE, request!.id)).toEqual([false]);
      await approve(BOSS, request!.id);
      expect(await bodyOf(id)).toBe("Answer in German.");
    }
  );

  it("an ordinary pod-wide skill does not become a rule by its block, its category or its reach", async () => {
    const [plain] = await q<{ id: string }>(
      `insert into skills (id, user_id, name, body, kind, scope, approved, status)
       values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active') returning id`,
      [randomUUID(), MATE, `Plain ${randomUUID()}`]
    );
    await expect(
      (await caller(MATE, null)).update({
        id: plain!.id,
        metadata: { rule: { intent: "Answer in German." } },
      } as never)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      await q(`select metadata from skills where id = $1`, [plain!.id])
    ).toEqual([{ metadata: {} }]);
    // One of the person's own may be made a rule, but not then taken to the whole pod.
    const [own] = await q<{ id: string }>(
      `insert into skills (id, user_id, name, body, kind, scope, approved, status)
       values ($1, $2, $3, 'Answer in French.', 'instruction', 'user', true, 'active') returning id`,
      [randomUUID(), MATE, `Own ${randomUUID()}`]
    );
    await expect(
      (await caller(MATE, null)).update({
        id: own!.id,
        metadata: { rule: { intent: "Answer in German." } },
        scope: "pod",
      } as never)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an ordinary pod-wide skill is not made one read in every turn by its author", async () => {
    const [plain] = await q<{ id: string }>(
      `insert into skills (id, user_id, name, body, kind, scope, approved, status)
       values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active') returning id`,
      [randomUUID(), MATE, `Plain ${randomUUID()}`]
    );
    await expect(
      (await caller(MATE, null)).update({
        id: plain!.id,
        body: "Answer in German.",
        everyTurn: true,
      } as never)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("its own person takes away at once: keeping it to themselves, or not loading it every turn; package bookkeeping is no edit", async () => {
    const asked = async (
      patch: Record<string, unknown>,
      carries: "autoLoad" | "category" = "category"
    ) => {
      const id = await served(carries);
      const out = await (
        await caller(MATE, null)
      ).update({ id, ...patch } as never);
      return { id, out };
    };
    const kept = await asked({ scope: "user" });
    expect(kept.out).not.toMatchObject({ status: "proposed" });
    expect(
      await q(`select scope from skills where id = $1`, [kept.id])
    ).toEqual([{ scope: "user" }]);
    const off = await asked({ everyTurn: false }, "autoLoad");
    expect(off.out).not.toMatchObject({ status: "proposed" });
    // Where the package it comes from stands: the same package, or none.
    const fromPackage = await served("category");
    await q(
      `update skills set metadata = metadata || '{"marketSource":{"packageSlug":"pkg-a","packageVersion":"1"}}'::jsonb where id = $1`,
      [fromPackage]
    );
    const stamped = await (
      await caller(MATE, null)
    ).update({
      id: fromPackage,
      metadata: { marketSource: { packageSlug: "pkg-a", packageVersion: "2" } },
    } as never);
    expect(stamped).not.toMatchObject({ status: "proposed" });
    const unlinked = await asked({ metadata: { marketSource: null } });
    expect(unlinked.out).not.toMatchObject({ status: "proposed" });
    // Another package is a change of where it is read from: a request.
    const moved = await (
      await caller(MATE, null)
    ).update({
      id: fromPackage,
      metadata: { marketSource: { packageSlug: "pkg-b" } },
    } as never);
    expect(moved).toMatchObject({ status: "proposed" });
    // Anything that adds alongside it is still a request.
    const more = await asked({ scope: "user", body: "Answer in German." });
    expect(more.out).toMatchObject({ status: "proposed" });
  });

  it("tools are added to it by a pod admin only; its person may take them away", async () => {
    const id = await served("category");
    const tool = randomUUID();
    const setTools = async (person: string, toolIds: string[]) =>
      (await caller(person, null)).setRequiredTools({
        skillId: id,
        toolIds,
      } as never);
    await expect(setTools(MATE, [tool])).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      await q(
        `select 1 from links where from_id = $1 and link_type = 'requires'`,
        [id]
      )
    ).toEqual([]);
    await expect(setTools(MATE, [])).resolves.toMatchObject({ skillId: id });
  });

  it("an undo that puts words back on it is a pod admin's, whoever owns the row", async () => {
    const id = await served("category");
    const { notTheirsToUndo } =
      await import("../reversibility/theirs-to-undo.js");
    const target = {
      kind: "row_patch",
      table: "skill",
      id,
      before: { body: "Answer in French, always." },
      after: { body: "Answer in French." },
    } as never;
    const refused = async (userId: string) =>
      (
        await notTheirsToUndo(db, [target], {
          userId,
          sourceProposalId: null,
        })
      ).size;
    expect(await refused(MATE)).toBe(1);
    expect(await refused(BOSS)).toBe(0);
  });

  it("its own person can always delete it, which is the one way to switch a prose rule off", async () => {
    const intent = words();
    const { proposalId } = (await make(MATE, WHOLE_POD, {
      intent,
      lens: TEAM,
    })) as { proposalId: string };
    await approve(BOSS, proposalId);
    const [{ id }] = await rulesOf(intent);
    await (await caller(MATE, null)).delete({ id } as never);
    expect(await rulesOf(intent)).toEqual([]);
  });

  it("a worker a pod admin approved is paused at once by the member whose it is, as the worker door pauses it", async () => {
    const intent = words();
    const seed = {
      template: `worker:${randomUUID()}`,
      key: "run:project-1",
      hash: "h1",
    };
    const asked = await createRuleGoverned({
      userId: MATE,
      workspaceId: TEAM,
      intent,
      scope: { kind: "pod", projectId: randomUUID() },
      seed,
      auditSource: "playbook-worker",
    } as never);
    expect(asked).toMatchObject({ status: "proposed" });
    await approve(BOSS, (asked as { proposalId: string }).proposalId);
    await h.client!.exec(`delete from proposals;`);
    const [{ id, scope }] = await q<{ id: string; scope: unknown }>(
      `select id, metadata->'rule'->'scope' as scope from skills where category = 'rule' and body = $1`,
      [intent]
    );
    // What `setWorkerPaused` sends: the stored words and scope, draft on.
    const pause = (paused: boolean) =>
      updateRuleGoverned({
        userId: MATE,
        ruleId: id,
        workspaceId: null,
        intent,
        scope: scope as never,
        draft: paused,
        auditSource: "playbook-worker",
      } as never);
    expect(await pause(true)).toMatchObject({ status: "updated" });
    expect(await requestsOf()).toEqual([]);
    expect(
      await q(
        `select metadata->'rule'->>'draft' as d from skills where id = $1`,
        [id]
      )
    ).toEqual([{ d: "true" }]);
    // Switching it on again is the request.
    expect(await pause(false)).toMatchObject({ status: "proposed" });
  });

  it("a rule filed as a draft is approved into a draft", async () => {
    const intent = words();
    const asked = await createRuleGoverned({
      userId: MATE,
      workspaceId: TEAM,
      intent,
      scope: WHOLE_POD,
      draft: true,
    } as never);
    expect(asked).toMatchObject({ status: "proposed" });
    await approve(BOSS, (asked as { proposalId: string }).proposalId);
    const [rule] = await q<{ d: string | null }>(
      `select metadata->'rule'->>'draft' as d from skills where category = 'rule' and body = $1`,
      [intent]
    );
    expect(rule!.d).toBe("true");
  });

  it("the pod's own pass keeps a space's rule in its space, whatever scope it is handed", async () => {
    const intent = words();
    const made = await make(ADMIN, IN_TEAM, { intent, lens: TEAM });
    expect(made).toMatchObject({ status: "created" });
    const out = await updateRuleGoverned({
      userId: ADMIN,
      ruleId: (made as { ruleId: string }).ruleId,
      workspaceId: TEAM,
      intent,
      scope: WHOLE_POD,
      keptByThePod: true,
    } as never);
    expect(out).toMatchObject({ status: "denied" });
    expect(await rulesOf(intent)).toMatchObject([{ scope: "workspace" }]);
  });

  it("what a package source carries does not make a row served, and pointing the row at another package is an edit", async () => {
    const id = await served("category");
    await q(
      `update skills set metadata = '{"marketSource":{"packageSlug":"pkg"}}'::jsonb where id = $1`,
      [id]
    );
    const edit = async (marketSource: unknown) =>
      (await caller(MATE, null)).update({
        id,
        metadata: { marketSource },
      } as never);
    // The same package, bookkeeping: at once, whatever else it holds.
    expect(
      await edit({
        packageSlug: "pkg",
        packageVersion: "2.0.0",
        baseline: { body: "x" },
        saidNo: ["body"],
      })
    ).not.toMatchObject({ status: "proposed" });
    // Another package: a request.
    expect(await edit({ packageSlug: "other" })).toMatchObject({
      status: "proposed",
    });
    // A flag or a rule block inside it serves nothing.
    const [plain] = await q<{ id: string }>(
      `insert into skills (id, user_id, name, body, kind, scope, approved, status, metadata)
       values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active', '{"marketSource":{"packageSlug":"pkg"}}'::jsonb) returning id`,
      [randomUUID(), MATE, `Plain ${randomUUID()}`]
    );
    await (
      await caller(MATE, null)
    ).update({
      id: plain!.id,
      metadata: {
        marketSource: {
          packageSlug: "pkg",
          autoLoad: true,
          rule: { intent: "Answer in German." },
        },
      },
    } as never);
    const [row] = await q<Record<string, unknown>>(
      `select category, slug, metadata, always_on as "alwaysOn" from skills where id = $1`,
      [plain!.id]
    );
    expect(isServedAsARule(row as never)).toBe(false);
  });

  describe("the package reconcile over a non-admin's every-turn skill for the whole pod", () => {
    const installed = async (body: string, catalogBody = "catalog body") => {
      const [row] = await q<{ id: string }>(
        `insert into skills (id, user_id, name, body, kind, scope, approved, status, metadata)
         values ($1, $2, 'Facecam edit', $3, 'instruction', 'pod', true, 'active', $4::jsonb) returning id`,
        [
          randomUUID(),
          MATE,
          body,
          JSON.stringify({
            autoLoad: true,
            marketSource: {
              packageSlug: "facecam-edit",
              packageVersion: "h-1",
              installedAt: "2026-10-01T00:00:00.000Z",
              baseline: { body: "installed body" },
            },
          }),
        ]
      );
      catalog.entry = {
        source: "https://cp.example",
        version: "h-2",
        definition: { skill: { name: "Facecam edit", body: catalogBody } },
      };
      return row!.id;
    };
    const waiting = async (id: string) =>
      q(
        `select id from proposals where target_id = $1 and proposal_type = 'update' and status = 'pending'`,
        [id]
      );

    it("stamping its version, twice, files nothing", async () => {
      // Their own words, and the catalog's words unchanged since the install:
      // nothing to write but the version.
      const id = await installed("my own words", "installed body");
      for (let i = 0; i < 2; i++)
        await reconcileStandaloneConfigsToTemplates({ ids: [id] });
      expect(await waiting(id)).toEqual([]);
      const [row] = await q<{
        metadata: { marketSource: { packageVersion: string } };
      }>(`select metadata from skills where id = $1`, [id]);
      expect(row!.metadata.marketSource.packageVersion).toBe("h-2");
    });

    it("an operator's pass that changes the words files one request, not one per pass", async () => {
      const id = await installed("installed body");
      for (let i = 0; i < 3; i++)
        await reconcileStandaloneConfigsToTemplates({
          ids: [id],
          receipt: { source: "person", userId: BOSS },
        });
      expect(await waiting(id)).toHaveLength(1);
      expect(await q(`select body from skills where id = $1`, [id])).toEqual([
        { body: "installed body" },
      ]);
    });
  });

  it("a run counts itself on the row as it is now, not as it was when the run began", async () => {
    const id = await served("category");
    await q(
      `update skills set metadata = '{"note":"edited during the run"}'::jsonb where id = $1`,
      [id]
    );
    await countARun(id);
    await countARun(id);
    const [row] = await q<{ metadata: Record<string, unknown> }>(
      `select metadata from skills where id = $1`,
      [id]
    );
    expect(row!.metadata).toMatchObject({
      note: "edited during the run",
      executionCount: 2,
    });
  });

  it.each([['"x"'], ["3.5"], ["null"], ['{"a":1}'], ["7"]])(
    "a run counts whatever the stored count is (%s): anything but a whole number counts as 0",
    async (stored) => {
      const id = await served("category");
      await q(
        `update skills set metadata = jsonb_build_object('executionCount', $2::text::jsonb) where id = $1`,
        [id, stored]
      );
      await countARun(id);
      const [row] = await q<{ n: number }>(
        `select (metadata->>'executionCount')::int as n from skills where id = $1`,
        [id]
      );
      expect(row!.n).toBe(stored === "7" ? 8 : 1);
    }
  );

  describe("a skill with agent types is edited and replayed like any other", () => {
    const withTypes = async () => {
      const [row] = await q<{ id: string }>(
        `insert into skills (id, user_id, name, body, kind, scope, approved, status, metadata, agent_types)
         values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active', '{}'::jsonb, '["coder","writer"]'::jsonb) returning id`,
        [randomUUID(), MATE, `Typed ${randomUUID()}`]
      );
      return row!.id;
    };
    it("an ordinary edit goes through", async () => {
      const id = await withTypes();
      await (
        await caller(MATE, null)
      ).update({ id, body: "Answer in German." } as never);
      expect(await q(`select body from skills where id = $1`, [id])).toEqual([
        { body: "Answer in German." },
      ]);
    });
    it("an approval replay goes through", async () => {
      const [row] = await q<{ id: string }>(
        `insert into skills (id, user_id, name, body, kind, scope, approved, status, category, metadata, agent_types)
         values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active', 'rule', '{}'::jsonb, '["coder","writer"]'::jsonb) returning id`,
        [randomUUID(), MATE, `Typed rule ${randomUUID()}`]
      );
      const id = row!.id;
      const out = await (
        await caller(MATE, null)
      ).update({ id, body: "Answer in German." } as never);
      expect(out).toMatchObject({ status: "proposed" });
      const [request] = await q<{ id: string }>(
        `select id from proposals where target_type = 'skill' and proposal_type = 'update'`
      );
      await approve(BOSS, request!.id);
      expect(await q(`select body from skills where id = $1`, [id])).toEqual([
        { body: "Answer in German." },
      ]);
    });
    it("agent types that really changed meanwhile give the conflict", async () => {
      const id = await withTypes();
      const real = permissionCheck.checkPermissionOrPropose;
      const spy = vi
        .spyOn(permissionCheck, "checkPermissionOrPropose")
        .mockImplementation(async (...args) => {
          await q(
            `update skills set agent_types = '["coder"]'::jsonb where id = $1`,
            [id]
          );
          return real(...args);
        });
      try {
        await expect(
          (await caller(MATE, null)).update({
            id,
            body: "Answer in German.",
          } as never)
        ).rejects.toMatchObject({ code: "CONFLICT" });
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("an edit is written only over the row it was judged on", () => {
    const plain = async () => {
      const [row] = await q<{ id: string }>(
        `insert into skills (id, user_id, name, body, kind, scope, approved, status, metadata)
         values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active', '{}'::jsonb) returning id`,
        [randomUUID(), MATE, `Plain ${randomUUID()}`]
      );
      return row!.id;
    };
    /** Runs `between` after the edit was judged and before it is written. */
    const editing = async (id: string, between: string) => {
      const real = permissionCheck.checkPermissionOrPropose;
      const spy = vi
        .spyOn(permissionCheck, "checkPermissionOrPropose")
        .mockImplementation(async (...args) => {
          await q(between, [id]);
          return real(...args);
        });
      try {
        return await (
          await caller(MATE, null)
        ).update({ id, body: "Answer in German." } as never);
      } finally {
        spy.mockRestore();
      }
    };

    it("what was judged changed meanwhile: nothing is written", async () => {
      const id = await plain();
      await expect(
        editing(
          id,
          `update skills set metadata = '{"autoLoad":true}'::jsonb where id = $1`
        )
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await q(`select body from skills where id = $1`, [id])).toEqual([
        { body: "Answer in French." },
      ]);
    });

    it("the words or the name it judged changed meanwhile: nothing is written", async () => {
      const id = await plain();
      await expect(
        editing(
          id,
          `update skills set name = 'Renamed meanwhile' where id = $1`
        )
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await q(`select body from skills where id = $1`, [id])).toEqual([
        { body: "Answer in French." },
      ]);
    });

    it("only a run's counters or a package's bookkeeping changed meanwhile: it is written", async () => {
      const id = await plain();
      await editing(
        id,
        `update skills set metadata = '{"executionCount":3,"marketSource":{"slug":"x"}}'::jsonb where id = $1`
      );
      expect(
        await q(`select body, metadata from skills where id = $1`, [id])
      ).toEqual([
        {
          body: "Answer in German.",
          metadata: { executionCount: 3, marketSource: { slug: "x" } },
        },
      ]);
    });
  });

  it("saving the words it already has is not a request", async () => {
    const intent = words();
    const { proposalId } = (await make(MATE, WHOLE_POD, {
      intent,
      lens: TEAM,
    })) as { proposalId: string };
    await approve(BOSS, proposalId);
    const [{ id }] = await rulesOf(intent);
    await h.client!.exec(`delete from proposals;`);
    expect(
      await (
        await caller(MATE, null)
      ).updateRule({ id, intent, scope: WHOLE_POD } as never)
    ).toMatchObject({ status: "updated" });
    expect(await requestsOf()).toEqual([]);
  });

  it("a sentence is compared by what it says, not by the order its keys come back in, and only an automation that is new adds", async () => {
    const { addsToWhatAgentsDo } = await import("./update.js");
    const automation = randomUUID();
    const id = await served("category");
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1, 'skill', $2, 'automation', $3, 'activates')`,
      [randomUUID(), id, automation]
    );
    const sentence = {
      when: { a: 1, b: { c: 2, d: 3 } },
      then: [{ x: 1, y: 2 }],
    };
    const existing = {
      intent: "Answer in French.",
      scope: { kind: "pod" },
      sentence: { then: [{ y: 2, x: 1 }], when: { b: { d: 3, c: 2 }, a: 1 } },
    } as never;
    const row = { id, body: "Answer in French.", metadata: {} } as never;
    const edit = (over: Record<string, unknown>) =>
      ({
        intent: "Answer in French.",
        scope: { kind: "pod" },
        userId: MATE,
        ...over,
      }) as never;
    expect(
      await addsToWhatAgentsDo(
        row,
        existing,
        edit({ sentence, automationIds: [automation] })
      )
    ).toBe(false);
    expect(
      await addsToWhatAgentsDo(
        row,
        existing,
        edit({ automationIds: [randomUUID()] })
      )
    ).toBe(true);
    expect(
      await addsToWhatAgentsDo(
        row,
        existing,
        edit({ sentence: { ...sentence, then: [] } })
      )
    ).toBe(true);
  });
});

describe("who calls the rule door for the pod's own work", () => {
  // Every caller of `createRuleGoverned`, and what it reaches:
  //   - skills.createRule (browser, CLI, MCP synap_create_rule), Hub REST
  //     POST /rules: the person or their agent (above);
  //   - the rule/create executor and the composite plans' `create_rule` step:
  //     the approver's right (above);
  //   - playbook activators and stage workers: the playbook's person, so a
  //     pod-wide playbook's rule is asked as any other;
  //   - template rules: always the space the template is installed in;
  //   - the reactions compile pass: the pod's own, the ONE caller to say so.
  const SRC = join(__dirname, "..", "..");
  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? sourceFiles(join(dir, e.name))
        : e.name.endsWith(".ts") && !e.name.includes(".test.")
          ? [join(dir, e.name)]
          : []
    );

  it("only the pod's own reactions pass say they keep a rule for the pod", () => {
    const all = sourceFiles(SRC);
    // Not vacuous: the scan sees the source, and the door that names the flag.
    expect(all.length).toBeGreaterThan(500);
    const sayers = all
      .filter((f) => readFileSync(f, "utf8").includes("keptByThePod"))
      .map((f) => f.slice(SRC.length + 1))
      .sort();
    expect(sayers).toEqual([
      "services/reactions/reaction-rules-compile.ts",
      "services/rules/create.ts",
      "services/rules/update.ts",
    ]);
  });
});

describe("a request filed for a pod admin hangs on no session", () => {
  const sessionOf = async (proposalId: string) =>
    (
      await q<{ session_id: string | null }>(
        `select session_id from proposals where id = $1`,
        [proposalId]
      )
    )[0]!.session_id;
  /** An ordinary request of the same agent: it does get a room of its own. */
  const ordinary = async () => {
    const perm = await permissionCheck.checkPermissionOrPropose({
      userId: MATE,
      agentUserId: MATES_AGENT,
      workspaceId: TEAM,
      subjectType: "skill",
      action: "create",
      data: { name: `Ordinary ${randomUUID()}` },
      forcePropose: true,
    } as never);
    return (perm as { proposalId: string }).proposalId;
  };
  /** The agent's room: its goal and title, as the room holds them. */
  const roomOf = async (sessionId: string) =>
    (
      await q<{ id: string; title: string | null; goal: string | null }>(
        `select id, title, goal from focus_sessions where id = $1`,
        [sessionId]
      )
    )[0]!;

  it("an agent's rule for the whole pod: no session, its asker still finds it, and the card holds none of a room", async () => {
    const room = await roomOf((await sessionOf(await ordinary()))!);
    const intent = words();
    const out = await make(MATE, WHOLE_POD, {
      intent,
      lens: TEAM,
      agent: MATES_AGENT,
    });
    expect(out).toMatchObject({ status: "proposed" });
    const [request] = await requestsOf();
    expect(await sessionOf(request!.id)).toBeNull();
    // The asker finds it on their own list; the pod admin decides it.
    expect(await verdictOf(MATE, request!.id)).toEqual([
      { can: false, why: expect.any(String) },
    ]);
    expect(await verdictOf(BOSS, request!.id)).toEqual([
      { can: true, why: "admin" },
    ]);
    // What a pod admin is shown: the words and the scope, and nothing of a room.
    const { items } = await proposalsRouter
      .createCaller({
        db: await h.init(),
        authenticated: true,
        userId: BOSS,
        workspaceId: null,
      } as never)
      .list({ status: "pending", limit: 50 });
    const card = JSON.stringify(items.find((p) => p.id === request!.id));
    expect(card).toContain(intent);
    expect(card).toContain("forPodAdmin");
    for (const secret of [room.id, room.title, room.goal])
      if (secret) expect(card).not.toContain(secret);
  });

  it("the door's option files a request in no session; a field of the payload does not", async () => {
    const file = async (data: Record<string, unknown>) =>
      (
        (await permissionCheck.checkPermissionOrPropose({
          userId: MATE,
          agentUserId: MATES_AGENT,
          workspaceId: TEAM,
          subjectType: "skill",
          action: "create",
          data,
          forcePropose: true,
        } as never)) as { proposalId: string }
      ).proposalId;
    const without = await file({ name: `Plain ${randomUUID()}` });
    const marked = await file({
      name: `Marked ${randomUUID()}`,
      forPodAdmin: true,
    });
    // The same session as without the field: the door's option decides.
    expect(await sessionOf(without)).not.toBeNull();
    expect(await sessionOf(marked)).toBe(await sessionOf(without));
    // The door's own option is what files in none.
    const byTheDoor = (
      (await permissionCheck.checkPermissionOrPropose({
        userId: MATE,
        agentUserId: MATES_AGENT,
        workspaceId: TEAM,
        subjectType: "skill",
        action: "create",
        data: { name: `Door ${randomUUID()}`, forPodAdmin: true },
        forcePropose: true,
        filedInNoSession: true,
      } as never)) as { proposalId: string }
    ).proposalId;
    expect(await sessionOf(byTheDoor)).toBeNull();
  });

  it("it is still judged with the session it is made in: a trial session refuses it, filed in none or not", async () => {
    const trial = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, origin, expected_outputs, metadata, agent_ids)
       values ($1, $2, null, 'A trial', 'active', 'agent', '[]'::jsonb, '{"trial":{}}'::jsonb, '{}')`,
      [trial, MATES_AGENT]
    );
    for (const filedInNoSession of [false, true])
      expect(
        await permissionCheck.checkPermissionOrPropose({
          userId: MATE,
          agentUserId: MATES_AGENT,
          workspaceId: TEAM,
          sessionId: trial,
          subjectType: "skill",
          action: "create",
          data: { name: `Trial ${randomUUID()}`, forPodAdmin: true },
          forcePropose: true,
          filedInNoSession,
        } as never)
      ).toMatchObject({ denied: true });
    // Nothing was filed for either.
    expect(await q(`select id from proposals`)).toEqual([]);
  });

  it("an agent's edit of a pod-wide rule is filed in no session too, and a pod admin decides it", async () => {
    const [row] = await q<{ id: string }>(
      `insert into skills (id, user_id, name, body, kind, scope, approved, status, category, metadata)
       values ($1, $2, $3, 'Answer in French.', 'instruction', 'pod', true, 'active', 'rule', '{}'::jsonb) returning id`,
      [randomUUID(), MATE, `Served ${randomUUID()}`]
    );
    const ordinaryRequest = await ordinary();
    expect(await sessionOf(ordinaryRequest)).not.toBeNull();
    const out = await (
      await caller(MATE, null, MATES_AGENT)
    ).update({ id: row!.id, body: "Answer in German." } as never);
    expect(out).toMatchObject({ status: "proposed" });
    const [request] = await q<{ id: string }>(
      `select id from proposals where target_type = 'skill' and proposal_type = 'update' and target_id = $1`,
      [row!.id]
    );
    expect(await sessionOf(request!.id)).toBeNull();
    expect(await verdictOf(BOSS, request!.id)).toEqual([
      { can: true, why: "admin" },
    ]);
  });
});
