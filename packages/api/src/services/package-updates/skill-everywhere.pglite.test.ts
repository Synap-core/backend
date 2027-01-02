/**
 * THE TICK "can be used in every space", from the update's page to a run in a
 * second space, on a real engine. Real: the page's lines, the person's apply,
 * the opening (`openSkillEverywhere`), and the run (`executeCapability`: the
 * skill's visibility, its tool's lookup, the dispatch). Stubbed: the catalog's
 * definition, the capability's own reconcile, the connected account.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  reconciled: 0,
  sent: [] as string[],
  /** What else the capability's new version sets up. */
  more: {} as Record<string, unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    getCatalogSyncStamps: async () => ({}),
    withAdvisoryLock: async (_a: string, _b: string, run: () => unknown) =>
      run(),
  };
});
vi.mock("../capabilities/marketplace-install.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveCatalogDefinition: async () => ({
    skills: [
      { name: "send_mail", scope: "pod" },
      { name: "read_mail", scope: "pod" },
    ],
    ...h.more,
  }),
}));
vi.mock("../capabilities/reconcile-capabilities-to-templates.js", () => ({
  reconcileCapabilitiesToTemplates: async () => {
    h.reconciled += 1;
    return { applied: [], skipped: [], updatesAvailable: [], conflicts: [] };
  },
}));
vi.mock("../template-apply/base-defaults.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  latestBaseDefaultsVersion: async () => "h-base",
}));
vi.mock("../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listConnectionsResult: async () => ({
        ok: true,
        connections: [
          { provider: "mail", connectionId: "c1", createdAt: new Date() },
        ],
      }),
      getConnectionResult: async () => ({ ok: true, connection: null }),
      proxyRequest: async (req: { connectionId: string }) => {
        h.sent.push(req.connectionId);
        return { status: 200, headers: {}, body: { ok: true } };
      },
    },
  }),
}));
// The owe is real; its delivery writes the log row, as the outbox does.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async (owed: Array<{ id: string }>) => {
    for (const { id } of owed) {
      await h.client!.query(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, metadata, user_id, source)
         select id, created_at, type, payload->>'subjectId', payload->>'subjectType', payload->'data', '{}'::jsonb, user_id, 'system' from event_outbox where id = $1`,
        [id]
      );
      await h.client!.query(
        `update event_outbox set emitted_at = now() where id = $1`,
        [id]
      );
    }
    return owed.length;
  },
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: async () => ({ id: randomUUID() }),
}));

import { and, db, eq } from "@synap/database";
import { skills } from "@synap/database/schema";
import type { Context } from "../../types/context.js";
import { skillsRouter } from "../../routers/skills.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  givenAutomationKey,
  readAutomationsGiven,
  whyAutomationLeft,
} from "../capabilities/automations-given.js";
import { executeCapability } from "../capabilities/execute-capability.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { applyPackageUpdate } from "./apply.js";
import {
  itemChoices,
  itemsWaiting,
  readTemplateItems,
} from "../template-apply/template-items.js";
import { getPackageUpdatePlan } from "./plan.js";
import { widenSkills } from "./skill-reach.js";

const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP;

const ANN = randomUUID();
const BOB = randomUUID();
const HOME = randomUUID();
const SECOND = randomUUID();
const CAP = randomUUID();
const TOOL = randomUUID();
const WAY = randomUUID();
const SEND = randomUUID();
const READ = randomUUID();
const KEY = randomUUID();
const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;
const link = (from: string, id: string, type: string, to: string, on: string) =>
  q(
    `insert into links (id, from_type, from_id, link_type, to_type, to_id) values (gen_random_uuid(),$1,$2,$3,$4,$5)`,
    [from, id, type, to, on]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 180_000);

beforeEach(async () => {
  h.reconciled = 0;
  h.sent = [];
  h.more = {};
  await h.client!.exec(
    `delete from events; delete from event_outbox; delete from space_access; delete from links; delete from skills; delete from secrets; delete from tools; delete from mcp_servers; delete from capabilities; delete from cp_catalog_cache; delete from workspace_members; delete from workspaces; delete from users;`
  );
  for (const [id, name] of [
    [ANN, "Ann"],
    [BOB, "Bob"],
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,'human')`,
      [id, `${name}@x.test`, name]
    );
  // The first space is Ann's alone; both are in the second.
  for (const [id, people] of [
    [HOME, [ANN]],
    [SECOND, [ANN, BOB]],
  ] as const) {
    await q(`insert into workspaces (id, name, owner_id) values ($1,'S',$2)`, [
      id,
      ANN,
    ]);
    for (const person of people)
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), id, person, person === ANN ? "owner" : "editor"]
      );
  }
  await q(
    `insert into capabilities (id, name, workspace_id, created_by, template_key, metadata) values ($1,'Mail',$2,$3,'mail',$4::jsonb)`,
    [
      CAP,
      HOME,
      ANN,
      JSON.stringify({ templateKey: "mail", contentHash: "a".repeat(64) }),
    ]
  );
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, content_hash) values ($1,'capability','mail','Mail',$2,$3)`,
    [CP, `h-${"b".repeat(12)}`, "b".repeat(64)]
  );
  for (const [id, name, ref, of] of [
    [TOOL, "mail", "nango://mail", null],
    [WAY, "mail (token)", null, TOOL],
  ])
    await q(
      `insert into tools (id, name, kind, executor, workspace_id, created_by, approved, credential_ref, method_of, auth_method, config) values ($1,$2,'external','is-agent',$3,$4,true,$5,$6,$7,'{}'::jsonb)`,
      [id, name, HOME, ANN, ref, of, of ? "token" : null]
    );
  for (const [id, name] of [
    [SEND, "send_mail"],
    [READ, "read_mail"],
  ]) {
    await q(
      `insert into skills (id, name, kind, scope, workspace_id, user_id, approved, status, provider_spec, metadata) values ($1,$2,'declarative','workspace',$3,$4,true,'active',$5::jsonb,'{"readOnly":true}'::jsonb)`,
      [
        id,
        name,
        HOME,
        ANN,
        JSON.stringify({
          tool: "mail",
          method: "GET",
          pathTemplate: "/messages",
        }),
      ]
    );
    await link("skill", id!, "member_of", "capability", CAP);
    await link("skill", id!, "requires", "tool", TOOL);
  }
  await link("tool", TOOL, "member_of", "capability", CAP);
  await q(
    `insert into secrets (id, user_id, workspace_id, name, capability_id, is_pod_wide, encrypted_data, iv, auth_tag) values ($1,$2,$3,'Mail key',$4,false,'x','x','x')`,
    [KEY, ANN, HOME, CAP]
  );
});

const ctx = (userId: string) =>
  ({ db, authenticated: true, userId }) as unknown as Context;
const box = async (skill: string) => {
  const line = (await getPackageUpdatePlan("mail")).choices!.find((c) =>
    c.label.includes(`"${skill}" can be used in every space`)
  );
  return line!.id;
};
const update = async (acceptItems: string[], userId = ANN) =>
  applyPackageUpdate(ctx(userId), {
    slug: "mail",
    expectedVersion: (await getPackageUpdatePlan("mail")).latestVersion!,
    choices: {},
    acceptItems,
    // Every box of the page was on it.
    shownItems: (await getPackageUpdatePlan("mail")).choices!.map((c) => c.id),
  });
const run = (userId: string, workspaceId: string, skillId = SEND) =>
  executeCapability({ skillId, userId, workspaceId, parameters: {} });
const RAN = { kind: "run", ackState: "applied", result: { ok: true } };
const cannotRun = async (userId: string, workspaceId: string) => {
  const answer = await run(userId, workspaceId).catch((e: unknown) => e);
  expect(answer).not.toMatchObject({ kind: "run", ackState: "applied" });
  expect(h.sent).toEqual([]);
};
const homes = async () =>
  Object.fromEntries(
    (
      await q<{ what: string; home: string | null }>(
        `select 'container' as what, workspace_id as home from capabilities where id = '${CAP}'
         union all select 'tool', workspace_id from tools where id = '${TOOL}'
         union all select 'way', workspace_id from tools where id = '${WAY}'
         union all select 'send', workspace_id from skills where id = '${SEND}'
         union all select 'key', workspace_id from secrets where id = '${KEY}'`
      )
    ).map((r) => [r.what, r.home])
  );
const ALL = (home: string | null) => ({
  container: home,
  tool: home,
  way: home,
  send: home,
  key: home,
});
const sees = async (userId: string, space: string, id: string) =>
  (
    await db
      .select({ id: skills.id })
      .from(skills)
      .where(and(eq(skills.id, id), visibleSkillsWhere(userId, space)))
  ).length > 0;

describe('the tick "can be used in every space"', () => {
  it("the box says what goes with it, and that it stays so", async () => {
    const id = await box("send_mail");
    expect(
      (await getPackageUpdatePlan("mail")).choices!.find((c) => c.id === id)
    ).toMatchObject({
      suggested: false,
      note: "Every space on this pod can then use it, with its tools and connection. You can undo this on the skill's page, unless its capability gets new parts or another space builds on it first.",
    });
  });

  it("ticked: another person runs the skill in a second space", async () => {
    await cannotRun(BOB, SECOND);
    await update([await box("send_mail")]);
    expect(await homes()).toEqual(ALL(null));
    expect(await run(BOB, SECOND)).toMatchObject(RAN);
    expect(h.sent).toEqual(["c1"]);
  });

  it("a skill that is a rule is opened to every space by a pod admin only", async () => {
    await q(`update skills set category = 'rule' where id = $1`, [SEND]);
    const id = await box("send_mail");
    const offered = async (userId: string) =>
      (await getPackageUpdatePlan("mail", { userId }))
        .choices!.filter((c) => c.id.endsWith(":scope:pod"))
        .map((c) => (c.id.includes(READ) ? "read" : "send"));
    // Ann owns every space it is in, and is not a pod admin.
    expect(await offered(ANN)).toEqual(["read"]);
    await expect(update([id])).rejects.toThrow(
      "only a pod admin can make a rule for the whole pod"
    );
    expect(await homes()).toEqual(ALL(HOME));
    // The rest of the update goes on without it.
    await update([await box("read_mail")]);
    expect(
      (
        await q<{ scope: string }>(`select scope from skills where id = $1`, [
          READ,
        ])
      )[0]!.scope
    ).toBe("pod");

    const pod = randomUUID();
    await q(
      `insert into workspaces (id, name, system_slug, owner_id) values ($1,'Pod Admin','pod-admin',$2)`,
      [pod, ANN]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), pod, ANN]
    );
    const scopeOfSend = async () =>
      (
        await q<{ scope: string }>(`select scope from skills where id = $1`, [
          SEND,
        ])
      )[0]!.scope;
    // Opened beside its sibling, it is still only its space's.
    expect(await scopeOfSend()).toBe("workspace");
    expect(await offered(ANN)).toContain("send");
    await update([id]);
    expect(await scopeOfSend()).toBe("pod");
    expect(await homes()).toEqual(ALL(null));
  });

  it("a rule is one by its slug or its rule block as much as by its category", async () => {
    for (const [slugged, metadata] of [
      ["rules/send-mail", '{"readOnly":true}'],
      [null, '{"readOnly":true,"rule":{"intent":"Send in French"}}'],
    ] as const) {
      await q(
        `update skills set slug = $2, metadata = $3::jsonb where id = $1`,
        [SEND, slugged, metadata]
      );
      await expect(update([await box("send_mail")])).rejects.toThrow(
        "only a pod admin can make a rule for the whole pod"
      );
      expect(await homes()).toEqual(ALL(HOME));
    }
  });

  it("an update that is applied skips only the rule, and says which; any other refusal stops it", async () => {
    await q(`update skills set slug = 'rules/send-mail' where id = $1`, [SEND]);
    const reach = (skillId: string, person: string | null) =>
      ({
        id: `x:${skillId}`,
        label: "x",
        skillId,
        home: HOME,
        person,
        set: { scope: "pod" },
      }) as never;
    await widenSkills(ANN, [reach(SEND, null)], new Set([`x:${SEND}`]));
    expect(
      (
        await q<{ scope: string }>(`select scope from skills where id = $1`, [
          SEND,
        ])
      )[0]!.scope
    ).toBe("workspace");
    // Another person's own skill is not a rule: that refusal is not hidden.
    await q(
      `update skills set scope = 'user', user_id = $2, slug = null where id = $1`,
      [READ, BOB]
    );
    await expect(
      widenSkills(ANN, [reach(READ, BOB)], new Set([`x:${READ}`]))
    ).rejects.toThrow("another person's own skill");
  });

  it("the key stays its owner's", async () => {
    await update([await box("send_mail")]);
    expect(
      await q(`select user_id, is_pod_wide from secrets where id = $1`, [KEY])
    ).toEqual([{ user_id: ANN, is_pod_wide: false }]);
  });

  it("an automation a person deleted in its space stays deleted there, and in every space", async () => {
    await q(
      `update capabilities set metadata = metadata || '{"automationsGiven":{"Weekly":"given","Maybe":"unsure"}}'::jsonb where id = $1`,
      [CAP]
    );
    await update([await box("send_mail")]);
    const [row] = await q<{ workspace_id: null; metadata: unknown }>(
      `select workspace_id, metadata from capabilities where id = $1`,
      [CAP]
    );
    expect(row!.workspace_id).toBeNull();
    const given = readAutomationsGiven(row!.metadata);
    const why = (space: string | null, name: string) => {
      const at = { containerSpace: null, space };
      return whyAutomationLeft(
        given,
        givenAutomationKey(at, name),
        givenAutomationKey(at, "")
      );
    };
    for (const space of [HOME, null])
      expect([
        why(space, "Weekly"),
        why(space, "Maybe"),
        why(space, "New"),
      ]).toEqual(["given", "unsure", null]);
    // One it was never in has its own first time.
    expect(why(SECOND, "Weekly")).toBeNull();
  });

  it("a no: nothing moves, and the second space still cannot", async () => {
    await update([]);
    expect(h.reconciled).toBe(1);
    expect(await homes()).toEqual(ALL(HOME));
    await cannotRun(BOB, SECOND);
    expect(await sees(BOB, SECOND, SEND)).toBe(false);
  });

  it("the skill beside it, not ticked, keeps its own space and still works there", async () => {
    await update([await box("send_mail")]);
    expect(await sees(BOB, SECOND, READ)).toBe(false);
    expect(await sees(ANN, HOME, READ)).toBe(true);
    expect(await run(ANN, HOME, READ)).toMatchObject(RAN);
    // It can be opened later, by its own tick.
    await update([await box("read_mail")]);
    expect(await sees(BOB, SECOND, READ)).toBe(true);
  });

  const refused = async (skill = "send_mail", userId = ANN) => {
    const err = await update([await box(skill)], userId).catch((e) => e);
    expect(h.reconciled).toBe(0);
    expect(await homes()).toEqual(ALL(HOME));
    return (err as Error).message;
  };

  it("somebody who does not own the space: refused before anything is written", async () => {
    expect(await refused("send_mail", BOB)).toContain("a space you don't own");
  });

  describe("a skill shared with a space asks for the right on that space", () => {
    const share = (skill: string, space: string) =>
      q(
        `insert into space_access (object_type, object_id, workspace_id) values ('skill',$1,$2) on conflict do nothing`,
        [skill, space]
      );
    const bobOwnsSecond = () =>
      q(
        `update workspace_members set role = 'owner' where user_id = $1 and workspace_id = $2`,
        [BOB, SECOND]
      );
    const isOpen = async (id: string) =>
      (
        await q<{ scope: string }>(`select scope from skills where id = $1`, [
          id,
        ])
      )[0]!.scope === "pod";
    const offered = async (userId: string) =>
      (await getPackageUpdatePlan("mail", { userId }))
        .choices!.filter((c) => c.id.endsWith(":scope:pod"))
        .map((c) => (c.id.includes(READ) ? "read" : "send"));

    it("also once another skill of its capability is open to all", async () => {
      await update([await box("send_mail")]);
      // It has no space of its own now, only the share with Ann's.
      await bobOwnsSecond();
      expect(await offered(BOB)).toEqual([]);
      await expect(update([await box("read_mail")], BOB)).rejects.toThrow(
        "a space you don't own"
      );
      expect(await isOpen(READ)).toBe(false);
      expect(await sees(BOB, SECOND, READ)).toBe(false);

      expect(await offered(ANN)).toEqual(["read"]);
      await update([await box("read_mail")]);
      expect(await isOpen(READ)).toBe(true);
    });

    it("on every one of them, not on one", async () => {
      await update([await box("send_mail")]);
      await bobOwnsSecond();
      await share(READ, SECOND);
      await expect(update([await box("read_mail")], BOB)).rejects.toThrow(
        "a space you don't own"
      );
      await q(`delete from space_access where workspace_id = $1`, [HOME]);
      expect(await offered(BOB)).toEqual(["read"]);
      await update([await box("read_mail")], BOB);
      expect(await isOpen(READ)).toBe(true);
    });

    it("for one still in its own space too, and nothing of the pair is opened", async () => {
      await share(READ, SECOND);
      await q(
        `update workspace_members set role = 'editor' where user_id = $1 and workspace_id = $2`,
        [ANN, SECOND]
      );
      expect(await offered(ANN)).toEqual(["send"]);
      await expect(
        update([await box("send_mail"), await box("read_mail")])
      ).rejects.toThrow("a space you don't own");
      expect(h.reconciled).toBe(0);
      expect(await homes()).toEqual(ALL(HOME));
      // The other one is hers alone to open.
      await update([await box("send_mail")]);
      expect(await isOpen(SEND)).toBe(true);
      expect(await isOpen(READ)).toBe(false);
    });
  });

  it("another person's own skill is never opened for them", async () => {
    await q(`update skills set scope = 'user', user_id = $1 where id = $2`, [
      BOB,
      SEND,
    ]);
    expect(await refused()).toContain("another person's own skill");
  });

  it.each([
    ["every space", { scope: "pod" }],
    ["everyone in its space", { scope: "workspace" }],
    ["more agents", { agentTypes: null }],
  ])(
    "a person's own skill is opened further only by them: %s",
    async (_what, says) => {
      h.more = { skills: [{ name: "send_mail", ...says }] };
      await q(
        `update skills set scope = 'user', user_id = $1, agent_types = '["writer"]'::jsonb where id = $2`,
        [BOB, SEND]
      );
      const row = () =>
        q(`select scope, agent_types, workspace_id from skills where id = $1`, [
          SEND,
        ]);
      const before = await row();
      const [line] = (await getPackageUpdatePlan("mail")).choices!.filter(
        (c) =>
          "scope" in says ? c.id.includes(":scope:") : c.id.includes(":agents:")
      );
      await expect(update([line!.id])).rejects.toThrow(
        /another person's own skill/
      );
      expect(h.reconciled).toBe(0);
      expect(await row()).toEqual(before);
      if ("scope" in says && says.scope === "pod") return;
      // Their own tick does it.
      await update([line!.id], BOB);
      expect(await row()).not.toEqual(before);
    }
  );

  it.each([
    ["a tool", { tools: [{ name: "calendar" }] }],
    [
      "a tool by its key",
      { tools: [{ name: "agenda", credentialRef: "nango://calendar" }] },
    ],
    [
      "a skill",
      { skills: [{ name: "send_mail", scope: "pod" }, { name: "calendar" }] },
    ],
    ["a tool server", { mcpServers: [{ slug: "calendar" }] }],
  ])(
    "the new version brings %s every space already has another of: refused before it is written, and fine unticked",
    async (_what, more) => {
      h.more = more;
      await q(
        `insert into tools (id, name, kind, executor, created_by, approved, credential_ref, config) values ($1,'calendar','external','is-agent',$2,true,'nango://calendar','{}'::jsonb)`,
        [randomUUID(), ANN]
      );
      await q(
        `insert into skills (id, name, kind, scope, user_id, approved, status, provider_spec, metadata) values ($1,'calendar','declarative','pod',$2,true,'active','{}'::jsonb,'{}'::jsonb)`,
        [randomUUID(), ANN]
      );
      await q(
        `insert into mcp_servers (id, slug, name, transport, metadata) values ($1,'calendar','calendar','http','{}'::jsonb)`,
        [randomUUID()]
      );
      expect(await refused()).toContain('This update brings "calendar"');
      await update([]);
      expect(h.reconciled).toBe(1);
      expect(await homes()).toEqual(ALL(HOME));
    }
  );

  it("on the page, a box about a person's own skill is that person's alone; it holds no update", async () => {
    await q(`update skills set scope = 'user', user_id = $1 where id = $2`, [
      BOB,
      SEND,
    ]);
    // To everyone in its space: his to give, though he does not own the space.
    h.more = {
      skills: [
        { name: "send_mail", scope: "workspace" },
        { name: "read_mail", scope: "pod" },
      ],
    };
    const boxes = async (userId: string) =>
      (await getPackageUpdatePlan("mail", { userId })).choices!.map(
        (c) => c.label
      );
    const line = expect.stringContaining('"send_mail"');
    expect(await boxes(BOB)).toContainEqual(line);
    expect(await boxes(ANN)).not.toContainEqual(line);
    // The rest of the page is as it was, and her yes goes through.
    expect(await boxes(ANN)).toHaveLength(1);
    await update([]);
    expect(h.reconciled).toBe(1);

    // The same where a space's template sets the capability up.
    const asked = async (userId: string) => {
      const items = await readTemplateItems({
        workspaceId: HOME,
        // Only the skills are read: the re-sync has its own database handle.
        packageSlug: undefined,
        definition: {},
        playbooks: undefined,
        capabilities: [
          {
            templateKey: "mail",
            definition: {
              key: "mail",
              skills: [{ name: "send_mail", scope: "workspace" }],
            },
          },
        ],
        automations: undefined,
        rules: undefined,
        userId,
      });
      return {
        boxes: itemChoices(items).map((c) => c.label),
        waits: itemsWaiting(items),
      };
    };
    expect((await asked(BOB)).boxes).toEqual([line]);
    expect(await asked(ANN)).toEqual({ boxes: [], waits: [] });
  });

  it("a box nobody could get through is not shown; one they can clear the way for is", async () => {
    const opens = async (userId: string) =>
      (await getPackageUpdatePlan("mail", { userId })).choices!.filter((c) =>
        c.id.endsWith(":scope:pod")
      ).length;
    // Bob does not own the space the skills live in.
    expect(await opens(BOB)).toBe(0);
    expect(await opens(ANN)).toBe(2);
    // Another tool of that name: renamed, it can be opened.
    const twin = randomUUID();
    await q(
      `insert into tools (id, name, kind, executor, created_by, approved, config) values ($1,'mail','external','is-agent',$2,true,'{}'::jsonb)`,
      [twin, ANN]
    );
    expect(await opens(ANN)).toBe(2);
    await q(`delete from tools where id = $1`, [twin]);
    // A capability with a playbook stays in its space, whoever asks.
    await link("playbook", randomUUID(), "member_of", "capability", CAP);
    expect(await opens(ANN)).toBe(0);
  });

  it("a tool of that name is in every space already: said, and nothing moves", async () => {
    await q(
      `insert into tools (id, name, kind, executor, created_by, approved, config) values ($1,'mail','external','is-agent',$2,true,'{}'::jsonb)`,
      [randomUUID(), ANN]
    );
    expect(await refused()).toContain('already has another "mail"');
  });

  it("a tool that is not the capability's own is never opened with it", async () => {
    await q(`delete from links where from_type = 'tool'`);
    expect(await refused()).toContain("which is not part of it");
  });

  it("the capability's tool server moves with it, so no update adds a second one", async () => {
    const server = randomUUID();
    const other = randomUUID();
    for (const [id, slug, key] of [
      [server, "mail-server", "mail"],
      [other, "other-server", "other"],
    ])
      await q(
        `insert into mcp_servers (id, workspace_id, slug, name, transport, metadata, approved) values ($1,$2,$3,$3,'http',$4::jsonb,true)`,
        [id, HOME, slug, JSON.stringify({ sourceCapability: key })]
      );
    await update([await box("send_mail")]);
    expect(
      await q(`select slug, workspace_id from mcp_servers order by slug`)
    ).toEqual([
      { slug: "mail-server", workspace_id: null },
      { slug: "other-server", workspace_id: HOME },
    ]);
    // Who set where they send a key is kept from the space they left.
    expect(
      await q(
        `select id, split_part(target_vouched_by, ':', 1) as by from tools
         union all select id, split_part(target_vouched_by, ':', 1) from mcp_servers where id = $1`,
        [server]
      )
    ).toEqual(
      expect.arrayContaining([
        { id: TOOL, by: ANN },
        { id: WAY, by: ANN },
        { id: server, by: ANN },
      ])
    );
  });

  it("a tool server of that name is in every space already: said, and nothing moves", async () => {
    for (const space of [HOME, null])
      await q(
        `insert into mcp_servers (id, workspace_id, slug, name, transport, metadata) values ($1,$2,'mail-server','Mail server','http','{"sourceCapability":"mail"}'::jsonb)`,
        [randomUUID(), space]
      );
    expect(await refused()).toContain('already has another "Mail server"');
  });

  it("the same capability in two spaces, both ticked: said before anything is written", async () => {
    const cap = randomUUID();
    const skill = randomUUID();
    const tool = randomUUID();
    await q(
      `insert into capabilities (id, name, workspace_id, created_by, template_key, metadata) select $1, name, $2, created_by, template_key, metadata from capabilities where id = $3`,
      [cap, SECOND, CAP]
    );
    await q(
      `insert into tools (id, name, kind, executor, workspace_id, created_by, approved, config) values ($1,'mail','external','is-agent',$2,$3,true,'{}'::jsonb)`,
      [tool, SECOND, ANN]
    );
    await q(
      `insert into skills (id, name, kind, scope, workspace_id, user_id, approved, status) values ($1,'send_mail','declarative','workspace',$2,$3,true,'active')`,
      [skill, SECOND, ANN]
    );
    await link("skill", skill, "member_of", "capability", cap);
    await link("tool", tool, "member_of", "capability", cap);
    const both = (await getPackageUpdatePlan("mail"))
      .choices!.filter((c) => c.label.includes('"send_mail"'))
      .map((c) => c.id);
    expect(both).toHaveLength(2);
    await expect(update(both)).rejects.toThrow("more than one space");
    expect(h.reconciled).toBe(0);
    expect(await homes()).toEqual(ALL(HOME));
    // One of them is fine.
    await update([both.find((id) => id.includes(SEND))!]);
    expect(await homes()).toEqual(ALL(null));
  });

  describe("an update that also sets up what belongs to one space", () => {
    const record = async () =>
      (
        await q<{ given: unknown }>(
          `select metadata -> 'automationsGiven' as given from capabilities where id = $1`,
          [CAP]
        )
      )[0]!.given;
    const given = (list: object) =>
      q(
        `update capabilities set metadata = metadata || jsonb_build_object('automationsGiven', $2::jsonb) where id = $1`,
        [CAP, JSON.stringify(list)]
      );
    const missing = async () =>
      (await getPackageUpdatePlan("mail")).choices!.find((c) =>
        c.label.startsWith("Automation")
      )!.id;

    it.each([
      ["a new automation", { automations: [{ name: "Weekly" }] }],
      ["a playbook", { playbooks: [{ name: "Answer" }] }],
    ])(
      "%s: the tick is refused, and nothing is written",
      async (_what, more) => {
        h.more = more;
        await given({});
        expect(await refused()).toContain("belong to one space");
        expect(await record()).toEqual({});
      }
    );

    it("an automation ticked beside it: refused, and that answer is not kept", async () => {
      h.more = { automations: [{ name: "Weekly" }] };
      await given({ Weekly: "unsure" });
      const ids = [await box("send_mail"), await missing()];
      await expect(update(ids)).rejects.toThrow(/belong to one space/);
      expect(h.reconciled).toBe(0);
      expect(await homes()).toEqual(ALL(HOME));
      expect(await record()).toEqual({ Weekly: "unsure" });
    });

    it.each([
      ["deleted", { Weekly: "given" }],
      ["left unticked", { Weekly: "unsure" }],
    ])(
      "an automation that stays away (%s) does not stop it",
      async (_why, list) => {
        h.more = { automations: [{ name: "Weekly" }] };
        await given(list);
        await update([await box("send_mail")]);
        expect(await homes()).toEqual(ALL(null));
      }
    );
  });

  it("a capability with playbooks stays in its space", async () => {
    await link("playbook", randomUUID(), "member_of", "capability", CAP);
    expect(await refused()).toContain("belong to one space");
  });

  describe("undone", () => {
    const as = (userId: string, more: object = {}) =>
      skillsRouter.createCaller({ ...ctx(userId), ...more } as never);
    /** Where everything is, and who has it. */
    const everything = async () => ({
      rows: await q(
        `select id::text, workspace_id::text as home, null as scope, metadata -> 'automationsGiven' as given from capabilities
         union all select id::text, workspace_id::text, null, null from tools
         union all select id::text, workspace_id::text, null, null from mcp_servers
         union all select id::text, workspace_id::text, null, null from secrets
         union all select id::text, workspace_id::text, scope::text, null from skills
         order by 1`
      ),
      shares: await q(
        `select object_id::text, workspace_id::text from space_access order by 1, 2`
      ),
    });
    const refusedUndo = async (
      what: RegExp,
      by = as(ANN),
      skillId = SEND
    ): Promise<void> => {
      const before = await everything();
      await expect(by.undoOpening({ id: skillId })).rejects.toThrow(what);
      expect(await everything()).toEqual(before);
    };

    it.each(["workspace", "user"])(
      "a skill of scope %s: everything is back where it was, and can be opened again",
      async (scope) => {
        await q(`update skills set scope = $1 where id = $2`, [scope, SEND]);
        await q(
          `update capabilities set metadata = metadata || '{"automationsGiven":{"Weekly":"given"}}'::jsonb where id = $1`,
          [CAP]
        );
        await q(
          `insert into mcp_servers (id, workspace_id, slug, name, transport, metadata) values ($1,$2,'mail-server','Mail','http','{"sourceCapability":"mail"}'::jsonb)`,
          [randomUUID(), HOME]
        );
        const before = await everything();
        await update([await box("send_mail")]);
        expect(await everything()).not.toEqual(before);
        await as(ANN).undoOpening({ id: SEND });
        expect(await everything()).toEqual(before);
        await cannotRun(BOB, SECOND);
        expect(await run(ANN, HOME)).toMatchObject(RAN);

        expect(await as(ANN).opening({ id: SEND })).toBeNull();
        await refusedUndo(/no opening of this skill/);
        await update([await box("send_mail")]);
        expect(await homes()).toEqual(ALL(null));
      }
    );

    it("a share the skill beside it had before stays", async () => {
      await q(
        `insert into space_access (object_type, object_id, workspace_id) values ('skill',$1,$2)`,
        [READ, HOME]
      );
      const before = await everything();
      await update([await box("send_mail")]);
      await as(ANN).undoOpening({ id: SEND });
      expect(await everything()).toEqual(before);
    });

    it("the page says who, when and from where; a space is named only to its members", async () => {
      expect(await as(ANN).opening({ id: SEND })).toBeNull();
      await update([await box("send_mail")]);
      const said = {
        skillName: "send_mail",
        by: { id: ANN, name: "Ann" },
        at: expect.any(Date),
        own: false,
      };
      expect(await as(ANN).opening({ id: SEND })).toEqual({
        ...said,
        spaces: [{ id: HOME, name: "S" }],
        privateSpaces: 0,
        mayUndo: true,
      });
      expect(await as(BOB).opening({ id: SEND })).toBeNull();
      // Bob runs the pod, and is not in Ann's space.
      const pod = randomUUID();
      await q(
        `insert into workspaces (id, name, system_slug, owner_id) values ($1,'Pod Admin','pod-admin',$2)`,
        [pod, BOB]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
        [randomUUID(), pod, BOB]
      );
      expect(await as(BOB).opening({ id: SEND })).toEqual({
        ...said,
        spaces: [],
        privateSpaces: 1,
        mayUndo: false,
      });
      await refusedUndo(/could open this skill/, as(BOB));
    });

    it("an agent, a key, or somebody who does not own the space: refused", async () => {
      await update([await box("send_mail")]);
      await refusedUndo(
        /signed-in person/,
        as(ANN, { agentUserId: randomUUID() })
      );
      await refusedUndo(/signed-in person/, as(ANN, { keyType: "user_pat" }));
      await refusedUndo(/could open this skill/, as(BOB));
    });

    it("the skill beside it opened since: that one is undone first", async () => {
      const before = await everything();
      await update([await box("send_mail")]);
      await update([await box("read_mail")]);
      await refusedUndo(/"read_mail".*Undo that first/);
      await as(ANN).undoOpening({ id: READ });
      expect(await sees(BOB, SECOND, READ)).toBe(false);
      expect(await sees(ANN, HOME, READ)).toBe(true);
      await as(ANN).undoOpening({ id: SEND });
      expect(await everything()).toEqual(before);
    });

    it("a tool server and a key that came since go back with it; what the whole pod had stays", async () => {
      const server = randomUUID();
      const [oldKey, newKey] = [randomUUID(), randomUUID()];
      const key = (id: string) =>
        q(
          `insert into secrets (id, user_id, workspace_id, name, capability_id, is_pod_wide, encrypted_data, iv, auth_tag) values ($1,$2,null,'K',$3,false,'x','x','x')`,
          [id, BOB, CAP]
        );
      await key(oldKey);
      await update([await box("send_mail")]);
      await key(newKey);
      await q(
        `insert into mcp_servers (id, workspace_id, slug, name, transport, metadata) values ($1,null,'late','Late','http','{"sourceCapability":"mail"}'::jsonb)`,
        [server]
      );
      await as(ANN).undoOpening({ id: SEND });
      const at = async (table: string, id: string) =>
        (await q(`select workspace_id from ${table} where id = $1`, [id]))[0]!
          .workspace_id;
      expect(await at("mcp_servers", server)).toBe(HOME);
      expect(await at("secrets", newKey)).toBe(HOME);
      expect(await at("secrets", oldKey)).toBeNull();
    });

    it.each([
      [
        "a capability",
        `insert into capabilities (id, name, workspace_id, created_by, template_key, metadata) values ($1,'Second mail',$2,$3,'mail','{}'::jsonb)`,
        "Second mail",
      ],
      [
        "a tool",
        `insert into tools (id, name, kind, executor, workspace_id, created_by, approved, config) values ($1,'mail','external','is-agent',$2,$3,true,'{}'::jsonb)`,
        "mail",
      ],
      [
        "a skill",
        `insert into skills (id, name, kind, scope, workspace_id, user_id, approved, status) values ($1,'read_mail','declarative','workspace',$2,$3,true,'active')`,
        "read_mail",
      ],
      [
        "a tool server",
        `insert into mcp_servers (id, workspace_id, slug, name, transport, metadata) values ($1,$2,'mail-server','Theirs','http',jsonb_build_object('by', $3::text))`,
        "Theirs",
      ],
    ])(
      "its space has %s of that name now: both stay, and it is said",
      async (_what, insert, name) => {
        await q(
          `insert into mcp_servers (id, workspace_id, slug, name, transport, metadata) values ($1,$2,'mail-server','Mail','http','{"sourceCapability":"mail"}'::jsonb)`,
          [randomUUID(), HOME]
        );
        await update([await box("send_mail")]);
        await q(insert, [randomUUID(), HOME, ANN]);
        await refusedUndo(new RegExp(`has another "${name}" now`));
      }
    );

    it("who opened it and has the right no more cannot undo it", async () => {
      await update([await box("send_mail")]);
      await update([await box("read_mail")]);
      await q(
        `update workspace_members set role = 'editor' where user_id = $1 and workspace_id = $2`,
        [ANN, HOME]
      );
      for (const id of [READ, SEND])
        await refusedUndo(/could open this skill/, as(ANN), id);
      expect(await as(ANN).opening({ id: READ })).toBeNull();
    });

    it("what came since would be left behind or cut off: refused, saying so", async () => {
      await update([await box("send_mail")]);
      const other = randomUUID();
      await q(
        `insert into skills (id, name, kind, scope, workspace_id, user_id, approved, status) values ($1,'answer','declarative','workspace',$2,$3,true,'active')`,
        [other, SECOND, BOB]
      );
      await link("skill", other, "requires", "tool", TOOL);
      await refusedUndo(/another space uses its tools/);
      await link("skill", other, "member_of", "capability", CAP);
      await refusedUndo(/got new parts/);
      await q(`update tools set workspace_id = $1 where id = $2`, [
        SECOND,
        TOOL,
      ]);
      await refusedUndo(/"mail" was moved since/);
    });
  });
});
