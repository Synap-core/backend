/**
 * The whole graph (`graph.skeleton`, frame contract 20, decision 2329f2e0)
 * on PGlite, through the REAL frame read table (`runFrameReadOp`), the REAL
 * entity floor (`entityLensWhere`) and the REAL `relations` visibility rule
 * (`scopedDb`).
 *
 *   W   Alice's space; Bob is a member.  WA  Alice's alone.  WB  Bob's alone.
 *   P   a project entity in W; ADA is filed in it.
 *
 * Rows, each ruling out a wrong outcome:
 *  - Bob (a member) reads only what he reads: W's things and his own in WB,
 *    never Alice's in WA; the relation Bob made from his thing to Alice's
 *    hidden one never crosses (rules out "an edge reveals a hidden thing");
 *    nor do Alice's edges between two things Bob reads, made in her own
 *    space or pod-wide (rules out "the relation floor is the things'");
 *  - Alice's whole floor, no preview or property in the answer;
 *  - the space lens: in W, only W's things (no WA, no pod-wide);
 *  - the project lens (no space) and the project filter (in W): only what
 *    is filed in P;
 *  - the ceiling: cut, and `total` says how many there are;
 *  - the version: the same data answers `unchanged`; a renamed thing does
 *    not;
 *  - a viewer with no user: refused;
 *  - a pod admin (Carol, owner of the pod-admin space, member of no other)
 *    reads with the Entities list's scope: every thing of the pod and the
 *    links between them; inside a space lens, through an agent, a key bound
 *    to a space or a key with a grant she keeps her own floor (rules out
 *    "admin scope leaks to a key"); through any surface but the Entities
 *    page's placed whole-graph cell (a cell under review, a cell version, a
 *    draft, another cell) too (rules out "Run with my data hands a reviewed
 *    cell the pod"), and Bob,
 *    a member, keeps his (rules out "every viewer reads pod-wide").
 *
 * Stubbed: `db`/`getDb` → a PGlite drizzle over every schema table; the event
 * repository (no-op). Not seen: production Postgres plans (measured on the
 * live pod, PR body), the frame door's declaration check
 * (`frame-read.pglite.test.ts`, every op alike).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});

import { runWithGrant, type KeyGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runFrameReadOp, readProjectGraphSkeleton } from "./frame-read-ops.js";
import { readGraphSkeleton } from "./frame-maps.js";
import { placedWholeGraph } from "./frame-read.js";
import type { Context } from "../../types/context.js";
import type {
  GraphSkeletonAnswer,
  GraphSkeletonRead,
} from "@synap-core/types/cell-bridge";

const ALICE = randomUUID();
const BOB = randomUUID();
const W = randomUUID();
const WA = randomUUID();
const WB = randomUUID();
const P = randomUUID(); // the project entity, in W
const ADA = randomUUID(); // W, in P
const ACME = randomUUID(); // W
const SECRET = randomUUID(); // WA: Alice's alone
const BOBS = randomUUID(); // WB: Bob's alone
const CAROL = randomUUID(); // pod admin, member of no space with things
const PA = randomUUID(); // the pod-admin system space

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const as = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as unknown as Context;

async function skeleton(
  userId: string,
  workspaceId: string | null,
  params: Record<string, string> = {},
  projectFilter?: string,
  // Read as the Entities page's own placed whole-graph cell (the one surface
  // where a pod admin may read pod-wide), unless a case says otherwise.
  placedWholeGraph = true
): Promise<GraphSkeletonAnswer> {
  const read = (await runFrameReadOp(
    as(userId),
    "graph.skeleton",
    params,
    workspaceId,
    projectFilter,
    { placedWholeGraph }
  )) as GraphSkeletonRead;
  if (read.unchanged) throw new Error("expected data");
  return read;
}

/** The answer's things by id, and its links as `source>target:relation` of ids. */
function picture(a: GraphSkeletonAnswer) {
  const links: string[] = [];
  for (let i = 0; i < a.links.length; i += 3) {
    links.push(
      `${a.nodes.id[a.links[i]!]}>${a.nodes.id[a.links[i + 1]!]}:${a.relations[a.links[i + 2]!]}`
    );
  }
  return { ids: [...a.nodes.id].sort(), links: links.sort() };
}

