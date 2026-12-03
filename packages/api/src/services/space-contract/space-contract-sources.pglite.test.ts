/**
 * `readSpaceContract` on a seeded space: the REAL adapters (workspace row,
 * `readFlowOf`, the playbook and project reads, `surfacesForObject`) against
 * real SQL (PGlite, every table), the real access floors. Only
 * `getEffectiveLifecycle` is stubbed (its own suites prove it).
 *
 * Rows rule out:
 *  - the space's purpose, persona, rules, skills or declared outputs not read
 *    from its settings, or its kind's states, owners and gates not drawn from
 *    the flow read;
 *  - a playbook that names no kind going missing from `otherPlaybooks`, or a
 *    playbook's `guidance` ref not joined to the rule it reads;
 *  - a project the reader CANNOT see appearing in `usedBy`, or a declared
 *    source space the reader cannot see being named;
 *  - a key bounded by a grant told "no workers" instead of "withheld";
 *  - a space the KEY's grant does not name (while the person may read it)
 *    revealed by the contract, the start block's skill, or an orient pin, or
 *    a target space outside the grant named in `defaultSources`.
 *
 * Cannot see: a real pod's data, the Hub and MCP doors.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const FINDING = "11111111-1111-4111-8111-111111111111";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { is, Relations } = await import("drizzle-orm");
  const { PgTable } = await import("drizzle-orm/pg-core");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const tables = Object.entries(actual).filter(([, v]) => is(v, PgTable));
  h.tables = tables.map(([, v]) => v);
  // Relations too: the workspaces list reads `with: {...}` (relational query).
  const relations = Object.entries(actual).filter(([, v]) => is(v, Relations));
  const pg = drizzle(client, {
    schema: Object.fromEntries([...tables, ...relations]) as never,
  });
  const lifecycle = {
    propertySlug: "findingStatus",
    options: [
      { key: "open", category: "open" },
      { key: "fixing", category: "active" },
      { key: "fixed", category: "active" },
      { key: "verified", category: "done" },
      { key: "wont_fix", category: "lost", humanOnly: true },
    ],
    unclassified: [],
    initialStatus: "open",
  };
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    countWorkerPendingApprovals: async () => 0,
    countWorkerPendingApprovalsBulk: async (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, 0])),
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle(profileId: string) {
        return profileId === FINDING ? lifecycle : null;
      }
      async getEffectiveLifecycles(ids: readonly string[]) {
        return new Map(
          ids.map((id) => [id, id === FINDING ? lifecycle : null])
        );
      }
    },
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { runWithGrant, type KeyGrant } from "@synap/database";
import { readSpaceContract } from "./space-contract-sources.js";
import {
  clearSpaceContractCache,
  readHowWeWorkHere,
  readSpaceContractShared,
} from "./space-start-read.js";
import { discover, WorkspaceNotAccessibleError } from "../discover/discover.js";

const ALICE = "user-alice";
const BOB = "user-bob";
const WS = "55555555-5555-4555-8555-555555555555";
const WS_SRC = "66666666-6666-4666-8666-666666666666"; // Alice's: visible
const WS_HID = "77777777-7777-4777-8777-777777777777"; // Bob's: Alice cannot see it
const P_SEEN = "88888888-8888-4888-8888-888888888888";
const P_HIDDEN = "99999999-9999-4999-8999-999999999999";
const P_ELSEWHERE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // Alice's, homed in WS_SRC

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      c.primary && type === "uuid" ? " default gen_random_uuid()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  const schema = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${schema}"${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function playbook(o: {
  name: string;
  profileSlug: string | null;
  stages: unknown[];
  guidance?: unknown[];
}) {
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, tools, version, executor, status, subject_profile, guidance, metadata, created_at, updated_at)
     values (gen_random_uuid(),$1,$2,$3,'g','[]','{"kind":"none"}','{}','[]',$4::jsonb,'[]','[]',3,'is-agent','active',$5::jsonb,$6::jsonb,'{}',now(),now())`,
    [
      WS,
      ALICE,
      o.name,
      JSON.stringify(o.stages),
      JSON.stringify(o.profileSlug ? { profileSlug: o.profileSlug } : {}),
      JSON.stringify(o.guidance ?? []),
    ]
  );
}

const reader = { userId: ALICE };

beforeAll(async () => {
  for (const t of h.tables) {
    const cfg = getTableConfig(t as PgTable);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t as PgTable));
  }
  for (const [id, name] of [
    [ALICE, "Alice"],
    [BOB, "Bob"],
  ] as const)
    await q(
      `insert into users (id, name, email, user_type) values ($1,$2,$3,'human')`,
      [id, name, `${id}@x.io`]
    );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'finding','finding','kind','workspace')`,
    [FINDING]
  );
  const spaces: Array<[string, string, string, unknown]> = [
    [
      WS,
      "Builder",
      ALICE,
      {
        intent: {
          label: "Product",
          produces: ["finding"],
          primary: "finding",
        },
        onboarding: {
          purpose: "Keep findings moving to verified",
          framing: "Triage lead",
          rules: [{ key: "triage-voice" }],
          skills: [{ slug: "triage", mode: "always" }],
        },
        sourceRoles: { brand: "consumer" },
        defaultSources: {
          brand: { workspaceId: WS_SRC, label: "Brand voice" },
          secret: { workspaceId: WS_HID, label: "Not for Alice" },
        },
      },
    ],
    [WS_SRC, "Brand", ALICE, {}],
    [WS_HID, "Bob's", BOB, {}],
  ];
  for (const [id, name, owner, settings] of spaces) {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at) values ($1,$2,$3,$4::jsonb,now(),now())`,
      [id, name, owner, JSON.stringify(settings)]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values (gen_random_uuid(),$1,$2,'owner',now())`,
      [id, owner]
    );
  }
  await playbook({
    name: "Fix a finding",
    profileSlug: "finding",
    guidance: [{ ref: "skill:triage" }],
    stages: [
      { key: "fix", name: "Fix", subjectStatus: "fixing" },
      {
        key: "verify",
        name: "Verify",
        subjectStatus: "fixed",
        gate: { kind: "human" },
      },
    ],
  });
  await playbook({
    name: "Weekly review",
    profileSlug: null,
    guidance: [{ ref: "skill:triage" }, { ref: "kind:brand-guide" }],
    stages: [{ key: "look", name: "Look" }],
  });
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Launch'), ($4,$5,null,'Bob private'), ($6,$2,$7,'Brand refresh')`,
    [P_SEEN, ALICE, WS, P_HIDDEN, BOB, P_ELSEWHERE, WS_SRC]
  );
  for (const [p, purpose] of [
    [P_SEEN, "Findings for the launch"],
    [P_HIDDEN, "secret"],
    [P_ELSEWHERE, "Brand work needs findings"],
  ] as const)
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
       values (gen_random_uuid(),'project',$1,'workspace',$2,'uses',$3::jsonb,now())`,
      [p, WS, JSON.stringify({ purpose })]
    );
});

describe("readSpaceContract on a seeded space", () => {
  it("derives the fields from the real reads", async () => {
    const c = await readSpaceContract(reader, WS);
    expect(c.name).toBe("Builder");
    expect(Number.isNaN(Date.parse(c.derivedAt))).toBe(false);
    expect(c.purpose).toMatchObject({
      status: "derived",
      value: {
        purpose: "Keep findings moving to verified",
        persona: "Triage lead",
      },
    });
    if (c.objects.status !== "derived")
      throw new Error(JSON.stringify(c.objects));
    const main = c.objects.value[0]!;
    expect(main).toMatchObject({ profileSlug: "finding", role: "main" });
    if (main.lifecycle.status !== "derived")
      throw new Error(JSON.stringify(main.lifecycle));
    const fixed = main.lifecycle.value.states.find((s) => s.key === "fixed")!;
    expect(fixed.owners).toMatchObject([
      { playbook: "Fix a finding", stage: "verify", gate: "human" },
    ]);
    expect(c.governance).toMatchObject({
      status: "derived",
      value: [
        { status: "fixed", gates: ["human"] },
        { status: "wont_fix", humanOnly: true },
      ],
    });
    expect(c.otherPlaybooks).toMatchObject({
      status: "derived",
      value: [{ name: "Weekly review" }],
    });
    expect(c.rules).toMatchObject({
      status: "derived",
      value: {
        declared: ["triage-voice"],
        readers: [
          { ref: "kind:brand-guide", playbooks: ["Weekly review"] },
          {
            ref: "skill:triage",
            playbooks: ["Fix a finding", "Weekly review"],
          },
        ],
      },
    });
    expect(c.skills).toMatchObject({
      status: "derived",
      value: [{ slug: "triage", mode: "always" }],
    });
    expect(c.versions.playbooks).toBeTypeOf("object");
    expect(Object.values(c.versions.playbooks)).toEqual([3, 3]);
  });

  it("names a project the reader cannot see nowhere, and a space it cannot see only as a count", async () => {
    const c = await readSpaceContract(reader, WS);
    if (c.sideSpaces.status !== "derived")
      throw new Error(JSON.stringify(c.sideSpaces));
    expect(c.sideSpaces.value.usedBy).toEqual([
      {
        projectId: P_SEEN,
        projectName: "Launch",
        why: "Findings for the launch",
      },
      // Homed in ANOTHER space than the one it uses: the workspace lens must
      // not hide it (finding 088f525e), and listProjectsUsingWorkspace agrees.
      {
        projectId: P_ELSEWHERE,
        projectName: "Brand refresh",
        why: "Brand work needs findings",
      },
    ]);
    const { listProjectsUsingWorkspace } =
      await import("../../utils/project-workspace.js");
    const { db } = await import("@synap/database");
    expect((await listProjectsUsingWorkspace(db, WS, ALICE)).sort()).toEqual(
      [P_SEEN, P_ELSEWHERE].sort()
    );
    expect(c.sideSpaces.value.sources).toEqual([
      {
        domain: "brand",
        role: "consumer",
        workspaceId: WS_SRC,
        why: "Brand voice",
      },
    ]);
    expect(c.sideSpaces.value.hiddenSources).toBe(1);
    expect(JSON.stringify(c)).not.toContain(WS_HID);
    expect(JSON.stringify(c)).not.toContain(P_HIDDEN);
    expect(JSON.stringify(c)).not.toContain("Bob private");
  });

  it("a space the reader cannot see is not found, never an empty contract", async () => {
    await expect(readSpaceContract(reader, WS_HID)).rejects.toThrow(
      /No space .* that you can see/
    );
  });

  it("a key bounded by a grant is told what is withheld, not 'none'", async () => {
    const grant = {
      scopes: [
        {
          permissions: ["entity.finding.read"],
          workspaceIds: [WS],
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    } as KeyGrant;
    const c = await runWithGrant(grant, () => readSpaceContract(reader, WS));
    expect(c.automations.status).toBe("unavailable");
    expect(c.governance.status).toBe("unavailable");
    if (c.objects.status !== "derived")
      throw new Error(JSON.stringify(c.objects));
    expect(c.objects.value[0]!.lifecycle.status).toBe("unavailable");
  });
});

// ── A key's grant is a fence on the space itself ─────────────────────────────
// The person (Alice) may read WS and WS_SRC; the KEY's grant decides which of
// them the key may see. `space()` reads the row with raw `db`, so only the
// grant-vs-space check keeps a key off a space its grant does not name.
const grantOn = (...spaces: string[]) =>
  ({
    scopes: [
      {
        permissions: ["entity.finding.read"],
        workspaceIds: spaces,
        projectIds: null,
        entityIds: null,
      },
    ],
    clientId: null,
  }) as KeyGrant;
const projectOnlyGrant = {
  scopes: [
    {
      permissions: ["entity.finding.read"],
      workspaceIds: null,
      projectIds: [P_SEEN],
      entityIds: null,
    },
  ],
  clientId: null,
} as KeyGrant;
const unfencedGrant = {
  scopes: [
    {
      permissions: ["*"],
      workspaceIds: null,
      projectIds: null,
      entityIds: null,
    },
  ],
  clientId: null,
} as KeyGrant;

describe("the key's grant bounds which space's contract it may read", () => {
  it("a grant naming the space reads it; target spaces outside the grant are counted, never named", async () => {
    const c = await runWithGrant(grantOn(WS), () =>
      readSpaceContract(reader, WS)
    );
    expect(c.name).toBe("Builder");
    if (c.sideSpaces.status !== "derived")
      throw new Error(JSON.stringify(c.sideSpaces));
    // Alice may read WS_SRC, the key's grant does not name it.
    expect(c.sideSpaces.value.sources).toEqual([]);
    expect(c.sideSpaces.value.hiddenSources).toBe(2);
    expect(JSON.stringify(c)).not.toContain(WS_SRC);
    expect(JSON.stringify(c)).not.toContain("Brand voice");
  });

  it("a grant naming both spaces names the target it names", async () => {
    const c = await runWithGrant(grantOn(WS, WS_SRC), () =>
      readSpaceContract(reader, WS)
    );
    if (c.sideSpaces.status !== "derived")
      throw new Error(JSON.stringify(c.sideSpaces));
    expect(c.sideSpaces.value.sources.map((x) => x.workspaceId)).toEqual([
      WS_SRC,
    ]);
    expect(c.sideSpaces.value.hiddenSources).toBe(1);
  });

  it("a grant naming only ANOTHER space gets not-found, as a space that does not exist", async () => {
    const refused = await runWithGrant(grantOn(WS_SRC), () =>
      readSpaceContract(reader, WS).catch((e: Error) => e)
    );
    const absent = await readSpaceContract(
      reader,
      "12121212-1212-4212-8212-121212121212"
    ).catch((e: Error) => e);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).name).toBe("SpaceContractNotFound");
    expect((absent as Error).name).toBe("SpaceContractNotFound");
    expect((refused as Error).message.replace(WS, "<id>")).toBe(
      (absent as Error).message.replace(
        "12121212-1212-4212-8212-121212121212",
        "<id>"
      )
    );
  });

  it("a grant naming only a project (no space) names no space: not-found", async () => {
    const e = await runWithGrant(projectOnlyGrant, () =>
      readSpaceContract(reader, WS).catch((x: Error) => x)
    );
    expect((e as Error).name).toBe("SpaceContractNotFound");
  });

  it("an unfenced key, and the agent's own key with its person's membership, read as before", async () => {
    const viaStar = await runWithGrant(unfencedGrant, () =>
      readSpaceContract(reader, WS)
    );
    expect(viaStar.name).toBe("Builder");
    const agent = await readSpaceContract(
      { userId: ALICE, agentUserId: "agent-of-alice", isHubProtocol: true },
      WS
    );
    expect(agent.name).toBe("Builder");
    if (agent.sideSpaces.status !== "derived")
      throw new Error(JSON.stringify(agent.sideSpaces));
    expect(agent.sideSpaces.value.hiddenSources).toBe(1);
  });

  it("the skills door's reader appends nothing for a space the key's grant does not name", async () => {
    clearSpaceContractCache();
    expect(await readHowWeWorkHere(reader, WS)).not.toBeNull();
    const refused = await runWithGrant(grantOn(WS_SRC), () =>
      readHowWeWorkHere(reader, WS)
    );
    expect(refused).toBeNull();
    const allowed = await runWithGrant(grantOn(WS), () =>
      readHowWeWorkHere(reader, WS)
    );
    expect(allowed).not.toBeNull();
  });

  it("nothing is cached across grants: an unfenced read never serves a fenced key, nor the reverse", async () => {
    clearSpaceContractCache();
    // An unfenced read fills the cache for (Alice, WS) ...
    await readSpaceContractShared(reader, WS);
    // ... a key whose grant excludes WS must still be refused, not served it.
    await expect(
      runWithGrant(grantOn(WS_SRC), () => readSpaceContractShared(reader, WS))
    ).rejects.toThrow(/No space .* that you can see/);
    // A fenced read is kept under ITS grant only: the same grant again is
    // served, a different grant and an unfenced reader each read once.
    clearSpaceContractCache();
    let reads = 0;
    const counting = (async (...a: Parameters<typeof readSpaceContract>) => {
      reads++;
      return readSpaceContract(...a);
    }) as typeof readSpaceContract;
    const asGrant = (g: KeyGrant) =>
      runWithGrant(g, () =>
        readSpaceContractShared(reader, WS, { read: counting })
      );
    await asGrant(grantOn(WS));
    await asGrant(grantOn(WS));
    expect(reads).toBe(1);
    // Same user, a WIDER fenced grant: never served the narrower key's read.
    await asGrant(grantOn(WS, WS_SRC));
    expect(reads).toBe(2);
    // The unfenced reader never gets a fenced key's read, and the reverse.
    await readSpaceContractShared(reader, WS, { read: counting });
    expect(reads).toBe(3);
    await asGrant(grantOn(WS));
    expect(reads).toBe(3);
  });

  it("orient pinned on a space: refused as not-accessible when the grant does not name it, its candidates only the granted spaces", async () => {
    const pin = (ws: string, grant: KeyGrant) =>
      runWithGrant(grant, () =>
        discover({
          caller: {} as never,
          userId: ALICE,
          authScopes: [],
          scope: ["workspaces"],
          workspaceId: ws,
        }).catch((e: Error) => e)
      );
    const refused = await pin(WS, grantOn(WS_SRC));
    expect(refused).toBeInstanceOf(WorkspaceNotAccessibleError);
    const msg = (refused as Error).message;
    // Alice may read both spaces; the key's grant names only Brand.
    expect(msg).toContain("Brand");
    expect(msg).not.toContain("Builder");
    // Same answer as a space that does not exist.
    const ghost = "13131313-1313-4313-8313-131313131313";
    const absent = await pin(ghost, grantOn(WS_SRC));
    expect(absent).toBeInstanceOf(WorkspaceNotAccessibleError);
    expect((absent as Error).message.replace(ghost, "<id>")).toBe(
      msg.replace(WS, "<id>")
    );
    // A project-only grant names no space.
    expect(await pin(WS, projectOnlyGrant)).toBeInstanceOf(
      WorkspaceNotAccessibleError
    );
  });
});

// ── The whole orient lens is the granted spaces, not only the pin ────────────
describe("orient under a key's grant", () => {
  const CAROL = "user-carol";
  const anyCaller = new Proxy(
    {},
    { get: () => new Proxy({}, { get: () => async () => [] }) }
  ) as never;
  const orient = (grant: KeyGrant | null, workspaceId?: string) => {
    const run = () =>
      discover({
        caller: anyCaller,
        userId: ALICE,
        authScopes: [],
        scope: ["workspaces"],
        // Full: light hides spaces that hold no entities yet.
        detail: "full",
        ...(workspaceId ? { workspaceId } : {}),
      });
    return grant ? runWithGrant(grant, run) : run();
  };
  const ids = (r: Awaited<ReturnType<typeof discover>>) =>
    (r.workspaces ?? []).map((w) => w.id).sort();

  beforeAll(async () => {
    await q(
      `insert into users (id, name, email, user_type) values ($1,'Carol','carol@x.io','human')`,
      [CAROL]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values (gen_random_uuid(),$1,$2,'editor',now())`,
      [WS, CAROL]
    );
  });

  it("an unfenced key lists every space the person reads", async () => {
    expect(ids(await orient(null))).toEqual([WS, WS_SRC].sort());
  });

  it("a grant naming one space lists that space only: no other space's name, purpose or people", async () => {
    const r = await orient(grantOn(WS_SRC));
    expect(ids(r)).toEqual([WS_SRC]);
    const text = JSON.stringify(r);
    expect(text).not.toContain("Builder");
    expect(text).not.toContain(WS);
    expect(text).not.toContain("Keep findings moving to verified");
    // The roster is read from a granted space (Brand: Alice only), never
    // from the space the grant excludes (Builder holds Carol).
    expect(JSON.stringify(r.teamRoster ?? {})).not.toContain("Carol");
  });

  it("a grant naming a space whose people include Carol lists her: the roster is read from the granted space", async () => {
    const r = await orient(grantOn(WS));
    expect(ids(r)).toEqual([WS]);
    expect(JSON.stringify(r.teamRoster ?? {})).toContain("Carol");
  });

  it("a project-only grant lists no space", async () => {
    expect(ids(await orient(projectOnlyGrant))).toEqual([]);
  });

  it.each([
    ["a grant naming the space", () => grantOn(WS)],
    ["an unfenced key (no grant)", () => null],
    ["a `*` key", () => unfencedGrant],
  ])(
    "a pin on a granted space SUCCEEDS with its brief: %s",
    async (_n, grant) => {
      const r = await orient(grant(), WS);
      expect(ids(r)).toEqual([WS]);
      expect(JSON.stringify(r.brief)).toContain(
        "Keep findings moving to verified"
      );
    }
  );
});

describe("the space catalog and the listing doors under a key's grant", () => {
  it("listSpaceCandidates reads the granted spaces only", async () => {
    const { listSpaceCandidates } =
      await import("../discover/space-catalog.js");
    const all = await listSpaceCandidates(ALICE);
    expect(all.map((c) => c.workspaceId).sort()).toEqual([WS, WS_SRC].sort());
    const some = await runWithGrant(grantOn(WS_SRC), () =>
      listSpaceCandidates(ALICE)
    );
    expect(some.map((c) => c.workspaceId)).toEqual([WS_SRC]);
    expect(JSON.stringify(some)).not.toContain("Builder");
  });
});

describe("the shared contract read is kept per grant", () => {
  it("a `*` key keeps the shared read (one read for two calls); a fenced key keeps its own, by grant fingerprint", async () => {
    let reads = 0;
    const counting = (async (...a: Parameters<typeof readSpaceContract>) => {
      reads++;
      return readSpaceContract(...a);
    }) as typeof readSpaceContract;
    clearSpaceContractCache();
    for (let i = 0; i < 2; i++)
      await runWithGrant(unfencedGrant, () =>
        readSpaceContractShared(reader, WS, { read: counting })
      );
    expect(reads).toBe(1);
    clearSpaceContractCache();
    reads = 0;
    for (let i = 0; i < 2; i++)
      await runWithGrant(grantOn(WS), () =>
        readSpaceContractShared(reader, WS, { read: counting })
      );
    expect(reads).toBe(1);
  });
});

describe("Hub GET /workspaces under a key's grant", () => {
  const list = async (grant: KeyGrant | null) => {
    const { OpenAPIHono } = await import("@hono/zod-openapi");
    const { registerWorkspacesRoutes } =
      await import("../../routers/hub-protocol/rest/workspaces.js");
    const app = new OpenAPIHono();
    app.use("*", async (c, next) => {
      c.set("userId" as never, ALICE as never);
      c.set("scopes" as never, ["hub-protocol.read"] as never);
      await next();
    });
    registerWorkspacesRoutes(app as never);
    const call = () => app.request("/workspaces");
    const res = await (grant ? runWithGrant(grant, call) : call());
    expect(res.status).toBe(200);
    return (
      (await res.json()) as { workspaces: Array<{ id: string }> }
    ).workspaces
      .map((w) => w.id)
      .sort();
  };
  it("lists the granted spaces only; an unfenced key lists every space the person reads", async () => {
    expect(await list(null)).toEqual([WS, WS_SRC].sort());
    expect(await list(grantOn(WS_SRC))).toEqual([WS_SRC]);
    expect(await list(projectOnlyGrant)).toEqual([]);
  });
});

describe("suggestSpacesForKinds (find and ask hints) under a key's grant", () => {
  const E1 = "aaaaaaaa-0000-4000-8000-000000000001";
  const E2 = "aaaaaaaa-0000-4000-8000-000000000002";
  const E3 = "aaaaaaaa-0000-4000-8000-000000000003";
  beforeAll(async () => {
    // Builder holds two findings, Brand one: both spaces are Alice's.
    for (const [id, ws] of [
      [E1, WS],
      [E2, WS],
      [E3, WS_SRC],
    ] as const)
      await q(
        `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, created_at, updated_at)
         values ($1,$2,$3,$4,'finding','f','{}'::jsonb,now(),now())`,
        [id, ALICE, ws, FINDING]
      );
  });
  const hint = async (grant: KeyGrant | null) => {
    const { suggestSpacesForKinds } =
      await import("../discover/space-catalog.js");
    const run = () => suggestSpacesForKinds(ALICE, ["finding"]);
    const r = await (grant ? runWithGrant(grant, run) : run());
    if (!r || !("matches" in r)) throw new Error(JSON.stringify(r));
    return r.matches.map((m) => m.workspaceId);
  };
  it("names the spaces holding the kind: every space for an unfenced key, the granted one only for a grant", async () => {
    expect(await hint(null)).toEqual([WS, WS_SRC]);
    expect(await hint(grantOn(WS_SRC))).toEqual([WS_SRC]);
    expect(await hint(projectOnlyGrant)).toEqual([]);
  });
});

describe("MCP synap_list_workspaces under a key's grant", () => {
  const list = async (grant: KeyGrant | null) => {
    const { workspaceHandlers } =
      await import("../../routers/mcp/handlers/workspace.js");
    const run = () =>
      workspaceHandlers.synap_list_workspaces!({
        toolName: "synap_list_workspaces",
        args: {},
        userId: ALICE,
        apiKeyScopes: ["mcp.read"],
      } as never);
    const res = await (grant ? runWithGrant(grant, run) : run());
    const body = JSON.parse((res.content?.[0] as { text: string }).text) as {
      error?: string;
      count: number;
      workspaces: Array<{ id: string }>;
    };
    if (body.error) throw new Error(body.error);
    return body;
  };
  it("lists the granted spaces only, and counts only them", async () => {
    const all = await list(null);
    expect(all.workspaces.map((w) => w.id).sort()).toEqual([WS, WS_SRC].sort());
    const some = await list(grantOn(WS_SRC));
    expect(some.workspaces.map((w) => w.id)).toEqual([WS_SRC]);
    expect(some.count).toBe(1);
    expect((await list(projectOnlyGrant)).workspaces).toEqual([]);
  });
});

describe("a kept contract never outlives the reader's access or hides a fix", () => {
  it("the skills door's reader refuses a person removed from the space after a hit", async () => {
    clearSpaceContractCache();
    const CAROL = "user-carol";
    await q(
      `insert into users (id, name, email, user_type) values ($1,'Carol',$2,'human')`,
      [CAROL, `${CAROL}@x.io`]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values (gen_random_uuid(),$1,$2,'editor',now())`,
      [WS, CAROL]
    );
    const carol = { userId: CAROL };
    expect(await readHowWeWorkHere(carol, WS)).not.toBeNull();
    expect(await readHowWeWorkHere(carol, WS)).not.toBeNull(); // a kept hit
    await q(`delete from workspace_members where user_id = $1`, [CAROL]);
    expect(await readHowWeWorkHere(carol, WS)).toBeNull();
  });

  it("a health check reads the contract fresh: a fix is seen at once", async () => {
    clearSpaceContractCache();
    const { spaceHealthSources } = await import("./space-health-sources.js");
    const first = await spaceHealthSources(reader, WS).contract();
    await q(`update workspaces set name = 'Builder renamed' where id = $1`, [
      WS,
    ]);
    try {
      const second = await spaceHealthSources(reader, WS).contract();
      expect(first.name).toBe("Builder");
      expect(second.name).toBe("Builder renamed");
    } finally {
      await q(`update workspaces set name = 'Builder' where id = $1`, [WS]);
    }
  });
});
