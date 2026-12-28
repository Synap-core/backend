/**
 * A PLAYBOOK RUN'S OWN TEXTS follow the reader's rights
 * (`playbook-run-texts.ts`): its summary and its error go to who may read the
 * run's session, and to the creator of a one-shot run. Everybody of the space
 * still sees the run, its status and its stop reason.
 *
 * Real: `runs.list`, `runs.get`, the activity list, the session read rule and
 * the key grant, on PGlite.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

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
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { grantOfScope, runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { AccessContext } from "../../access/index.js";
import { listActivity } from "../activity/list-activity.js";
import { getRun, listRuns } from "./index.js";
import { CONTENT_NOT_SHOWN } from "./run-content.js";

const OWNER = randomUUID();
const COLLEAGUE = randomUUID();
/** The owner's own agent, which starts runs in its own name. */
const AGENT = randomUUID();
const TEAM = randomUUID();
const PLAYBOOK = randomUUID();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

/** A failed run; `session`: it had one of the owner's. */
async function run(by: string, session: boolean): Promise<string> {
  const [id, sessionId] = [randomUUID(), session ? randomUUID() : null];
  if (sessionId)
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, playbook_id) values ($1,$2,$3,'Work','completed',$4)`,
      [sessionId, OWNER, TEAM, PLAYBOOK]
    );
  await q(
    `insert into playbook_runs (id, playbook_id, workspace_id, session_id, status, created_by, summary, error, stop_reason, started_at, completed_at)
     values ($1,$2,$3,$4,'failed',$5,'Welcomed Dupin','Dupin has no address','budget',now(),now())`,
    [id, PLAYBOOK, TEAM, sessionId, by]
  );
  return id;
}

const DOORS: Array<[string, (userId: string, id: string) => Promise<unknown>]> =
  [
    [
      "the run list",
      (userId) =>
        listRuns({
          userId,
          flowType: "playbook",
          scope: { workspaceId: TEAM },
        } as never),
    ],
    [
      "the run",
      (userId, id) => getRun({ userId, flowType: "playbook", id } as never),
    ],
    [
      "the activity list",
      (userId) =>
        listActivity({
          access: AccessContext.operator({ userId }).withLens(TEAM),
          workspaceLens: TEAM,
          roster: false,
          actor: { kind: "all" },
          source: "run",
          limit: 20,
        } as never),
    ],
  ];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1,'a@x.test','Owner','human',null), ($2,'b@x.test','Colleague','human',null), ($3,'c@x.test','Agent','agent',$1)`,
    [OWNER, COLLEAGUE, AGENT]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Team',$2,'{"workspaceVisibility":"private"}'::jsonb)`,
    [TEAM, OWNER]
  );
  for (const u of [OWNER, COLLEAGUE]) {
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), u]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), TEAM, u]
    );
  }
  await q(
    `insert into playbooks (id, workspace_id, created_by, name) values ($1,$2,$3,'Onboard a client')`,
    [PLAYBOOK, TEAM, OWNER]
  );
}, 180_000);

describe.each([
  ["a run with a session", OWNER, true],
  ["a one-shot run", OWNER, false],
  ["a one-shot run the owner's agent started", AGENT, false],
])("%s", (_kind, by, session) => {
  it.each(DOORS)("%s", async (_door, read) => {
    await q(`delete from playbook_runs`);
    const id = await run(by, session);
    const theirs = JSON.stringify(await read(COLLEAGUE, id));
    // It happened, how it went, and that there is a text they do not see.
    expect(theirs).toContain(id);
    expect(theirs).toContain("failed");
    expect(theirs).toContain(CONTENT_NOT_SHOWN);
    expect(theirs).not.toContain("Dupin");
    expect(JSON.stringify(await read(OWNER, id))).toContain(
      "Dupin has no address"
    );
  });
});

describe("the reader is the person and the key", () => {
  const under = (permissions: string[], userId = OWNER) =>
    runWithGrant(
      grantOfScope({
        permissions: permissions as never,
        workspaceIds: [TEAM],
      }),
      async () =>
        JSON.stringify(
          await listRuns({
            userId,
            flowType: "playbook",
            scope: { workspaceId: TEAM },
          } as never)
        )
    );

  it("a key that may not read the session gets no text; one that may, does", async () => {
    await q(`delete from playbook_runs`);
    const id = await run(OWNER, true);
    const without = await under(["playbook.read"]);
    expect(without).toContain(id);
    expect(without).not.toContain("Dupin");
    expect(await under(["playbook.read", "session.read"])).toContain("Dupin");
  });

  it("a limited key gets no text of a one-shot run", async () => {
    await q(`delete from playbook_runs`);
    const id = await run(OWNER, false);
    const read = await under(["playbook.read", "session.read"]);
    expect(read).toContain(id);
    expect(read).not.toContain("Dupin");
  });
});

it("a run whose session is gone shows its text to nobody", async () => {
  await q(`delete from playbook_runs`);
  const id = await run(OWNER, true);
  await q(`delete from focus_sessions`);
  const read = JSON.stringify(
    await getRun({ userId: OWNER, flowType: "playbook", id } as never)
  );
  expect(read).toContain(id);
  expect(read).not.toContain("Dupin");
});
