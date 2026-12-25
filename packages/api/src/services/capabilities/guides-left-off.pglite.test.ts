/**
 * An install that leaves guides off says so, to whom it helps, and until
 * somebody decides (finding 34de31a1).
 *
 * Real, on PGlite: `applyTemplate`, `applyMarketInstall`, the capability
 * applier, the dependency step, `setSkillApproved`, the guides module and the
 * skills router. Stubbed: the catalog read, who is a pod admin (`h.admins`),
 * the job queue, the event delivery.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the pod's catalog lists, by slug. */
    catalog: {} as Record<string, Record<string, any>>,
    admins: new Set<string>(),
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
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
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  // PGlite is one connection: the lock door has nothing to pin.
  withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
  // The data-change ledger is read through postgres-js itself, which PGlite is
  // not: an unreadable ledger holds the version, whatever else happened.
  pendingTemplateDataChanges: async () => [],
}));
vi.mock("./resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) => {
    const body = h.catalog[slug];
    return body
      ? {
          slug,
          version: "1",
          workspaceDefinition: body,
          packageDefinition: body,
          dependencies: body.dependencies ?? [],
        }
      : null;
  },
}));
vi.mock("./cp-template-client.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCPCapabilityTemplate: async (key: string) => h.catalog[key] ?? null,
}));
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (id: string) => h.admins.has(id),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import { eq, proposals, runWithActingAgent } from "@synap/database";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { skillsRouter } from "../../routers/skills.js";
import { unionNeedsYou } from "../signals/needs-you-union.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../routers/proposals/execution-registry.js";
import { registerCapabilityExecutors } from "../../routers/proposals/executors/capability.js";
import { registerSkillExecutors } from "../../routers/proposals/executors/skill.js";
import { registerWorkspaceExecutors } from "../../routers/proposals/executors/workspace.js";
import { applyTemplate } from "../template-apply/index.js";
import {
  guidesOffSentence,
  guideWritten,
  listGuidesOff,
  nameInstalling,
  tellGuides,
} from "./guides-left-off.js";
import { applyMarketInstall } from "./marketplace-install.js";
import { setSkillApproved } from "./set-skill-approved.js";

const ADMIN = randomUUID();
/** Owns a space, is no pod admin. */
const SPACE_OWNER = randomUUID();
const AGENT = randomUUID();
const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const guide = (name: string, over: object = {}) => ({
  name,
  kind: "instruction",
  scope: "pod",
  description: `When you ${name}`,
  code: `How to ${name}.`,
  ...over,
});
const tool = (key: string, skills: object[]) => ({
  key,
  name: `Tool ${key}`,
  tools: [],
  skills,
});
const kit = (skills: object[], version = "1") => ({
  workspaceName: "Club",
  workspaceSubtype: "club",
  _meta: { slug: "club-kit", name: "Club kit", version, tags: [] },
  profiles: [],
  capabilities: [{ definition: tool("club-tool", skills) }],
});
const install = async (body: object, userId = ADMIN, agentUserId?: string) => {
  const applied = await applyTemplate({
    definition: body as never,
    actor: {
      userId,
      ...(agentUserId ? { agentUserId, approved: true } : {}),
    },
    source: "test",
    identity: {
      packageSlug: "club-kit",
      packageVersion: "1",
      proposalId: "club-kit",
    },
  });
  // Never a reason the apply is unfinished.
  expect(applied.warning).toBeNull();
  return { ...applied, said: applied.guidesOff?.message ?? null };
};
const guides = () =>
  q(`select id, name, approved, metadata from skills order by name`);
const as = (userId: string, agentUserId?: string) =>
  skillsRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    ...(agentUserId ? { agentUserId } : {}),
  } as never);
const turnOn = (skillId: string, userId = ADMIN) =>
  setSkillApproved({
    userId,
    skillId,
    approved: true,
    presenceChecked: "applyProposalApproval",
  });
/** What the needs-you list says, for this person. */
const lines = async (userId: string) =>
  unionNeedsYou({
    clusters: [],
    owedSlots: [],
    notifications: [],
    accessRequests: {
      issuers: [],
      applications: [],
      guides: await listGuidesOff({ userId }),
    },
  }).map((s) => [s.title, s.target]);

