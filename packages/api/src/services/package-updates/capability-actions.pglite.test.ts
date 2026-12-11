/**
 * A capability update said as actions (design b6e873ea S2): added, changed
 * and removed against the container's live member skills, and what on the
 * pod calls an action the update removes or re-argues. Real queries on
 * pglite (the member links, the jsonb containment reads of automations and
 * playbooks); the comparator is the reconcile's own.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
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
  return { ...actual, db: drizzle(client, { schema }) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  capabilityActionDiff,
  capabilityUpdateActions,
} from "./capability-actions.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    return `"${c.name}" ${type}${pk}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const CAP = randomUUID();

const verb = (name: string, parameters: Record<string, string>) => ({
  name,
  kind: "declarative",
  scope: "pod",
  description: `${name} does it`,
  parameters,
});

async function seedMember(v: ReturnType<typeof verb>) {
  const id = randomUUID();
  await q(
    `insert into skills (id, name, kind, scope, description, parameters) values ($1,$2,$3,$4,$5,$6::jsonb)`,
    [id, v.name, v.kind, v.scope, v.description, JSON.stringify(v.parameters)]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1,'skill',$2,'capability',$3,'member_of')`,
    [randomUUID(), id, CAP]
  );
}

beforeAll(async () => {
  for (const t of [
    schema.skills,
    schema.links,
    schema.automations,
    schema.playbooks,
  ] as unknown as PgTable[])
    await h.client!.exec(ddlFor(t));
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from skills; delete from links; delete from automations; delete from playbooks;`
  );
  // On the pod: get (args owner, repo), list (owner, repo), log (job).
  await seedMember(verb("gh_get", { owner: "string", repo: "string" }));
  await seedMember(verb("gh_list", { owner: "string", repo: "string" }));
  await seedMember(verb("gh_log", { job: "string" }));
});

/** The catalog's next version: get re-argued, list reworded, log removed, merge added. */
const NEXT = {
  profiles: [],
  capability: {
    key: "gh",
    skills: [
      verb("gh_get", { owner: "string", repo: "string", number: "number" }),
      {
        ...verb("gh_list", { owner: "string", repo: "string" }),
        description: "new words",
      },
      verb("gh_merge", { owner: "string" }),
    ],
  },
};

describe("capabilityUpdateActions", () => {
  it("says the update as actions: added, changed, removed", async () => {
    const out = await capabilityUpdateActions([CAP], NEXT);
    expect(out.added).toEqual(["gh_merge"]);
    expect(out.changed).toEqual(["gh_get", "gh_list"]);
    expect(out.removed).toEqual(["gh_log"]);
  });

  it("names what on the pod calls a removed or re-argued action, and only those", async () => {
    await q(
      `insert into automations (id, name, status, flow_definition) values ($1,'Nightly CI digest','active',$2::jsonb)`,
      [
        randomUUID(),
        JSON.stringify({
          nodes: [{ id: "n1", type: "capability", data: { verbId: "gh_log" } }],
          edges: [],
        }),
      ]
    );
    // Archived: never named.
    await q(
      `insert into automations (id, name, status, flow_definition) values ($1,'Old digest','archived',$2::jsonb)`,
      [
        randomUUID(),
        JSON.stringify({
          nodes: [{ id: "n1", type: "capability", data: { verbId: "gh_log" } }],
          edges: [],
        }),
      ]
    );
    const book = randomUUID();
    await q(
      `insert into playbooks (id, name, status, tools, stages) values ($1,'Ship a change','active','[]'::jsonb,$2::jsonb)`,
      [book, JSON.stringify([{ key: "checks", tools: ["gh_get"] }])]
    );
    // Uses an action whose words changed only: not at risk.
    await q(
      `insert into playbooks (id, name, status, tools, stages) values ($1,'Triage','active',$2::jsonb,'[]'::jsonb)`,
      [randomUUID(), JSON.stringify(["gh_list"])]
    );

    const out = await capabilityUpdateActions([CAP], NEXT);
    expect(out.breaking).toEqual([
      {
        action: "gh_log",
        change: "removed",
        usedBy: [
          {
            kind: "automation",
            id: expect.any(String),
            name: "Nightly CI digest",
          },
        ],
      },
      {
        action: "gh_get",
        change: "arguments",
        usedBy: [{ kind: "playbook", id: book, name: "Ship a change" }],
      },
    ]);
  });

  it("nothing uses them: nothing breaks", async () => {
    expect((await capabilityUpdateActions([CAP], NEXT)).breaking).toEqual([]);
  });
});

describe("capabilityActionDiff", () => {
  it("a declared name with a {{param}} never calls a live action removed", () => {
    const out = capabilityActionDiff([{ name: "acme fetch" }], {
      skills: [{ name: "{{name}} fetch" }],
    });
    expect(out.removed).toEqual([]);
  });
});
