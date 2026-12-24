/**
 * `govConfig.skillHosts` — the hosts each skill declares its sandbox may call
 * (`skills.metadata.allowedHosts`), for pod admin's "Where the pod may call".
 * Through the real procedure on real Postgres (PGlite).
 *
 * Pinned: only ACTIVE skills that declare a non-empty list are listed; the
 * hosts are de-duplicated and sorted; nothing else of the metadata bag leaves;
 * past the limit the answer says `truncated`. Who may see which skill is the
 * one skill visibility door's (`visibleSkillsWhere`), replaced here by a
 * recorder that proves it is applied for the caller across every space.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
    },
    db: null as unknown,
    visibility: vi.fn(),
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
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("../services/skills/visibility.js", async () => {
  const { sql } = await import("drizzle-orm");
  return {
    visibleSkillsWhere: (...args: unknown[]) => {
      h.visibility(...args);
      return sql`true`;
    },
  };
});
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { govConfigRouter, SKILL_HOSTS_LIMIT } from "./gov-config.js";
import type { Context } from "../types/context.js";

/** CREATE TABLE from the drizzle definition — columns, types, literal defaults. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

const caller = () =>
  govConfigRouter.createCaller({
    authenticated: true,
    userId: "user-1",
  } as unknown as Context);

async function skill(
  name: string,
  metadata: unknown,
  status = "active"
): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into skills (id, name, status, metadata) values ($1, $2, $3, $4::jsonb)`,
    [id, name, status, JSON.stringify(metadata)]
  );
  return id;
}

beforeEach(async () => {
  await h.init();
  await h.client!.exec(`drop table if exists "skills";`);
  await h.client!.exec(ddlFor(schema.skills as unknown as PgTable));
  h.visibility.mockClear();
});

describe("govConfig.skillHosts", () => {
  it("lists active skills that declare hosts, by name, hosts sorted and unique", async () => {
    const pricing = await skill("fetch-pricing", {
      allowedHosts: ["competitor.com", "api.competitor.com", "competitor.com"],
      secretNote: "never leaves",
    });
    await skill("no-hosts", { allowedHosts: [] });
    await skill("other-metadata", { readOnly: true });
    await skill("not-a-list", { allowedHosts: "competitor.com" });
    await skill("retired", { allowedHosts: ["old.example"] }, "inactive");

    const out = await caller().skillHosts();
    expect(out).toEqual({
      skills: [
        {
          skillId: pricing,
          name: "fetch-pricing",
          hosts: ["api.competitor.com", "competitor.com"],
        },
      ],
      truncated: false,
    });
    expect(JSON.stringify(out)).not.toContain("never leaves");
    // The one visibility door, for this caller, across every space.
    expect(h.visibility).toHaveBeenCalledWith("user-1", undefined, {
      allSpaces: true,
    });
  });

  it("says when there are more skills than it lists", async () => {
    for (let i = 0; i <= SKILL_HOSTS_LIMIT; i++) {
      await skill(`s-${String(i).padStart(4, "0")}`, {
        allowedHosts: ["a.example"],
      });
    }
    const out = await caller().skillHosts();
    expect(out.skills).toHaveLength(SKILL_HOSTS_LIMIT);
    expect(out.truncated).toBe(true);
  });
});