beforeAll(async () => {
  await import("@synap/database");
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1,'W',$4,'{}'::jsonb), ($2,'WA',$4,'{}'::jsonb), ($3,'WB',$5,'{}'::jsonb)`,
    [W, WA, WB, ALICE, BOB]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values
       ($1,$4,'owner'), ($1,$5,'member'), ($2,$4,'owner'), ($3,$5,'owner')`,
    [W, WA, WB, ALICE, BOB]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, preview, updated_at) values
       ($1,$6,$7,'project','Launch',null, now() - interval '5 minutes'),
       ($2,$6,$7,'person','Ada',null, now() - interval '4 minutes'),
       ($3,$6,$7,'company','Acme','private notes', now() - interval '3 minutes'),
       ($4,$6,$8,'note','Secret plan',null, now() - interval '2 minutes'),
       ($5,$9,$10,'note','Bob''s note',null, now() - interval '1 minutes')`,
    [P, ADA, ACME, SECRET, BOBS, ALICE, W, WA, BOB, WB]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_kind, target_kind, source_entity_id, target_entity_id, type) values
       ($1,$2,$3,'entity','entity',$4,$5,'works_at'),
       ($6,$2,$3,'entity','entity',$4,$7,'belongs_to_project'),
       ($8,$2,$9,'entity','entity',$5,$10,'mentions'),
       ($11,$12,$13,'entity','entity',$14,$10,'spies_on'),
       ($15,$12,$3,'entity','entity',$14,$4,'knows'),
       ($16,$2,$9,'entity','entity',$4,$5,'private_link'),
       ($17,$2,null,'entity','entity',$5,$4,'own_link')`,
    [
      randomUUID(),
      ALICE,
      W,
      ADA,
      ACME,
      randomUUID(),
      P,
      randomUUID(),
      WA,
      SECRET,
      randomUUID(),
      BOB,
      WB,
      BOBS,
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ]
  );
});

describe("graph.skeleton: the access floor", () => {
  it("a member reads only what they read, and no relation to a hidden thing", async () => {
    const a = await skeleton(BOB, null);
    const { ids, links } = picture(a);
    expect(ids).toEqual([P, ADA, ACME, BOBS].sort());
    // Bob's own edge to Alice's hidden note is dropped with the note.
    expect(links).toEqual(
      [
        `${ADA}>${ACME}:works_at`,
        `${ADA}>${P}:belongs_to_project`,
        `${BOBS}>${ADA}:knows`,
      ].sort()
    );
    const text = JSON.stringify(a);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("Secret plan");
    expect(text).not.toContain("spies_on");
    expect(text).not.toContain("mentions");
    // Alice's edges between two things Bob reads: her space's, and pod-wide.
    expect(text).not.toContain("private_link");
    expect(text).not.toContain("own_link");
    expect(a.total).toBe(4);
    expect(a.cut).toBe(false);
  });

  it("the owner reads her whole floor: ids, kinds and titles only", async () => {
    const a = await skeleton(ALICE, null);
    expect(picture(a).ids).toEqual([P, ADA, ACME, SECRET].sort());
    expect(picture(a).links).toEqual(
      expect.arrayContaining([
        `${ACME}>${SECRET}:mentions`,
        `${ADA}>${ACME}:private_link`,
        `${ACME}>${ADA}:own_link`,
      ])
    );
    const at = a.nodes.id.indexOf(ACME);
    expect(a.kinds[a.nodes.kind[at]!]).toBe("company");
    expect(a.nodes.title[at]).toBe("Acme");
    expect(JSON.stringify(a)).not.toContain("private notes");
    // Most recently changed first.
    expect(a.nodes.id[0]).toBe(SECRET);
  });

  it("a viewer with no user is refused", async () => {
    await expect(
      runFrameReadOp(
        { authenticated: false, userId: null, workspaceId: null } as never,
        "graph.skeleton",
        {},
        null
      )
    ).rejects.toThrow();
  });
});

describe("graph.skeleton: the lens", () => {
  it("in a space, only that space's things", async () => {
    const a = await skeleton(ALICE, W);
    expect(picture(a).ids).toEqual([P, ADA, ACME].sort());
    expect(JSON.stringify(a)).not.toContain(SECRET);
  });

  it("on a project, only what is filed in it, read once over the floor", async () => {
    const read = (await readProjectGraphSkeleton(
      as(ALICE),
      P,
      {}
    )) as GraphSkeletonAnswer;
    expect(picture(read).ids).toEqual([P, ADA].sort());
    expect(picture(read).links).toEqual([`${ADA}>${P}:belongs_to_project`]);
  });

  it("under a project filter, what the space holds of the project", async () => {
    const a = await skeleton(BOB, W, {}, P);
    expect(picture(a).ids).toEqual([P, ADA].sort());
  });
});

