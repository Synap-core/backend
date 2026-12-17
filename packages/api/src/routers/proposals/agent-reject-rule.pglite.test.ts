/**
 * THE agent reject rule (report e09a9c, plan W5 default, 7 Dec 2026): an
 * agent may reject its own proposals, and another agent's PENDING one only
 * when nobody is left to answer for it: its filer has been inactive 14 days
 * (founder default, 14 Dec 2026: its session having ended is not enough). A
 * person decides every other one. Before, the tool text said "Another's is
 * REJECTED" while the floor refused every one.
 *
 * SEAM: the REAL floor (`assertAgentKeyMayReject`) fed by the REAL standing
 * read (`readAnothersRequestStanding`: the filer's
 * key use, `loadAgentPresence`) on PGlite. Each case rules a wrong rule out:
 *  - own: allowed with nothing read (rules out "agents never reject");
 *  - another's whose session ended, filer active: refused (rules out the
 *    dropped "session ended" arm);
 *  - another's whose filer has been silent 15 days, session still open:
 *    allowed (rules out "own only", the old floor);
 *  - another's, session open and filer seen yesterday: refused, with the
 *    rule's sentence (rules out "any other agent's");
 *  - a person's proposal, a decided one, and a REOPEN stay refused even when
 *    orphaned (rules out "any orphaned row, any verb").
 * And the tool text says the floor's sentence word for word (the source and
 * the committed manifest both read).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  return { ...actual, db, getDb: async () => db };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { grantOfScope, type KeyGrant } from "@synap/database";
import {
  AGENT_REJECT_RULE,
  assertAgentKeyMayReject,
  readAnothersRequestStanding,
} from "./review-authority.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary ? " primary key" : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.name === "scope"
          ? " default '{}'"
          : c.name === "usage_count"
            ? " default 0"
            : c.name === "is_active"
              ? " default true"
              : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const NOW = new Date("2026-12-07T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const OWNER = randomUUID();
const ME = randomUUID();
const ACTIVE_FILER = randomUUID();
const SILENT_FILER = randomUUID();
const OPEN_SESSION = randomUUID();
const ENDED_SESSION = randomUUID();
/** An agent key that is not full access: it holds the reject right only. */
const GRANT: KeyGrant = grantOfScope({ permissions: ["proposal.reject"] });

async function keyUsed(agent: string, at: Date): Promise<void> {
  await q(
    `insert into api_keys (id, user_id, key_name, key_hash, key_prefix, key_type, last_used_at)
     values ($1, $2, 'k', $3, 'sk', 'hub_inbound', $4)`,
    [randomUUID(), agent, randomUUID(), at]
  );
}

/** The floor, fed by the real standing read, as the review door runs it. */
async function decide(
  proposal: {
    agentUserId: string | null;
    sessionId: string | null;
    status: string;
  },
  act: "reject" | "reopen" = "reject"
): Promise<void> {
  const standing = await readAnothersRequestStanding(
    proposal,
    act,
    ME,
    GRANT,
    NOW
  );
  assertAgentKeyMayReject(proposal, act, ME, GRANT, standing);
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const name of ["focus_sessions", "api_keys"]) {
    await h.client!.exec(ddlFor(byName.get(name)!));
  }
  await q(
    `insert into focus_sessions (id, user_id, goal, status) values
       ($1, $3, 'Still working', 'active'), ($2, $3, 'Finished', 'closed')`,
    [OPEN_SESSION, ENDED_SESSION, OWNER]
  );
  await keyUsed(ACTIVE_FILER, daysAgo(1));
  await keyUsed(SILENT_FILER, daysAgo(15));
}, 120_000);

describe("the agent reject rule (report e09a9c)", () => {
  it("own: allowed, and nothing more is read", async () => {
    const own = { agentUserId: ME, sessionId: OPEN_SESSION, status: "pending" };
    expect(
      await readAnothersRequestStanding(own, "reject", ME, GRANT, NOW)
    ).toBeNull();
    await expect(decide(own)).resolves.toBeUndefined();
  });

  it("another agent's, its session ended but its filer active: refused (the person decides it later)", async () => {
    await expect(
      decide({
        agentUserId: ACTIVE_FILER,
        sessionId: ENDED_SESSION,
        status: "pending",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining(AGENT_REJECT_RULE),
    });
  });

  it("another agent's, its filer inactive 15 days, session still open: allowed", async () => {
    await expect(
      decide({
        agentUserId: SILENT_FILER,
        sessionId: OPEN_SESSION,
        status: "pending",
      })
    ).resolves.toBeUndefined();
  });

  it("otherwise refused, with the rule's sentence", async () => {
    await expect(
      decide({
        agentUserId: ACTIVE_FILER,
        sessionId: OPEN_SESSION,
        status: "pending",
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining(AGENT_REJECT_RULE),
    });
    // No session and an active filer: nothing ended.
    await expect(
      decide({ agentUserId: ACTIVE_FILER, sessionId: null, status: "pending" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // A filer never seen is not measured, never "inactive".
    await expect(
      decide({
        agentUserId: randomUUID(),
        sessionId: OPEN_SESSION,
        status: "pending",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a person's, a decided one, and a reopen stay refused even when orphaned", async () => {
    await expect(
      decide({ agentUserId: null, sessionId: ENDED_SESSION, status: "pending" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      decide({
        agentUserId: SILENT_FILER,
        sessionId: ENDED_SESSION,
        status: "approval_failed",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      decide(
        {
          agentUserId: SILENT_FILER,
          sessionId: ENDED_SESSION,
          status: "pending",
        },
        "reopen"
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("may only reopen its own proposals"),
    });
  });
});

describe("the tool text and the floor agree", () => {
  const TOOLS = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../mcp/tools"
  );
  it("synap_reject_proposal says the floor's sentence, in its source and in the wire manifest", () => {
    const source = readFileSync(resolve(TOOLS, "index.ts"), "utf8");
    const start = source.indexOf('name: "synap_reject_proposal"');
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf("input:", start));
    expect(block).toContain(AGENT_REJECT_RULE);
    expect(block).not.toContain("Another's is REJECTED:");

    const manifest = JSON.parse(
      readFileSync(resolve(TOOLS, "mcp-tools.manifest.json"), "utf8")
    ) as { tools: Array<{ name: string; description: string }> };
    const tool = manifest.tools.find((t) => t.name === "synap_reject_proposal");
    expect(tool?.description).toContain(AGENT_REJECT_RULE);
  });
});