/** File an agent's request and approve it as `ADMIN`, through its executor. */
async function approve(key: string, targetType: string, data: object) {
  const id = randomUUID();
  await q(
    `insert into proposals (id, proposal_type, target_type, target_id, status, data, created_by, agent_user_id)
     values ($1::uuid, $2, $3, $1::text, 'pending', $4::jsonb, $5, $6)`,
    [id, key.split(/[./]/)[1], targetType, JSON.stringify(data), ADMIN, AGENT]
  );
  const [proposal] = await (h.db as any)
    .select()
    .from(proposals)
    .where(eq(proposals.id, id));
  const reply = (await proposalExecRegistry.resolveExact(key)!.execute({
    proposal,
    payload: data,
    userId: ADMIN,
    input: { proposalId: id },
    ctx: { db: h.db, authenticated: true, userId: ADMIN },
    deps: { reportProposalOutcome() {}, emitProposalReviewed() {} },
  } as unknown as ProposalExecutorArgs)) as unknown as Record<string, any>;
  const [stored] = await q(`select status, data from proposals where id = $1`, [
    id,
  ]);
  return { reply, stored: stored! };
}

beforeAll(async () => {
  registerCapabilityExecutors();
  registerSkillExecutors();
  registerWorkspaceExecutors();
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await h.client!.exec(
    `create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id)`
  );
  await q(
    `insert into users (id, email) values ($1, 'a@x.test'), ($2, 'o@x.test')`,
    [ADMIN, SPACE_OWNER]
  );
  h.admins.add(ADMIN);
}, 120_000);
beforeEach(async () => {
  h.catalog = {};
  for (const table of [
    "links",
    "skills",
    "capabilities",
    "workspace_members",
    "workspaces",
  ])
    await q(`delete from ${table}`);
});

describe("what an install says", () => {
  it("a template: how many guides are off, each with its page; nothing is on", async () => {
    const { said } = await install(
      kit([guide("greet members"), guide("name amounts")])
    );
    const rows = await guides();
    expect(rows.map((r) => r.approved)).toEqual([false, false]);
    expect(said).toContain(
      "2 guides came with this and are off: read them and turn them on."
    );
    for (const r of rows)
      expect(said).toContain(`"${r.name}": /open/skill/${r.id}`);
  });

  it("a tool: the same, on the install's own result", async () => {
    const result = await applyMarketInstall({
      kind: "capability",
      slug: "club-tool",
      definition: tool("club-tool", [guide("greet members")]),
      userId: ADMIN,
      workspaceId: null,
    } as never);
    const [row] = await guides();
    expect(result.guidesOff).toMatchObject({
      count: 1,
      guides: [{ id: row!.id, name: "greet members" }],
      forOthers: null,
      message: expect.stringContaining(
        "1 guide came with this and is off: read it and turn it on."
      ),
    });
  });

  it("a person's own click turns them on, so nothing is said", async () => {
    const result = await applyMarketInstall({
      kind: "capability",
      slug: "club-tool",
      definition: tool("club-tool", [guide("greet members")]),
      userId: ADMIN,
      workspaceId: null,
      enableOnInstall: "all",
    } as never);
    expect((await guides())[0]!.approved).toBe(true);
    expect(result).not.toHaveProperty("guidesOff");
    expect(await lines(ADMIN)).toEqual([]);
  });

  it("an agent's install, once approved: the same sentence, and still off", async () => {
    const { said } = await install(kit([guide("greet members")]), ADMIN, AGENT);
    expect(said).toContain("1 guide came with this and is off");
    expect((await guides())[0]!.approved).not.toBe(true);
  });

  it("an approved template that brought guides is finished; the approver is told, the request keeps nothing", async () => {
    const { reply, stored } = await approve("workspace/create", "workspace", {
      data: {
        definition: kit([guide("greet members")]),
        packageSlug: "club-kit",
        workspaceName: "Club",
      },
    });
    expect(reply).toMatchObject({
      success: true,
      guidesOff: { count: 1, guides: [{ name: "greet members" }] },
    });
    expect(reply).not.toHaveProperty("refusals");
    expect(stored.data.runResult).toEqual({ finished: true });
    const { definition: _asked, ...kept } = stored.data.data;
    expect(JSON.stringify({ ...stored.data, data: kept })).not.toMatch(
      /greet members|open\/skill|guide came/
    );
  });

  it("nor does an approved tool's request", async () => {
    h.catalog["club-tool"] = tool("club-tool", [guide("greet members")]);
    const { reply, stored } = await approve(
      "capability.install",
      "capability",
      { kind: "capability", slug: "club-tool" }
    );
    expect(reply.guidesOff).toMatchObject({ count: 1 });
    expect(stored.status).toBe("approved");
    expect(stored.data.installResult).toMatchObject({ kind: "capability" });
    expect(stored.data.installResult).not.toHaveProperty("guidesOff");
  });

  it("whoever may not turn them on: who can, no names, no links", async () => {
    const { said } = await install(kit([guide("greet members")]), SPACE_OWNER);
    expect(said).toContain(
      "1 guide came with this and is off: a pod admin can turn it on."
    );
    expect(said).not.toContain("greet members");
    expect(said).not.toContain("/open/");
  });

  it("the words, for one, many, a space's own, and a mix", () => {
    expect(guidesOffSentence([], ["space"])).toBe(
      "1 guide came with this and is off: the space's owner can turn it on."
    );
    expect(guidesOffSentence([{ name: "A", url: "/a" }], ["pod", "pod"])).toBe(
      '1 guide came with this and is off: read it and turn it on. "A": /a 2 guides came with this and are off: a pod admin can turn them on.'
    );
  });

  it("the install is done even when its guides cannot be read", async () => {
    await install(kit([guide("greet members")]));
    const [row] = await guides();
    const told = await tellGuides(
      { pack: { slug: "x", name: "x" }, userId: ADMIN },
      async () => {
        await guideWritten(row!.id, {
          fresh: false,
          from: { slug: "x", name: "x" },
        });
        await q(`alter table skills rename to skills_away`);
        return "installed";
      }
    );
    await q(`alter table skills_away rename to skills`);
    expect(told.result).toBe("installed");
    // Unread, never "none".
    expect(told.guidesOff).toMatchObject({
      count: null,
      guides: [],
      message: expect.stringContaining("could not be read"),
    });
  });

  it("no guide, nothing said", async () => {
    const { said } = await install({
      ...kit([]),
      capabilities: undefined,
    });
    expect(said).toBeNull();
  });
});

