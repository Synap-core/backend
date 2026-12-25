/**
 * No playbook is offered for a record that is finished, or past the playbook's
 * stages: at every place that offers one. The case that was found: a PAID
 * invoice came back from a capture with "Bill a client" and a ready start.
 *
 * REAL, on PGlite: the records, the playbooks floor, the rule, and each door
 * (`loadStartWorkOffers` behind capture, `matchPlaybooks` behind
 * match_playbooks, `askCouldStart`, `matchSessionTemplate` behind a start and
 * its nudges). STUBBED: the lifecycle read, which has its own tests.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  apiKeys,
  entities,
  entityFacets,
  playbooks,
  podMembers,
  ProfileResolutionService,
  profiles,
  projectMembers,
  projects,
  relations,
  spaceAccess,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { matchPlaybooks } from "../../routers/playbooks.js";
import { askCouldStart } from "../../routers/mcp/handlers/ask-could-start.js";
import { matchSessionTemplate } from "../focus-sessions/match-session-template.js";
import { loadStartWorkOffers } from "../routing/start-work-offers.js";
import { playbookFitsState, unfitForRecord } from "./record-state.js";

const ME = "user-me";
const WS = randomUUID();
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const option = (key: string, category: string) => ({ key, category });
/** Each kind: its states, the playbook made for it, an open and a done record. */
const KINDS = [
  {
    slug: "invoice",
    property: "status",
    options: [
      option("draft", "planned"),
      option("sent", "started"),
      option("overdue", "started"),
      option("paid", "done"),
      option("void", "lost"),
    ],
    // As shipped: its last stages carry `paid` themselves.
    playbook: "Bill a client",
    stages: ["draft", "paid", "overdue"],
    open: "draft",
    done: "paid",
    profileId: randomUUID(),
    openId: randomUUID(),
    doneId: randomUUID(),
  },
  {
    slug: "deal",
    property: "commercialStage",
    options: [
      option("proposal", "started"),
      option("won", "done"),
      option("lost", "lost"),
    ],
    playbook: "Win a deal",
    stages: ["proposal"],
    open: "proposal",
    done: "won",
    profileId: randomUUID(),
    openId: randomUUID(),
    doneId: randomUUID(),
  },
  {
    slug: "positioning",
    property: "state",
    options: [option("draft", "started"), option("approved", "done")],
    playbook: "Write the positioning",
    stages: ["draft"],
    open: "draft",
    done: "approved",
    profileId: randomUUID(),
    openId: randomUUID(),
    doneId: randomUUID(),
  },
] as const;