describe("graph.skeleton: the ceiling and the version", () => {
  it("above the ceiling: cut, with how many there are", async () => {
    const read = (await readGraphSkeleton(
      as(ALICE),
      { workspaceId: null },
      undefined,
      { maxNodes: 2 }
    )) as GraphSkeletonAnswer;
    expect(read.nodes.id).toEqual([SECRET, ACME]);
    expect(read.total).toBe(4);
    expect(read.cut).toBe(true);
    expect(picture(read).links).toEqual([`${ACME}>${SECRET}:mentions`]);
  });

  it("the version it holds answers unchanged; a renamed thing does not", async () => {
    const first = await skeleton(ALICE, W);
    const again = await runFrameReadOp(
      as(ALICE),
      "graph.skeleton",
      { version: first.version },
      W
    );
    expect(again).toEqual({ unchanged: true, version: first.version });
    // Another lens is other data: never "unchanged" on a stale version.
    const other = await skeleton(ALICE, null, { version: first.version });
    expect(other.version).not.toBe(first.version);

    await q(`update entities set title = 'Acme Inc' where id = $1`, [ACME]);
    const renamed = await skeleton(ALICE, W, { version: first.version });
    expect(renamed.version).not.toBe(first.version);
    expect(renamed.nodes.title).toContain("Acme Inc");
    await q(`update entities set title = 'Acme' where id = $1`, [ACME]);
  });
});

describe("graph.skeleton: a pod admin reads as the Entities list does", () => {
  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings, system_slug) values ($1,'Pod admin',$2,'{}'::jsonb,'pod-admin')`,
      [PA, CAROL]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
      [PA, CAROL]
    );
  });

  it("every thing of the pod and the links between them", async () => {
    const a = await skeleton(CAROL, null);
    expect(picture(a).ids).toEqual([P, ADA, ACME, SECRET, BOBS].sort());
    expect(picture(a).links).toEqual(
      expect.arrayContaining([
        `${BOBS}>${SECRET}:spies_on`,
        `${ACME}>${SECRET}:mentions`,
        `${ADA}>${ACME}:private_link`,
      ])
    );
  });

  it("inside a space lens, the floor holds (the door lets her read only a space she reads)", async () => {
    const a = await skeleton(CAROL, WB);
    expect(a.nodes.id).toEqual([]);
  });

  it("through an agent or a key bound to a space, her own floor", async () => {
    for (const ctx of [
      {
        authenticated: true,
        userId: CAROL,
        workspaceId: null,
        agentUserId: randomUUID(),
      },
      {
        authenticated: true,
        userId: CAROL,
        workspaceId: null,
        keyWorkspaceId: PA,
      },
    ]) {
      const read = (await runFrameReadOp(
        ctx as unknown as Context,
        "graph.skeleton",
        {},
        null,
        undefined,
        { placedWholeGraph: true }
      )) as GraphSkeletonAnswer;
      expect(read.nodes.id).toEqual([]);
    }
  });

  it("through a key with a grant and no binding (even a full-access one), her own floor", async () => {
    // A full-access key: every permission, any space (no workspace list).
    const grant: KeyGrant = {
      scopes: [{ permissions: ["*"], workspaceIds: null }],
      clientId: null,
    };
    const read = (await runWithGrant(grant, () =>
      runFrameReadOp(as(CAROL), "graph.skeleton", {}, null, undefined, {
        placedWholeGraph: true,
      })
    )) as GraphSkeletonAnswer;
    expect(read.nodes.id).toEqual([]);
  });

  it("through any other surface (a cell under review, a cell version, a draft), her own floor", async () => {
    // The door judges the surface: only the Entities page's placed cell.
    const BUNDLE = "synap-renderers";
    expect(
      placedWholeGraph(
        { kind: "cell", typeKey: `cell:${BUNDLE}:entity-graph` },
        BUNDLE
      )
    ).toBe(true);
    for (const surface of [
      { kind: "proposal", proposalId: randomUUID() },
      { kind: "cell-version", cellId: randomUUID(), version: 2 },
      { kind: "draft", draftId: randomUUID() },
      { kind: "document", id: randomUUID() },
      { kind: "cell", typeKey: "generated:person-card" },
      { kind: "cell", typeKey: `cell:${BUNDLE}:data-map` },
      // Another package's cell named like the graph (a marketplace install).
      { kind: "cell", typeKey: "cell:other-pkg:entity-graph" },
    ] as const) {
      expect(placedWholeGraph(surface, BUNDLE), surface.kind).toBe(false);
    }
    // No renderer bundle installed: no cell is the placed graph.
    expect(
      placedWholeGraph(
        { kind: "cell", typeKey: `cell:${BUNDLE}:entity-graph` },
        null
      )
    ).toBe(false);
    const read = await skeleton(CAROL, null, {}, undefined, false);
    expect(read.nodes.id).toEqual([]);
  });

  it("a member keeps their own floor", async () => {
    const a = await skeleton(BOB, null);
    expect(JSON.stringify(a)).not.toContain(SECRET);
  });
});