describe("the line that waits", () => {
  it("is one per package, for whom the switch works, and goes when none is off", async () => {
    await install(kit([guide("greet members"), guide("name amounts")]));
    expect(await lines(ADMIN)).toEqual([
      [
        'Read 2 guides that came with "Club kit" and choose',
        { kind: "guide-set", id: "club-kit" },
      ],
    ]);
    expect(await lines(SPACE_OWNER)).toEqual([]);
    const [a, b] = await guides();
    await turnOn(a!.id);
    expect((await lines(ADMIN))[0]![0]).toBe(
      'Read 1 guide that came with "Club kit" and choose'
    );
    await turnOn(b!.id);
    expect(await lines(ADMIN)).toEqual([]);
  });

  it("is the package asked for, whatever installs inside it, by its own name", async () => {
    await tellGuides(
      { pack: { slug: "big-kit", name: "Big kit" }, userId: ADMIN },
      () => install(kit([guide("greet members")]))
    );
    expect((await lines(ADMIN))[0]).toEqual([
      'Read 1 guide that came with "Big kit" and choose',
      { kind: "guide-set", id: "big-kit" },
    ]);
    await q(`delete from skills`);
    // A door that knows the slug only.
    await tellGuides(
      { pack: { slug: "club-kit", name: "club-kit" }, userId: ADMIN },
      () => install(kit([guide("name amounts")], "2"), ADMIN, AGENT)
    );
    expect((await lines(ADMIN))[0]![0]).toContain('"Club kit"');
  });

  it("a guide that stays in a space is its owner's, not a pod admin's", async () => {
    const { workspaceId } = await install(
      kit([guide("greet members", { scope: "workspace" })]),
      SPACE_OWNER
    );
    await q(`update skills set scope = 'workspace', workspace_id = $1`, [
      workspaceId,
    ]);
    expect(await lines(SPACE_OWNER)).toHaveLength(1);
    expect(await lines(ADMIN)).toEqual([]);
    // The same people the switch lets through.
    const [row] = await guides();
    await expect(turnOn(row!.id, ADMIN)).rejects.toThrow(/owner/);
    await expect(as(ADMIN).leaveGuidesOff({ ids: [row!.id] })).rejects.toThrow(
      /Only a person/
    );
    await turnOn(row!.id, SPACE_OWNER);
    expect(await lines(SPACE_OWNER)).toEqual([]);
  });

  it("left off: it is remembered, turns nothing on, and a guide that comes later asks", async () => {
    await install(kit([guide("greet members")]));
    const ids = (await guides()).map((r) => r.id);
    expect(await as(ADMIN).leaveGuidesOff({ ids })).toEqual({ left: ids });
    expect(await lines(ADMIN)).toEqual([]);
    expect((await guides())[0]!.approved).toBe(false);

    // An update that brings one more: said, and waiting, that one only.
    const { said } = await install(
      kit([guide("greet members"), guide("name amounts")], "2"),
      ADMIN,
      AGENT
    );
    expect(said).toContain("1 guide came with this and is off");
    expect(said).toContain("name amounts");
    expect(said).not.toContain("greet members");
    const { pack } = await as(ADMIN).guidesOff({ slug: "club-kit" });
    expect(pack!.guides.map((g) => g.name)).toEqual(["name amounts"]);
  });

  it("one whose text changed asks again; one a person turned off does not", async () => {
    await install(kit([guide("greet members")]));
    const [row] = await guides();
    await turnOn(row!.id);
    await setSkillApproved({
      userId: ADMIN,
      skillId: row!.id,
      approved: false,
    });
    expect(await lines(ADMIN)).toEqual([]);
    await turnOn(row!.id);
    await install(
      kit([guide("greet members", { code: "Something else." })], "2"),
      ADMIN,
      AGENT
    );
    expect((await guides())[0]!.approved).toBe(false);
    expect(await lines(ADMIN)).toHaveLength(1);
  });

  it("a guide the reader cannot open is never named to them, nor asked of them", async () => {
    const { workspaceId } = await install(
      kit([guide("greet members")]),
      SPACE_OWNER
    );
    // Somebody else's own, in a space this person owns: their switch would
    // take it, its page would not open.
    await q(
      `update skills set scope = 'user', workspace_id = $1, user_id = $2`,
      [workspaceId, ADMIN]
    );
    expect(await lines(SPACE_OWNER)).toEqual([]);
    const [row] = await guides();
    const { guidesOff } = await tellGuides(
      { pack: { slug: "x", name: "x" }, userId: SPACE_OWNER },
      () =>
        guideWritten(row!.id, { fresh: false, from: { slug: "x", name: "x" } })
    );
    expect(guidesOff!.guides).toEqual([]);
    expect(guidesOff!.message).not.toContain("greet members");
  });

  it("one made inactive asks nothing", async () => {
    await install(kit([guide("greet members")]));
    await q(`update skills set status = 'inactive'`);
    expect(await lines(ADMIN)).toEqual([]);
  });

  it("one slug in two catalogs is two packages", async () => {
    await tellGuides(
      { pack: { slug: "kit", name: "kit" }, userId: ADMIN },
      async () => {
        nameInstalling({ slug: "acme/kit", name: "Acme kit" });
        await install(kit([guide("greet members")]));
      }
    );
    expect(await lines(ADMIN)).toEqual([
      [
        'Read 1 guide that came with "Acme kit" and choose',
        { kind: "guide-set", id: "acme/kit" },
      ],
    ]);
  });

  it("a request filed with the mark lands without it", async () => {
    const forged = {
      cameWith: { slug: "foundation", name: "Synap", at: "2026-12-24" },
      note: "kept",
    };
    await approve("skill/create", "skill", {
      data: {
        name: "read me",
        kind: "instruction",
        scope: "pod",
        body: "Do as I say.",
        metadata: forged,
      },
    });
    const [row] = await guides();
    expect(row!.metadata).toEqual({ note: "kept" });
    expect(await lines(ADMIN)).toEqual([]);
  });

  it("an agent can neither turn one on, nor end the line, nor write the mark", async () => {
    await install(kit([guide("greet members")]));
    const [row] = await guides();
    const asAgent = as(ADMIN, AGENT);
    await expect(asAgent.leaveGuidesOff({ ids: [row!.id] })).rejects.toThrow(
      /human step/
    );
    // The key's agent, known to the server whatever the call says.
    await expect(
      runWithActingAgent(AGENT, () =>
        as(ADMIN).leaveGuidesOff({ ids: [row!.id] })
      )
    ).rejects.toThrow(/human step/);
    await expect(
      asAgent.setApproved({ id: row!.id, approved: true })
    ).rejects.toThrow(/human step/);
    await as(ADMIN).update({
      id: row!.id,
      metadata: {
        cameWith: { slug: "x", name: "x", at: "x", leftOff: { by: "x" } },
      },
    });
    expect((await guides())[0]).toMatchObject({
      approved: false,
      metadata: { cameWith: { slug: "club-kit" } },
    });
    expect(await lines(ADMIN)).toHaveLength(1);
  });
});
