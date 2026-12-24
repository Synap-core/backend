/**
 * GET /work-release for a key pinned to a space (a pod app: DevPlane's Ship
 * page, finding 4d14ce47): the release read narrowed to what its grant
 * reaches, every part it does not reach said `withheld`.
 *
 * The door used to be an aggregate read (`READS` of event, session, channel,
 * proposal), which no pinned grant passes: every app was refused
 * GRANT_DOOR_UNSUPPORTED. The fence now admits a key that reads some `event`
 * family (grant-door-fence.test.ts: a key with no event read is still
 * refused); the READ narrows itself (`workReleaseReach`).
 *
 * Through the REAL route and the REAL `readWorkRelease` on PGlite, the grant
 * set as the auth middleware sets it (`runWithGrant`). Rows sit where the
 * candidate rules DISAGREE:
 *   - a snapshot stamped in Builder, one stamped in another space and one
 *     posted pod-wide: a read without the space clause shows all three;
 *   - a session in Builder and one in another space, both named by a PR of
 *     the Builder snapshot: a session read without the grant clause titles
 *     both;
 *   - activity in the Builder session 2 min ago: a read that measured liveness
 *     would mark it live; a narrowed read withholds it;
 *   - a key whose event read is the CI family only: "missing" (a calm empty
 *     board) vs "withheld".
 *   - PR facts recorded pod-wide (no space, as the producers post them): a
 *     merge of a PR the Builder snapshot lists as open, a merge listed today
 *     that the running build contains, a red check on an open PR's head, and
 *     the merge of a PR the snapshot names only as a `dependsOn`. A pinned
 *     key reads the MERGE facts of its snapshot's rows (option B, 2 Dec
 *     2026), never the checks, never a fact of a PR it does not list, and
 *     none when it may record dev events itself.
 * Cannot see: the fence wiring in the auth middleware (its own tests), a real
 * Postgres, and a producer that stamps no space (that is the rule, below).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { runWithGrant } from "@synap/database";
import "../../../access/grant-read.js";
import { DEV_LOOP_EVENT_TYPES as T } from "@synap-core/types";
import type { WorkReleaseRead } from "@synap-core/types/work-release";
import type { HubHono, HubVariables } from "./_shared.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

const { registerWorkReleaseRoutes } = await import("./work-release.js");

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const BUILDER = randomUUID(); // the space the app was granted
const ELSEWHERE = randomUUID(); // the person's other space
const BE = "Synap-core/backend"; // stamped in Builder
const BR = "Synap-core/browser"; // posted pod-wide
const CRM = "Synap-core/crm"; // stamped in the other space
const S_IN = randomUUID(); // a Builder session, named by backend#363
const S_OUT = randomUUID(); // another space's session, named by backend#278
const NOW = new Date();
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const SHA = (n: number) => n.toString(16).padStart(40, "a");
const APP_BASES = "Synap-core/app-bases"; // a repo no snapshot observes
// The build this pod runs (SYNAP_GIT_SHA / SYNAP_GIT_REPO), and two merges:
// one it contains, one it lacks (the Builder snapshot's `live.notLive`).
const BUILD = "0671cd7d168fa37a03bbd88c69786bfc60328204";
const IN_BUILD = "fce32aeba81a0a9299a8bb532e17448c71661a4d";
const NOT_YET = "9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a";

function pr(repo: string, number: number, podSessionId?: string) {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    headSha: SHA(number),
    draft: false,
    author: "Antoinesrvt",
    updatedAt: ago(20).toISOString(),
    mergeable: "clean",
    checks: "green",
    autoMerge: false,
    ...(podSessionId ? { podSessionId } : {}),
  };
}

async function snapshot(
  repo: string,
  workspaceId: string | null,
  prs: unknown[],
  extra: Record<string, unknown> = {}
) {
  const data = {
    repo,
    observedAt: ago(1).toISOString(),
    visibility: "private",
    main: { sha: SHA(1), health: "ok", source: "github-checks" },
    prs,
    mergedToday: [],
    ...extra,
  };
  await q(
    `insert into events (id, type, user_id, subject_id, subject_type, workspace_id, data, timestamp)
     values ($1, 'dev.repo_snapshot', $2, $3, 'repo_snapshot', $4, $5::jsonb, $6)`,
    [randomUUID(), OWNER, repo, workspaceId, JSON.stringify(data), ago(1)]
  );
}

async function session(id: string, workspaceId: string, title: string) {
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, expected_outputs, agent_ids, metadata, started_at, created_at, updated_at)
     values ($1, $2, $3, $4, 'g', 'active', '[]'::jsonb, $5::text[], '{}'::jsonb, now() - interval '3 hours', now(), now())`,
    [id, OWNER, workspaceId, title, `{${AGENT}}`]
  );
}

/** A PR fact as the producers post it: the person's, in no space. */
async function fact(type: string, minAgo: number, data: unknown) {
  await q(
    `insert into events (id, type, user_id, subject_id, subject_type, workspace_id, data, timestamp)
     values ($1, $2, $3, $4, 'pull_request', null, $5::jsonb, $6)`,
    [randomUUID(), type, OWNER, randomUUID(), JSON.stringify(data), ago(minAgo)]
  );
}
const merged = (repo: string, number: number, sha: string) => ({
  repo,
  number,
  url: `https://github.com/${repo}/pull/${number}`,
  sha,
  intoDefault: true,
});

