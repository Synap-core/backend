/**
 * READ time — `sessionStage` / `sessionOutputs`: a session update names the
 * step it moves to and the outputs it marks done or withdraws by the names the
 * SESSION declares (its own `stages` and `expectedOutputs`), so the card reads
 * "PR opened and gated", never "Pr opened". Through the real
 * `enrichProposalsForDisplay` on PGlite with the real session read rule, on a
 * pending AND a decided row. Never for a session the viewer may not read, a
 * key the session does not declare, a stage with no authored name, or a row
 * that is not an update.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { enrichProposalsForDisplay } from "./display.js";
import { resolveSessionNames } from "./session-names.js";

const VIEWER = "viewer-1";
const OTHER = "other-1";
const WS_SEEN = randomUUID();
const WS_HIDDEN = randomUUID();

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
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const MINE = randomUUID();
const THEIRS = randomUUID();
const STAGES = [
  { key: "plan", name: "Plan the change", category: "active" },
  { key: "pr-opened", name: "PR opened and gated", category: "active" },
  // Stored with no name: the key is not a name.
  { key: "review", category: "active" },
];
const OUTPUTS = [
  {
    key: "pull-request",
    label: "Pull request on backend",
    kind: "pull_request",
  },
  { key: "screenshots", label: "Screenshots of the page", kind: "file" },
];

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Foundation',$3),($2,'Hidden WS',$4)`,
    [WS_SEEN, WS_HIDDEN, VIEWER, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$5,$6,'owner')`,
    [randomUUID(), WS_SEEN, VIEWER, randomUUID(), WS_HIDDEN, OTHER]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, title, status, stages, expected_outputs) values ($1,$2,$3,'Ship the fix','Ship the fix','active',$4::jsonb,$5::jsonb),($6,$7,$8,'Their session','Their session','active',$4::jsonb,$5::jsonb)`,
    [
      MINE,
      VIEWER,
      WS_SEEN,
      JSON.stringify(STAGES),
      JSON.stringify(OUTPUTS),
      THEIRS,
      OTHER,
      WS_HIDDEN,
    ]
  );
});

function sessionRow(
  sessionId: string,
  payload: Record<string, unknown>,
  status = "pending",
  changeType = "update"
) {
  const now = new Date();
  return {
    id: randomUUID(),
    status,
    proposalType: `focus_session.${changeType}`,
    targetType: "focus_session",
    targetId: sessionId,
    data: {
      targetType: "focus_session",
      targetId: sessionId,
      changeType,
      data: { id: sessionId, ...payload },
    },
    workspaceId: WS_SEEN,
    projectId: null,
    threadId: null,
    sessionId: null,
    correlationId: null,
    agentUserId: null,
    subjectUserId: VIEWER,
    createdBy: VIEWER,
    reviewedBy: null,
    createdAt: now,
    updatedAt: now,
  } as never;
}

type Names = { sessionStage?: unknown; sessionOutputs?: unknown };
async function namesOf(r: never): Promise<Names> {
  const [out] = await enrichProposalsForDisplay([r], VIEWER);
  const o = out as unknown as Names;
  return { sessionStage: o.sessionStage, sessionOutputs: o.sessionOutputs };
}

describe("a session update names its step and outputs as the session does", () => {
  it("the step by its authored name, the outputs by their labels", async () => {
    expect(
      await namesOf(
        sessionRow(MINE, {
          currentStage: "pr-opened",
          completeOutput: "pull-request",
          retireOutput: "screenshots",
        })
      )
    ).toEqual({
      sessionStage: { key: "pr-opened", label: "PR opened and gated" },
      sessionOutputs: [
        { key: "pull-request", label: "Pull request on backend" },
        { key: "screenshots", label: "Screenshots of the page" },
      ],
    });
  });

  it("a decided row is named too (the names are the session's, not a before)", async () => {
    expect(
      (await namesOf(sessionRow(MINE, { currentStage: "plan" }, "approved")))
        .sessionStage
    ).toEqual({ key: "plan", label: "Plan the change" });
  });

  it("nothing for a key the session does not declare, or a stage with no name", async () => {
    expect(
      await namesOf(
        sessionRow(MINE, { currentStage: "shipped", completeOutput: "gone" })
      )
    ).toEqual({ sessionStage: undefined, sessionOutputs: undefined });
    expect(
      (await namesOf(sessionRow(MINE, { currentStage: "review" }))).sessionStage
    ).toBeUndefined();
  });

  it("nothing for a row that is not an update", async () => {
    expect(
      await namesOf(
        sessionRow(MINE, { currentStage: "pr-opened" }, "pending", "create")
      )
    ).toEqual({ sessionStage: undefined, sessionOutputs: undefined });
  });

  it("the session read rule floors its own read (not only the row redaction upstream)", async () => {
    // Called directly: `enrichProposalsForDisplay` already strips an
    // unreadable session's payload first, which would hide a missing floor.
    const read = (sessionId: string) =>
      resolveSessionNames(
        [
          {
            changeType: "update",
            targetType: "focus_session",
            targetId: sessionId,
            payload: {
              id: sessionId,
              currentStage: "pr-opened",
              completeOutput: "pull-request",
            },
          },
        ],
        { userId: VIEWER, roster: false }
      );
    expect(await read(THEIRS)).toEqual([undefined]);
    // The same call on the viewer's own session does name it (non-vacuous).
    expect((await read(MINE))[0]?.sessionStage?.label).toBe(
      "PR opened and gated"
    );
  });
});
