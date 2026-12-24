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

import { runWithActingAgent } from "@synap/database";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { skillsRouter } from "../../routers/skills.js";
import { unionNeedsYou } from "../signals/needs-you-union.js";
import { applyTemplate } from "../template-apply/index.js";
import {
  guidesOffSentence,
  listGuidesOff,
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
const install = (body: object, userId = ADMIN, agentUserId?: string) =>
  applyTemplate({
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

beforeAll(async () => {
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
    const { warning } = await install(
      kit([guide("greet members"), guide("name amounts")])
    );
    const rows = await guides();
    expect(rows.map((r) => r.approved)).toEqual([false, false]);
    expect(warning).toContain(
      "2 guides came with this and are off: read them and turn them on."
    );
    for (const r of rows)
      expect(warning).toContain(`"${r.name}": /open/skill/${r.id}`);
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
    const { warning } = await install(
      kit([guide("greet members")]),
      ADMIN,
      AGENT
    );
    expect(warning).toContain("1 guide came with this and is off");
    expect((await guides())[0]!.approved).not.toBe(true);
  });

  it("whoever may not turn them on: who can, no names, no links", async () => {
    const { warning } = await install(
      kit([guide("greet members")]),
      SPACE_OWNER
    );
    expect(warning).toContain(
      "1 guide came with this and is off: a pod admin can turn it on."
    );
    expect(warning).not.toContain("greet members");
    expect(warning).not.toContain("/open/");
  });

  it("the words, for one, many, a space's own, and a mix", () => {
    expect(guidesOffSentence([], ["space"])).toBe(
      "1 guide came with this and is off: the space's owner can turn it on."
    );
    expect(guidesOffSentence([{ name: "A", url: "/a" }], ["pod", "pod"])).toBe(
      '1 guide came with this and is off: read it and turn it on. "A": /a 2 guides came with this and are off: a pod admin can turn them on.'
    );
  });

  it("no guide, nothing said", async () => {
    const { warning } = await install({
      ...kit([]),
      capabilities: undefined,
    });
    expect(warning).toBeNull();
  });
});

describe("the line that waits", () => {
  it("is one per package, for whom the switch works, and goes when none is off", async () => {
    await install(kit([guide("greet members"), guide("name amounts")]));
    expect(await lines(ADMIN)).toEqual([
      [
        'Read 2 guides that came with "Club kit", then turn them on',
        { kind: "guide-set", id: "club-kit" },
      ],
    ]);
    expect(await lines(SPACE_OWNER)).toEqual([]);
    const [a, b] = await guides();
    await turnOn(a!.id);
    expect((await lines(ADMIN))[0]![0]).toBe(
      'Read 1 guide that came with "Club kit", then turn it on'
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
      'Read 1 guide that came with "Big kit", then turn it on',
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
    const { warning } = await install(
      kit([guide("greet members"), guide("name amounts")], "2"),
      ADMIN,
      AGENT
    );
    expect(warning).toContain("1 guide came with this and is off");
    expect(warning).toContain("name amounts");
    expect(warning).not.toContain("greet members");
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