const pinned = (...permissions: string[]) => ({
  scopes: [{ permissions, workspaceIds: [BUILDER] }],
  clientId: "app_devplane",
});

async function get(grant?: unknown): Promise<{ status: number; text: string }> {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerWorkReleaseRoutes(app);
  const send = () => app.request("/work-release");
  const res = await (grant ? runWithGrant(grant as never, send) : send());
  return { status: res.status, text: await res.text() };
}

const prOf = (r: WorkReleaseRead, n: number) =>
  r.prs.find((p) => p.number === n);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable => is(v, PgTable)
  );
  // Non-vacuity: the schema walk saw the tables this read joins.
  expect(tables.map((t) => getTableConfig(t).name)).toEqual(
    expect.arrayContaining(["events", "focus_sessions", "users", "workspaces"])
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  // The events log's projections (0548), as a pod has them: triggers and keys.
  await installEventProjections((s) => h.client!.exec(s));

  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@test', 'Antoine', 'human'), ($2, 'a@test', 'Claude Code', 'agent')`,
    [OWNER, AGENT]
  );
  for (const [id, name] of [
    [BUILDER, "Builder"],
    [ELSEWHERE, "Elsewhere"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, OWNER]
    );
  }
  await session(S_IN, BUILDER, "Ship the door");
  await session(S_OUT, ELSEWHERE, "Secret elsewhere");
  // Activity inside the Builder session 2 min ago: live, if it were measured.
  await q(
    `insert into events (id, type, user_id, subject_id, subject_type, session_id, workspace_id, data, timestamp)
     values ($1, 'entity.create.completed', $2, $3, 'entity', $4, $5, '{}'::jsonb, $6)`,
    [randomUUID(), OWNER, randomUUID(), S_IN, BUILDER, ago(2)]
  );

  vi.stubEnv("SYNAP_GIT_SHA", BUILD);
  vi.stubEnv("SYNAP_GIT_REPO", BE);
  await snapshot(
    BE,
    BUILDER,
    [
      pr(BE, 363, S_IN),
      pr(BE, 278, S_OUT),
      // Open on the snapshot; the pod recorded its merge since.
      pr(BE, 364),
      // Open, checks green on the snapshot; a red was recorded on its head.
      // It waits on a PR of a repo no snapshot observes.
      { ...pr(BE, 365), dependsOn: [{ repo: APP_BASES, number: 5 }] },
    ],
    {
      mergedToday: [
        {
          number: 370,
          title: "PR 370",
          url: `https://github.com/${BE}/pull/370`,
          mergedAt: ago(30).toISOString(),
        },
      ],
      // A red main whose fix is a PR of a repo no snapshot observes.
      main: {
        sha: SHA(1),
        health: "red",
        source: "github-checks",
        reason: "main red",
        fixedBy: { repo: APP_BASES, number: 6 },
      },
      // The producer's measure of this pod's build: it lacks only NOT_YET.
      live: {
        kind: "pod",
        sha: BUILD,
        label: "pod test",
        behindBy: 1,
        notLive: [NOT_YET.slice(0, 12)],
      },
    }
  );
  await fact(T.prMerged, 30, merged(BE, 370, IN_BUILD));
  await fact(T.prMerged, 20, merged(BE, 364, NOT_YET));
  await fact(T.prOpened, 60, {
    repo: BE,
    number: 365,
    url: `https://github.com/${BE}/pull/365`,
    sha: SHA(365),
  });
  await fact(T.ciFinished, 10, {
    repo: BE,
    sha: SHA(365),
    pr: 365,
    status: "failure",
    workflow: "CI",
  });
  await fact(T.prMerged, 15, merged(APP_BASES, 5, "5".repeat(40)));
  await fact(T.prMerged, 15, merged(APP_BASES, 6, "6".repeat(40)));
  await fact(T.prMerged, 15, merged(CRM, 7, "7".repeat(40)));
  await snapshot(BR, null, [pr(BR, 60)]);
  await snapshot(CRM, ELSEWHERE, [pr(CRM, 7)]);
});

