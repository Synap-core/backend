/**
 * PARITY: the playbook-run reaper's SQL reading of a dispatch binding's health
 * (`stageRunAgentLiveWhere`, @synap/database, which cannot import @synap/api)
 * and THE binding door (`resolveAgentBinding` → `parseAgentBindingTool`) give
 * the same verdict on the same bindings, read back out of PGlite.
 *
 * One fixture per `AGENT_BINDING_ERROR_CODES` code (derived: a new code with
 * no fixture fails here), plus a healthy binding and no binding at all. The
 * verdict: the door resolves a binding without throwing ⇔ the reaper exempts
 * a step handed to that agent. ONE documented difference: `malformed` (a
 * `config.agentBinding` the zod contract refuses) is not read in SQL, so the
 * reaper exempts it while the door refuses it; asserted as such, so closing
 * or widening the gap is a visible change. Not covered: a step's other arm
 * (a live runner row), pinned by the reaper's own tests.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => h.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import { stageRunAgentLiveWhere } from "@synap/database";
import {
  AGENT_BINDING_ERROR_CODES,
  type AgentBindingErrorCode,
} from "@synap-core/types/agents";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { AgentBindingError, resolveAgentBinding } from "../agent-binding.js";

let client: PGlite;
const q = (text: string, params: unknown[] = []) => client.query(text, params);

const BINDING = {
  protocol: "a2a",
  provider: "acme",
  supports: { push: false, inputRequired: true, cancel: false },
  verbs: { start: "acme_start_task", send: "acme_send_message" },
};

/** A tool row as the fixtures write it. */
interface ToolFixture {
  kind?: string;
  executor?: string | null;
  status?: string | null;
  config?: unknown;
}
const HEALTHY_TOOL: ToolFixture = {
  kind: "external",
  executor: "external-agent",
  status: "active",
  config: { agentBinding: BINDING },
};

/** Each case: the agent's `dispatched_via` edges, each to a tool (or to none). */
type Case = { edges: Array<ToolFixture | "missing"> };
const HEALTHY: Case = { edges: [HEALTHY_TOOL] };
const NO_BINDING: Case = { edges: [] };
const BY_CODE: Record<AgentBindingErrorCode, Case> = {
  ambiguous: { edges: [HEALTHY_TOOL, HEALTHY_TOOL] },
  tool_missing: { edges: ["missing"] },
  tool_inactive: { edges: [{ ...HEALTHY_TOOL, status: "inactive" }] },
  not_an_agent_tool: { edges: [{ ...HEALTHY_TOOL, kind: "internal" }] },
  malformed: { edges: [{ ...HEALTHY_TOOL, config: { agentBinding: {} } }] },
};
/** The codes the SQL does not read (stated in `stageRunAgentLiveWhere`). */
const NOT_READ_IN_SQL: readonly AgentBindingErrorCode[] = ["malformed"];

/** An agent bound as `c` says, with a running step on a computer in a fresh session. */
async function seed(c: Case): Promise<{ agent: string; session: string }> {
  const agent = randomUUID();
  const session = randomUUID();
  await q(
    `insert into users (id, email, name, user_type, agent_type) values ($1, $2, 'Provider agent', 'agent', 'acme')`,
    [agent, `${agent}@x.test`]
  );
  for (const edge of c.edges) {
    const tool = randomUUID();
    if (edge !== "missing") {
      await q(
        `insert into tools (id, name, kind, executor, status, config) values ($1, 'acme', $2, $3, $4, $5::jsonb)`,
        [
          tool,
          edge.kind ?? "external",
          edge.executor ?? null,
          edge.status ?? null,
          JSON.stringify(edge.config ?? {}),
        ]
      );
    }
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1, 'participant', $2, 'tool', $3, 'dispatched_via')`,
      [randomUUID(), agent, tool]
    );
  }
  await q(
    `insert into session_stage_runs (id, session_id, stage_key, attempt, runner_agent_user_id, computer_user_id, runner_via, status, started_at)
     values ($1, $2, 'work', 1, $3, $4, 'stage', 'running', now())`,
    [randomUUID(), session, agent, randomUUID()]
  );
  return { agent, session };
}

/** THE door's verdict: usable, or the code it refuses with. */
async function doorVerdict(agent: string): Promise<"usable" | "none" | string> {
  try {
    return (await resolveAgentBinding(agent)) ? "usable" : "none";
  } catch (err) {
    if (err instanceof AgentBindingError) return err.code;
    throw err;
  }
}

/** The reaper's verdict: the step's agent counts as working it. */
async function reaperExempts(session: string): Promise<boolean> {
  const db = h.db as ReturnType<typeof drizzle<typeof schema>>;
  const { rows } = await db.execute<{ live: boolean }>(
    sql`select ${stageRunAgentLiveWhere(sql`${session}::uuid`)} as live`
  );
  return rows[0]!.live === true;
}

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) await client.exec(pgliteTableDdl(t));
  h.db = drizzle(client, { schema });
});

describe("the reaper's SQL reading of a binding's health agrees with the binding door", () => {
  it("covers every refusal code the door has (derived), and the fixtures are what they claim", async () => {
    expect(Object.keys(BY_CODE).sort()).toEqual(
      [...AGENT_BINDING_ERROR_CODES].sort()
    );
    // Non-vacuity: each fixture makes the door say exactly its code.
    for (const code of AGENT_BINDING_ERROR_CODES) {
      const { agent } = await seed(BY_CODE[code]);
      expect({ code, door: await doorVerdict(agent) }).toEqual({
        code,
        door: code,
      });
    }
    expect(await doorVerdict((await seed(HEALTHY)).agent)).toBe("usable");
    expect(await doorVerdict((await seed(NO_BINDING)).agent)).toBe("none");
  });

  it("same verdict on every binding: the door resolves it ⇔ the reaper exempts the step", async () => {
    const cases: Array<[string, Case]> = [
      ["healthy", HEALTHY],
      ["no binding", NO_BINDING],
      ...AGENT_BINDING_ERROR_CODES.filter(
        (c) => !NOT_READ_IN_SQL.includes(c)
      ).map((c): [string, Case] => [c, BY_CODE[c]]),
    ];
    for (const [name, c] of cases) {
      const { agent, session } = await seed(c);
      const usable = (await doorVerdict(agent)) === "usable";
      expect({ name, reaperExempts: await reaperExempts(session) }).toEqual({
        name,
        reaperExempts: usable,
      });
    }
  });

  it("the documented difference: a malformed config is refused by the door and NOT read by the reaper", async () => {
    const { agent, session } = await seed(BY_CODE.malformed);
    expect(await doorVerdict(agent)).toBe("malformed");
    expect(await reaperExempts(session)).toBe(true);
  });
});