beforeAll(async () => {
  for (const t of [
    playbooks,
    workspaces,
    workspaceMembers,
    projects,
    projectMembers,
    podMembers,
    apiKeys,
    spaceAccess,
    users,
    entities,
    entityFacets,
    profiles,
    // The floor on records reads it.
    relations,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  await q(`insert into workspaces (id, owner_id, name) values ($1, $2, 'w')`, [
    WS,
    ME,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, ME]
  );
  for (const k of KINDS) {
    await q(
      `insert into profiles (id, slug, profile_kind) values ($1, $2, 'kind')`,
      [k.profileId, k.slug]
    );
    for (const [id, state] of [
      [k.openId, k.open],
      [k.doneId, k.done],
    ])
      await q(
        `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, $4, $5, $6::jsonb)`,
        [
          id,
          ME,
          WS,
          k.slug,
          `Vance ${k.slug} ${state}`,
          JSON.stringify({ [k.property]: state }),
        ]
      );
    await q(
      `insert into playbooks (id, created_by, workspace_id, name, status, stages, subject_profile, metadata, params, version, created_at, updated_at)
       values ($1, $2, $3, $4, 'active', $5::jsonb, $6::jsonb, '{}'::jsonb, '[]'::jsonb, 1, now(), now())`,
      [
        randomUUID(),
        ME,
        WS,
        k.playbook,
        JSON.stringify(
          k.stages.map((s) => ({ key: s, name: s, subjectStatus: s }))
        ),
        JSON.stringify({
          profileSlug: k.slug,
          activators: [{ on: "created", mode: "propose" }],
        }),
      ]
    );
  }
  vi.spyOn(
    ProfileResolutionService.prototype,
    "getEffectiveLifecycles"
  ).mockImplementation(
    async (ids) =>
      new Map(
        KINDS.filter((k) => ids.includes(k.profileId)).map((k) => [
          k.profileId,
          { propertySlug: k.property, options: k.options } as never,
        ])
      )
  );
});

type Kind = (typeof KINDS)[number];
const ctx = { userId: ME, isHubProtocol: true, workspaceId: WS };

/** Every place that offers a playbook for a record: the names it offers. */
const PLACES: Record<string, (k: Kind, id: string) => Promise<string[]>> = {
  "capture, create and update (what landed)": async (_k, id) => {
    const out = await loadStartWorkOffers({
      ctx,
      viewer: { userId: ME, roster: false },
      landed: [{ kind: "entity", id } as never],
      workspaceId: WS,
      matchers: {
        playbooks: (args) => matchPlaybooks(ctx, args) as never,
        rules: async () => ({ matches: [], proposedPlaybookIds: new Set() }),
      },
    });
    if (out.status !== "ok") throw new Error(JSON.stringify(out));
    return out.offers.flatMap((o) => (o.kind === "process" ? [o.name] : []));
  },
  match_playbooks: async (k, id) =>
    (
      await matchPlaybooks(ctx, {
        workspaceId: WS,
        entityId: id,
        profileSlug: k.slug,
        intentText: k.playbook,
      })
    ).map((r) => r.name),
  ask: async (k, id) => {
    const out = await askCouldStart({
      query: `${k.playbook} for Vance ${k.slug}`,
      userId: ME,
      sources: [{ substrate: "semantic", id, title: `Vance ${k.slug}` }],
    });
    if (out && "status" in out) throw new Error("not read");
    return (out?.fits ?? []).map((f) => f.name);
  },
  "a start and its nudges": async (k, id) =>
    (
      await matchSessionTemplate({
        userId: ME,
        workspaceId: WS,
        goal: k.playbook,
        subjectEntityId: id,
      })
    ).candidates.map((c) => c.name),
};

describe.each(Object.entries(PLACES))("%s", (_place, offered) => {
  it.each(KINDS.map((k) => [k.done, k.slug, k] as const))(
    "a %s %s is not offered its playbook; an open one is",
    async (_state, _slug, k) => {
      expect(await offered(k, k.openId)).toContain(k.playbook);
      expect(await offered(k, k.doneId)).not.toContain(k.playbook);
    }
  );
});

describe("a state that cannot be read is no offer", () => {
  const invoice = KINDS[0];
  const bill = {
    id: "p",
    subjectProfile: { profileSlug: "invoice" },
    stages: [],
  } as never;
  const unfit = (entityId: string) =>
    unfitForRecord({ userId: ME, entityId, offered: [bill] });

  it("a failed read, a record that is not there, another person's record", async () => {
    expect([...(await unfit(invoice.openId))]).toEqual([]);
    expect([...(await unfit(randomUUID()))]).toEqual(["p"]);
    expect([
      ...(await unfitForRecord({
        userId: "someone-else",
        entityId: invoice.openId,
        offered: [bill],
      })),
    ]).toEqual(["p"]);
    await h.client!.exec(`alter table entities rename to gone`);
    try {
      expect([...(await unfit(invoice.openId))]).toEqual(["p"]);
    } finally {
      await h.client!.exec(`alter table gone rename to entities`);
    }
  });

  it("a status the lifecycle does not know, or none where the stages move one", () => {
    const staged = {
      subjectProfile: { profileSlug: "invoice" },
      stages: [{ key: "a", name: "A", subjectStatus: "draft" }],
    } as never;
    const face = (status: string | null, options?: Kind["options"]) => ({
      status,
      category: null,
      ...(options ? { options } : {}),
    });
    expect(playbookFitsState(staged, face("odd", invoice.options))).toBe(0);
    expect(playbookFitsState(staged, face(null))).toBe(0);
    // Not started yet, and its stages begin there.
    expect(playbookFitsState(staged, face(null, invoice.options))).toBe(2);
  });

  it("an open status between two stages still fits; one past the last does not", () => {
    const at = (status: string, ...carried: string[]) =>
      playbookFitsState(
        {
          subjectProfile: { profileSlug: "invoice" },
          stages: carried.map((s) => ({ key: s, name: s, subjectStatus: s })),
        } as never,
        { status, category: null, options: invoice.options }
      );
    expect(at("sent", "draft", "paid")).toBe(2);
    expect(at("sent", "draft")).toBe(0);
  });

  it("a finished status is offered only the playbook that names it as its moment", () => {
    const repurpose = {
      subjectProfile: {
        profileSlug: "invoice",
        activators: [{ on: "enters_status", mode: "propose", status: "paid" }],
      },
      stages: [],
    } as never;
    const at = (status: string) =>
      playbookFitsState(repurpose, {
        status,
        category: null,
        options: invoice.options,
      });
    expect(at("paid")).toBe(3);
    expect(at("sent")).toBe(0);
  });
});