describe("GET /work-release — an app pinned to Builder reads Ship, narrowed", () => {
  it("reads the snapshots stamped in Builder only, the sessions its grant reaches, holders withheld", async () => {
    const res = await get(pinned("event.dev.read", "session.read"));
    expect(res.status).toBe(200);
    const r = JSON.parse(res.text) as WorkReleaseRead;
    // Neither the pod-wide snapshot nor the other space's.
    expect(r.repos.map((x) => x.repo)).toEqual([BE]);
    expect(r.sources).toEqual({
      snapshots: "ok",
      sessions: "ok",
      holders: "withheld",
      // The merge facts of the PRs its snapshot lists (option B).
      pullRequests: "ok",
    });
    expect(prOf(r, 363)).toMatchObject({
      sessionId: S_IN,
      sessionTitle: "Ship the door",
      holder: null,
    });
    // The other space's session: named by the snapshot, never read.
    expect(prOf(r, 278)).toMatchObject({ sessionTitle: null, holder: null });
    expect(res.text).not.toContain("Secret elsewhere");
    expect(res.text).not.toContain(BR);
    expect(res.text).not.toContain(CRM);
    expect(r.narrowed).toMatchObject({
      snapshotSpaces: [BUILDER],
      withheld: ["holders"],
    });
    expect(r.narrowed?.reason).toContain(
      "only whether it merged or closed, when, and whether this pod runs the merge"
    );
  });

  it("reads the MERGE facts of the PRs its snapshot lists: merged, and whether the pod runs it", async () => {
    const r = JSON.parse(
      (await get(pinned("event.dev.read", "session.read"))).text
    ) as WorkReleaseRead;
    // Merged today, in the build this pod runs.
    expect(prOf(r, 370)).toMatchObject({ stage: "on_main", liveOnPod: true });
    // Open on the snapshot, merged since: drawn merged, not yet on the pod.
    expect(prOf(r, 364)).toMatchObject({
      stage: "on_main",
      mergedAt: ago(20).toISOString(),
      liveOnPod: false,
    });
  });

  it("never the checks: a red recorded on an open PR's head leaves its verdict as the snapshot says", async () => {
    const app = JSON.parse(
      (await get(pinned("event.dev.read", "session.read"))).text
    ) as WorkReleaseRead;
    expect(prOf(app, 365)?.verdict).toBe("green");
    // CONTROL: the person's read takes the recorded red.
    const person = JSON.parse((await get()).text) as WorkReleaseRead;
    expect(prOf(person, 365)?.verdict).toBe("own_red");
  });

  it("never a fact of a PR it does not list: a dependsOn's merge is not read", async () => {
    const app = JSON.parse(
      (await get(pinned("event.dev.read", "session.read"))).text
    ) as WorkReleaseRead;
    // Unobserved repo, merge not read: it still blocks, as the snapshot says.
    expect(prOf(app, 365)?.blockedBy).toEqual([
      { kind: "pr", repo: APP_BASES, number: 5 },
    ]);
    // CONTROL: the person reads the merge, so it blocks nothing.
    const person = JSON.parse((await get()).text) as WorkReleaseRead;
    expect(prOf(person, 365)?.blockedBy).toEqual([]);
  });

  it("never a fact of a main's fix it does not list: the fix PR still blocks, as the snapshot says", async () => {
    const fixBlocks = (r: WorkReleaseRead) =>
      r.blockers.some(
        (b) =>
          b.ref.kind === "pr" &&
          b.ref.repo === APP_BASES &&
          b.ref.number === 6 &&
          b.waitingMains === 1
      );
    const app = JSON.parse(
      (await get(pinned("event.dev.read", "session.read"))).text
    ) as WorkReleaseRead;
    expect(fixBlocks(app)).toBe(true);
    // CONTROL: the person reads the fix's merge, so the main waits on nothing.
    const person = JSON.parse((await get()).text) as WorkReleaseRead;
    expect(fixBlocks(person)).toBe(false);
  });

  it("a key that may record dev events itself reads no PR fact: its snapshot could be its own", async () => {
    const res = await get(
      pinned("event.dev.read", "event.dev.create", "session.read")
    );
    expect(res.status).toBe(200);
    const r = JSON.parse(res.text) as WorkReleaseRead;
    expect(r.sources.pullRequests).toBe("withheld");
    expect(r.narrowed?.withheld).toEqual(["holders", "pullRequests"]);
    expect(res.text).not.toContain("liveOnPod");
    // Each PR reads as the snapshot says: #364 is still open.
    expect(prOf(r, 364)?.stage).not.toBe("on_main");
    expect(prOf(r, 365)?.verdict).toBe("green");
  });

  it("CONTROL: a scope reading every dev event reads every fact, as before", async () => {
    const res = await get({
      scopes: [
        { permissions: ["event.dev.read"] },
        { permissions: ["session.read"], workspaceIds: [BUILDER] },
      ],
      clientId: "app_devplane",
    });
    const r = JSON.parse(res.text) as WorkReleaseRead;
    expect(r.sources.pullRequests).toBe("ok");
    expect(r.sources.holders).toBe("withheld");
    expect(prOf(r, 365)?.verdict).toBe("own_red");
    expect(prOf(r, 365)?.blockedBy).toEqual([]);
    expect(prOf(r, 370)).toMatchObject({ liveOnPod: true });
  });

  it("a key that reads no session gets the sessions withheld, not 'none'", async () => {
    const res = await get(pinned("event.dev.read"));
    expect(res.status).toBe(200);
    const r = JSON.parse(res.text) as WorkReleaseRead;
    expect(r.sources.sessions).toBe("withheld");
    expect(prOf(r, 363)?.sessionTitle).toBeNull();
    expect(res.text).not.toContain("Ship the door");
  });

  it("a key whose event read is not the dev family: snapshots withheld, never 'missing'", async () => {
    const res = await get(pinned("event.ci.read", "session.read"));
    expect(res.status).toBe(200);
    const r = JSON.parse(res.text) as WorkReleaseRead;
    expect(r.sources.snapshots).toBe("withheld");
    expect(r.sources.pullRequests).toBe("withheld");
    expect(r.repos).toEqual([]);
    expect(r.prs).toEqual([]);
    expect(res.text).not.toContain("liveOnPod");
    expect(r.narrowed?.withheld).toEqual([
      "snapshots",
      "holders",
      "pullRequests",
    ]);
  });

  it("CONTROL: the person (no key grant) reads every snapshot, both sessions and who is working", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const r = JSON.parse(res.text) as WorkReleaseRead;
    expect(r.repos.map((x) => x.repo)).toEqual([BE, BR, CRM]);
    expect(r.sources).toEqual({
      snapshots: "ok",
      sessions: "ok",
      holders: "ok",
      pullRequests: "ok",
    });
    expect(prOf(r, 278)?.sessionTitle).toBe("Secret elsewhere");
    expect(prOf(r, 363)?.holder).toMatchObject({
      live: true,
      label: "Claude Code",
    });
    expect(r.narrowed).toBeUndefined();
  });
});
