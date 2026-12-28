/**
 * THE CODE PASS (design 2763e190 G2b), driven through the real Hub door and
 * the real grant door on PGlite.
 *
 * Rules out:
 *   - a pass for a run that is not the session's LIVE CLAIMED run: a stale
 *     epoch, a run a newer claim replaced, a run that never claimed, a run
 *     that ended, another agent, a closed session;
 *   - a pass when the person has not allowed agents to push, or for a
 *     repository they did not allow (case-insensitive intersection);
 *   - an agent (or any key) granting itself the right to push, through the
 *     grant door or through the generic preferences update;
 *   - a token that reaches the event log, or a Control Plane call that is not
 *     a pod-signed `github` call naming the run's person;
 *   - a pod with no enrolled key asking the Control Plane at all (and a
 *     legacy credential ever being asked for);
 *   - a pass served again by the Hub write wrapper: the REAL wrapper and its
 *     secret paths are used, and a replayed Idempotency-Key runs the fence
 *     again (a fenced run gets no token from a kept answer);
 *   - more than GITHUB_PASSES_PER_RUN_WINDOW passes per (session, epoch) in
 *     the window, whichever of its two doors asked; a pass across two owners;
 *   - `github-pass`, the door's older name, answering an installed worker in
 *     another shape, or standing open after the person withdrew their grant;
 *   - a permission withdrawn on one version of the pod standing on the other
 *     (an update tried or rolled back): each reads what the other wrote;
 *   - a misnamed `repos` at code-pass read as "every granted repository".
 *
 * Real: the session_runners migrations (0342 → 0538), the claim, the Hub
 * route, the grant door, the events table. Stubbed: the database handle
 * (PGlite), the pod's Control Plane credential and URL, and `fetch` (the
 * Control Plane).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  pg: undefined as
    | undefined
    | { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  enrolled: true,
  cp: "https://cp.test" as string | null,
  purposes: [] as string[],
  legacies: [] as Array<string | null>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  mocked.readPodEnrollment = () =>
    holder.enrolled
      ? {
          podId: "pod-1",
          kid: "k",
          issuer: null,
          controlPlaneUrl: null,
          enrolledAt: null,
        }
      : null;
  mocked.podCpAuthHeaders = async (o: { purpose: string; legacy?: string }) => {
    holder.purposes.push(o.purpose);
    holder.legacies.push(o.legacy ?? null);
    return holder.enrolled
      ? {
          via: "pod-jwt",
          headers: { Authorization: "Bearer pod-signed" },
          bearer: "pod-signed",
        }
      : { via: "internal-key", headers: { "X-Internal-Key": "fleet" } };
  };
  return mocked;
});
vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => holder.cp,
}));

// The fact is owed for real (`oweEvent`, into `event_outbox`); its delivery
// appends the ONE `events` row here, in PGlite (the real one appends through
// the pool's repository).
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    dispatchOwed: async (owed: { id: string } | { id: string }[]) => {
      for (const one of [owed].flat())
        await holder.pg!.query(
          `insert into events (id, timestamp, type, subject_id, subject_type, user_id, workspace_id, session_id, source, data, metadata)
         select id, created_at, type, payload->>'subjectId', payload->>'subjectType', user_id, workspace_id::text,
                (payload->>'sessionId')::uuid, payload->>'source', payload->'data', '{}'::jsonb
           from event_outbox where id = $1`,
          [one.id]
        );
      return 1;
    },
  };
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { runWithCallingKey } from "@synap/database";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { claimRun, resetLazyClaims } from "../../focus-sessions/run-fence.js";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import { preferencesRouter } from "../../../routers/preferences.js";
import {
  GITHUB_PASSES_PER_RUN_WINDOW,
  readAgentCodePush,
  setAgentCodePush,
} from "../github-pass.js";
import { guardHubWrites } from "../../../routers/hub-protocol/_middleware/guarded-write.js";

const OWNER = randomUUID();
const MACHINE = randomUUID();
const AGENT = randomUUID();
const AGENT_2 = randomUUID();
const KEY = randomUUID();
const TOKEN = "ghs_pass_TOKEN_never_logged";

const MIGRATIONS = resolve(__dirname, "../../../../../database/migrations");
const migration = (f: string) => readFileSync(resolve(MIGRATIONS, f), "utf8");

let client: PGlite;
const q = <T>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params).then((r) => r.rows);

let pid = 5000;
const proc = (host = "mac-a") => `${host}:${++pid}:1765400000000`;

async function session(
  agentIds: string[] = [AGENT],
  status = "active"
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, agent_ids, expected_outputs, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', $3, $4, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [id, OWNER, status, agentIds]
  );
  return id;
}

const claim = async (s: string, processKey: string, agent = AGENT) => {
  const r = await claimRun({
    sessionId: s,
    ownerId: OWNER,
    agentUserId: agent,
    apiKeyId: KEY,
    processKey,
    clientKey: `key:${KEY}`,
    harness: "",
    conversationId: "",
    launchedBy: "worker",
  });
  if (r.status !== "claimed") throw new Error(`claim: ${r.status}`);
  return r.epoch;
};

type CpCall = { url: string; headers: Record<string, string>; body: any };
let cpCalls: CpCall[];
let cpAnswer: { status: number; body: unknown };

function door(agent: string = AGENT, name = "github-pass") {
  const a = new OpenAPIHono();
  a.use("*", async (c, next) => {
    c.set("userId" as never, OWNER as never);
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    c.set("agentUserId" as never, agent as never);
    await next();
  });
  // The Hub mount's own write wrapper and its secret paths.
  guardHubWrites(a);
  registerFocusSessionsRoutes(a as never);
  return (
    s: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {}
  ) =>
    runWithCallingKey(KEY, async () => {
      const res = await a.request(`/focus-sessions/${s}/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
      return {
        status: res.status,
        cacheControl: res.headers.get("cache-control"),
        replay: res.headers.get("x-idempotent-replay"),
        body: (await res.json()) as Record<string, any>,
      };
    });
}

const on = (...repos: string[]) =>
  repos.map((repo) => ({ host: "github.com" as const, repo }));
const grant = (repos: string[] | null) =>
  setAgentCodePush({ userId: OWNER, repos: repos && on(...repos) });

const passEvents = () =>
  q<{ data: unknown; session_id: string; subject_type: string }>(
    `select data, session_id, subject_type from events where type = 'code.pass_minted'`
  );

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) {
    if (t === (schema.sessionRunners as unknown)) continue;
    if (t === (schema.writeReceipts as unknown)) continue;
    await client.exec(pgliteTableDdl(t));
  }
  for (const f of [
    "0342_session_runners.sql",
    "0373_session_runners_process.sql",
    "0384_session_runners_state.sql",
    "0389_session_runners_model.sql",
    "0497_session_runners_run_end.sql",
    "0510_session_runners_fence.sql",
    "0537_session_runners_verdict_reason.sql",
    "0538_session_runners_fence_actor.sql",
    "0557_session_runners_reason_code.sql",
    // The open-block index the pass and grant doors upsert on.
    "0572_session_blocks.sql",
    // The write wrapper's store, with its unique indexes: without them its
    // claim fails, every write runs unguarded, and no replay can be seen.
    "0531_write_receipts.sql",
    "0543_write_receipts_operations.sql",
  ])
    await client.exec(migration(f));
  await client.exec(
    `create unique index if not exists "channel_members_channel_member_unique"
       on "channel_members" ("channel_id", "member_id");`
  );
  holder.db = drizzle(client, { schema });
  holder.pg = client;
  await q(
    `insert into users (id, email, name, user_type, agent_type, host_user_id) values
      ($1, 'o@x.test', 'Owner', 'human', null, null),
      ($2, 'm@x.test', 'devbox', 'agent', 'machine', null),
      ($3, 'a@x.test', 'Claude', 'agent', 'claude-code', $2),
      ($4, 'b@x.test', 'Codex', 'agent', 'codex', $2)`,
    [OWNER, MACHINE, AGENT, AGENT_2]
  );
});

beforeEach(async () => {
  resetLazyClaims();
  holder.enrolled = true;
  holder.cp = "https://cp.test";
  holder.purposes = [];
  holder.legacies = [];
  cpCalls = [];
  cpAnswer = {
    status: 200,
    body: {
      token: TOKEN,
      expiresAt: "2026-12-17T00:00:00.000Z",
      repositories: ["Synap-core/backend"],
      permissions: { contents: "write", pull_requests: "write" },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      cpCalls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)),
      });
      return Response.json(cpAnswer.body, { status: cpAnswer.status });
    })
  );
  await grant(["Synap-core/backend", "Synap-core/synap-cli"]);
  await q(`delete from events where type = 'code.pass_minted'`);
});

describe("the live claimed run gets its pass", () => {
  it("200 with the token, no-store; the Control Plane is asked pod-signed for the person; the event has no token", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, {
      process: p,
      epoch,
      repositories: ["synap-core/BACKEND", "Synap-core/app-bases"],
    });
    expect(r.status).toBe(200);
    expect(r.cacheControl).toBe("no-store");
    expect(r.body).toEqual({
      token: TOKEN,
      expiresAt: "2026-12-17T00:00:00.000Z",
      repositories: ["Synap-core/backend"],
      permissions: { contents: "write", pull_requests: "write" },
    });
    expect(holder.purposes).toEqual(["github"]);
    // Signed pods only: no legacy credential is ever asked for.
    expect(holder.legacies).toEqual([null]);
    expect(cpCalls).toHaveLength(1);
    expect(cpCalls[0]!.url).toBe(
      "https://cp.test/pods/pod-1/github/installation-token"
    );
    expect(cpCalls[0]!.headers.Authorization).toBe("Bearer pod-signed");
    // Only the granted repositories reach the Control Plane, in the grant's spelling.
    expect(cpCalls[0]!.body).toEqual({
      podUserId: OWNER,
      sessionId: s,
      repositories: ["Synap-core/backend"],
      permissions: { contents: "write", pull_requests: "write" },
    });
    const ev = await passEvents();
    expect(ev).toHaveLength(1);
    expect(ev[0]!.session_id).toBe(s);
    expect(ev[0]!.subject_type).toBe("focus_session");
    expect(ev[0]!.data).toMatchObject({
      agentUserId: AGENT,
      process: p,
      epoch,
      host: "github.com",
      repos: ["Synap-core/backend"],
    });
    expect(JSON.stringify(ev)).not.toContain(TOKEN);
    const owed = await q(
      `select payload from event_outbox where type = 'code.pass_minted'`
    );
    expect(owed.length).toBeGreaterThan(0);
    expect(JSON.stringify(owed)).not.toContain(TOKEN);
  });

  it("no repositories asked = every granted one", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    expect((await door()(s, { process: p, epoch })).status).toBe(200);
    expect(cpCalls[0]!.body.repositories).toEqual([
      "Synap-core/backend",
      "Synap-core/synap-cli",
    ]);
  });
});

describe("code-pass: the same door, naming its code host", () => {
  it("answers host, username, secret, expiry and repos; the body's `repos` narrow it", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door(AGENT, "code-pass")(s, {
      process: p,
      epoch,
      repos: ["synap-core/BACKEND", "Synap-core/app-bases"],
    });
    expect(r.status).toBe(200);
    expect(r.cacheControl).toBe("no-store");
    expect(r.body).toEqual({
      host: "github.com",
      username: "x-access-token",
      secret: TOKEN,
      expiresAt: "2026-12-17T00:00:00.000Z",
      repos: ["Synap-core/backend"],
    });
    expect(cpCalls[0]!.body.repositories).toEqual(["Synap-core/backend"]);
    const ev = await passEvents();
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev)).not.toContain(TOKEN);
  });

  it("the run check, the limit and the grant are shared by both names", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const code = door(AGENT, "code-pass");
    const stale = await code(s, { process: p, epoch: epoch + 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("RUN_SUPERSEDED");
    for (let i = 0; i < GITHUB_PASSES_PER_RUN_WINDOW; i++) {
      const name = i % 2 ? "code-pass" : "github-pass";
      const ok = await door(AGENT, name)(s, { process: p, epoch });
      expect(ok.status).toBe(200);
    }
    expect((await code(s, { process: p, epoch })).status).toBe(429);
    expect((await door()(s, { process: p, epoch })).status).toBe(429);
    await grant(null);
    for (const name of ["code-pass", "github-pass"]) {
      const r = await door(AGENT, name)(s, { process: p, epoch });
      expect(r.status, name).toBe(403);
      expect(r.body.code, name).toBe("GITHUB_PUSH_NOT_GRANTED");
    }
  });

  it("the same Idempotency-Key is never answered from a kept token", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const key = { "idempotency-key": "same-key-code" };
    const code = door(AGENT, "code-pass");
    expect((await code(s, { process: p, epoch }, key)).status).toBe(200);
    const again = await code(s, { process: p, epoch }, key);
    expect(again.replay).toBeNull();
    expect(cpCalls).toHaveLength(2);
  });

  it("the column a rolled-back pod reads follows the grant, withdrawn included", async () => {
    const old = async () => {
      const [row] = await q<{ agent_github_push: any }>(
        `select agent_github_push from user_preferences where user_id = $1`,
        [OWNER]
      );
      return row!.agent_github_push;
    };
    expect((await old()).repositories).toEqual([
      "Synap-core/backend",
      "Synap-core/synap-cli",
    ]);
    await grant(null);
    expect(await old()).toBeNull();
  });

  it("what the version before wrote alone is the person's word: granted, changed, withdrawn", async () => {
    const readBack = async () =>
      (await readAgentCodePush(OWNER))?.repos.map((r) => r.repo) ?? null;
    const oldVersionWrites = (value: unknown) =>
      q(
        `update user_preferences set agent_github_push = $2::jsonb where user_id = $1`,
        [OWNER, value && JSON.stringify(value)]
      );
    // Both columns hold beforeEach's two repositories.
    await oldVersionWrites({
      repositories: ["Synap-core/synap-cli"],
      grantedAt: "2026-12-29T00:00:00.000Z",
    });
    expect(await readBack()).toEqual(["Synap-core/synap-cli"]);
    await oldVersionWrites(null);
    expect(await readBack()).toBeNull();
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const refused = await door(AGENT, "code-pass")(s, { process: p, epoch });
    expect(refused.body.code).toBe("GITHUB_PUSH_NOT_GRANTED");
    // A grant from before 0591: the new column was never written.
    await q(
      `update user_preferences set agent_code_push = null where user_id = $1`,
      [OWNER]
    );
    await oldVersionWrites({
      repositories: ["Synap-core/backend"],
      grantedAt: "2026-12-20T14:00:00.000Z",
    });
    expect((await readAgentCodePush(OWNER))?.repos).toEqual(
      on("Synap-core/backend")
    );
  });

  it("a misnamed repositories key is refused, never a pass for every repository", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door(AGENT, "code-pass")(s, {
      process: p,
      epoch,
      repositories: ["Synap-core/backend"],
    });
    expect(r.status).toBe(400);
    expect(cpCalls).toHaveLength(0);
  });
});

describe("a pass is never served from a cache", () => {
  it("the same Idempotency-Key twice runs the run check twice; a fenced run gets no token", async () => {
    const s = await session();
    const old = proc();
    const epoch = await claim(s, old);
    const key = { "idempotency-key": "same-key-1" };
    const first = await door()(s, { process: old, epoch }, key);
    expect(first.status).toBe(200);
    const again = await door()(s, { process: old, epoch }, key);
    expect(again.status).toBe(200);
    expect(again.replay).toBeNull();
    expect(cpCalls).toHaveLength(2);

    // A newer run replaces this one: the same key and body now get nothing.
    await q(
      `update session_runners set last_seen_at = now() - interval '2 hours' where process_key = $1`,
      [old]
    );
    await claim(s, proc("mac-b"));
    const fenced = await door()(s, { process: old, epoch }, key);
    expect(fenced.status).toBe(409);
    expect(fenced.body.code).toBe("RUN_SUPERSEDED");
    expect(JSON.stringify(fenced.body)).not.toContain(TOKEN);
    expect(cpCalls).toHaveLength(2);
  });
});

describe("how many passes, and for which owner", () => {
  it(`at most ${GITHUB_PASSES_PER_RUN_WINDOW} passes per run in the window; an older one does not count`, async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    for (let i = 0; i < GITHUB_PASSES_PER_RUN_WINDOW; i++) {
      expect((await door()(s, { process: p, epoch })).status).toBe(200);
    }
    const limited = await door()(s, { process: p, epoch });
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("GITHUB_PASS_RATE_LIMITED");
    expect(cpCalls).toHaveLength(GITHUB_PASSES_PER_RUN_WINDOW);

    await q(
      `update events set timestamp = now() - interval '51 minutes'
        where id = (select id from events where type = 'code.pass_minted' and session_id = $1 limit 1)`,
      [s]
    );
    expect((await door()(s, { process: p, epoch })).status).toBe(200);
  });

  it("a grant across owners: one pass names one owner's repositories", async () => {
    await grant(["Synap-core/backend", "other-org/tool"]);
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const both = await door()(s, { process: p, epoch });
    expect(both.status).toBe(400);
    expect(both.body.code).toBe("GITHUB_REPOS_ONE_OWNER");
    expect(cpCalls).toHaveLength(0);
    const one = await door()(s, {
      process: p,
      epoch,
      repositories: ["other-org/tool"],
    });
    expect(one.status).toBe(200);
    expect(cpCalls[0]!.body.repositories).toEqual(["other-org/tool"]);
  });
});

describe("any other run is refused, and the Control Plane is never asked", () => {
  it("a stale epoch is RUN_SUPERSEDED", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch: epoch + 1 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("RUN_SUPERSEDED");
    expect(cpCalls).toHaveLength(0);
  });

  it("a run a newer claim replaced is RUN_SUPERSEDED, with who replaced it", async () => {
    const s = await session();
    const old = proc();
    const epoch = await claim(s, old);
    // The old run left the live window, then a newer run claimed.
    await q(
      `update session_runners set last_seen_at = now() - interval '2 hours' where process_key = $1`,
      [old]
    );
    await claim(s, proc("mac-b"));
    const r = await door()(s, { process: old, epoch });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "RUN_SUPERSEDED", epoch: 2 });
    expect(cpCalls).toHaveLength(0);
  });

  it("a run that never claimed is RUN_NOT_CLAIMED", async () => {
    const s = await session();
    const r = await door()(s, { process: proc(), epoch: 1 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("RUN_NOT_CLAIMED");
  });

  it("a run that said it ended is RUN_NOT_LIVE", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    await q(
      `update session_runners set state = 'ended' where process_key = $1`,
      [p]
    );
    const r = await door()(s, { process: p, epoch });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("RUN_NOT_LIVE");
  });

  it("a run that stopped reporting is RUN_NOT_LIVE", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    await q(
      `update session_runners set last_seen_at = now() - interval '2 hours' where process_key = $1`,
      [p]
    );
    expect((await door()(s, { process: p, epoch })).body.code).toBe(
      "RUN_NOT_LIVE"
    );
  });

  it("another agent's key on the same process is SESSION_NOT_YOURS", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door(AGENT_2)(s, { process: p, epoch });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("SESSION_NOT_YOURS");
  });

  it("a closed session is SESSION_NOT_YOURS", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    await q(`update focus_sessions set status = 'closed' where id = $1`, [s]);
    expect((await door()(s, { process: p, epoch })).body.code).toBe(
      "SESSION_NOT_YOURS"
    );
    expect(cpCalls).toHaveLength(0);
  });
});

describe("the person's grant", () => {
  it("no grant: GITHUB_PUSH_NOT_GRANTED, nothing asked", async () => {
    await grant(null);
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("GITHUB_PUSH_NOT_GRANTED");
    expect(cpCalls).toHaveLength(0);
  });

  it("only repositories outside the grant: GITHUB_REPOS_NOT_GRANTED", async () => {
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, {
      process: p,
      epoch,
      repositories: ["Synap-core/app-bases"],
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("GITHUB_REPOS_NOT_GRANTED");
    expect(cpCalls).toHaveLength(0);
  });

  it("an agent key cannot grant it, through its door or the generic update", async () => {
    await grant(null);
    const agentCaller = preferencesRouter.createCaller({
      authenticated: true,
      workspaceId: null,
      userId: OWNER,
      session: null,
      keyType: "agent",
      agentUserId: AGENT,
      db: holder.db,
    } as never);
    await expect(
      agentCaller.setAgentCodePush({ repos: on("Synap-core/backend") })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await agentCaller
      .update({ agentCodePush: { repos: on("a/b") } } as never)
      .catch(() => undefined);
    const [row] = await q<{ agent_code_push: unknown }>(
      `select agent_code_push from user_preferences where user_id = $1`,
      [OWNER]
    );
    expect(row?.agent_code_push ?? null).toBeNull();
  });

  it("the signed-in person grants it; a repository that is not owner/name is refused", async () => {
    const person = preferencesRouter.createCaller({
      authenticated: true,
      workspaceId: null,
      userId: OWNER,
      session: { id: "s" },
      db: holder.db,
    } as never);
    const { grant: g } = await person.setAgentCodePush({
      repos: on("Synap-core/backend", "synap-core/BACKEND"),
    });
    expect(g?.repos).toEqual(on("Synap-core/backend"));
    await expect(
      person.setAgentCodePush({ repos: on("Synap-core/backend/x") })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      person.setAgentCodePush({
        repos: [{ host: "gitlab.com", repo: "a/b" }] as never,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await person.setAgentCodePush({ repos: null })).grant).toBeNull();
  });
});

describe("the pod's Control Plane credential", () => {
  it("a pod with no enrolled key never asks the Control Plane (412)", async () => {
    holder.enrolled = false;
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.status).toBe(412);
    expect(r.body.code).toBe("GITHUB_POD_NOT_ENROLLED");
    expect(cpCalls).toHaveLength(0);
  });

  it("a Control Plane refusal carries its code, and writes no event", async () => {
    cpAnswer = {
      status: 403,
      body: { code: "GITHUB_OWNER_NOT_INSTALLED", error: "not installed" },
    };
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({
      code: "GITHUB_MINT_REFUSED",
      cpCode: "GITHUB_OWNER_NOT_INSTALLED",
    });
    expect(await passEvents()).toHaveLength(0);
  });

  it("a Control Plane 503 that names its code is a 424 failed dependency, cpCode kept", async () => {
    cpAnswer = {
      status: 503,
      body: { code: "GITHUB_MINT_DISABLED", error: "minting is off" },
    };
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.status).toBe(424);
    expect(r.body).toMatchObject({
      code: "GITHUB_MINT_REFUSED",
      cpCode: "GITHUB_MINT_DISABLED",
    });
    expect(await passEvents()).toHaveLength(0);
  });

  it("a Control Plane 5xx that is not JSON stays a 502 with no cpCode", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response("<html>bad gateway</html>", { status: 502 })
      )
    );
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.status).toBe(502);
    expect(r.body.cpCode).toBeUndefined();
  });

  it("a Control Plane that cannot be reached stays a 502", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      })
    );
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.status).toBe(502);
    expect(r.body.cpCode).toBeUndefined();
  });
});

describe("why the run cannot run is stored on it (0557)", () => {
  const codeOf = async (s: string) =>
    (
      await q<{ reason_code: string | null }>(
        `select distinct reason_code from session_runners where session_id = $1`,
        [s]
      )
    ).map((r) => r.reason_code);

  it("a HELD refusal of the live claimed run is stored; the pass handed out later clears it", async () => {
    await grant(null);
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.body.code).toBe("GITHUB_PUSH_NOT_GRANTED");
    expect(await codeOf(s)).toEqual(["GITHUB_PUSH_NOT_GRANTED"]);
    // The person allows it: the next pass is handed out and the reason goes.
    await grant(["Synap-core/backend"]);
    expect((await door()(s, { process: p, epoch })).status).toBe(200);
    expect(await codeOf(s)).toEqual([null]);
  });

  it("the person allowing it (the grant's door) clears every reason that door clears, at once; nothing else", async () => {
    await grant(null);
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    await door()(s, { process: p, epoch });
    expect(await codeOf(s)).toEqual(["GITHUB_PUSH_NOT_GRANTED"]);
    // Another session of the person, held by a reason another door clears.
    const other = await session();
    await claim(other, proc("mac-c"));
    await q(
      `update session_runners set reason_code = 'CODE_HOST_NOT_CONNECTED' where session_id = $1`,
      [other]
    );
    // Withdrawing is not the door being used: nothing moves.
    await grant(null);
    expect(await codeOf(s)).toEqual(["GITHUB_PUSH_NOT_GRANTED"]);
    // Allowing it: the stored reason goes before any new pass is asked.
    await grant(["Synap-core/backend"]);
    expect(await codeOf(s)).toEqual([null]);
    expect(cpCalls).toHaveLength(0);
    expect(await codeOf(other)).toEqual(["CODE_HOST_NOT_CONNECTED"]);
  });

  it("a Control Plane refusal is stored by its cpCode when that code is held", async () => {
    cpAnswer = {
      status: 503,
      body: { code: "CODE_HOST_NOT_VERIFIED", error: "not verified" },
    };
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    const r = await door()(s, { process: p, epoch });
    expect(r.body).toMatchObject({
      code: "GITHUB_MINT_REFUSED",
      cpCode: "CODE_HOST_NOT_VERIFIED",
    });
    expect(await codeOf(s)).toEqual(["CODE_HOST_NOT_VERIFIED"]);
  });

  it("a TRANSIENT refusal is never stored, and clears a held one the run had", async () => {
    await grant(null);
    const s = await session();
    const p = proc();
    const epoch = await claim(s, p);
    await door()(s, { process: p, epoch });
    expect(await codeOf(s)).toEqual(["GITHUB_PUSH_NOT_GRANTED"]);
    await grant(["Synap-core/backend"]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      })
    );
    const r = await door()(s, { process: p, epoch });
    expect(r.body.code).toBe("GITHUB_MINT_FAILED");
    expect(await codeOf(s)).toEqual([null]);
    // A cpCode that is itself transient: nothing stored either.
    cpAnswer = {
      status: 503,
      body: { code: "CODE_HOST_VERIFY_UNAVAILABLE", error: "try later" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(cpAnswer.body, { status: cpAnswer.status })
      )
    );
    const t = await door()(s, { process: p, epoch });
    expect(t.body.cpCode).toBe("CODE_HOST_VERIFY_UNAVAILABLE");
    expect(await codeOf(s)).toEqual([null]);
  });

  it("a run that is not the live claimed one gets nothing stored", async () => {
    await grant(null);
    const s = await session();
    const old = proc();
    const epoch = await claim(s, old);
    // It stopped reporting: no longer live, so the pod writes nothing on it.
    await q(
      `update session_runners set last_seen_at = now() - interval '2 hours' where process_key = $1`,
      [old]
    );
    const r = await door()(s, { process: old, epoch });
    expect(r.body.code).toBe("GITHUB_PUSH_NOT_GRANTED");
    expect(await codeOf(s)).toEqual([null]);
    // A stale epoch of a live run: nothing either.
    const p = proc("mac-b");
    const now = await claim(s, p);
    await door()(s, { process: p, epoch: now + 1 });
    expect(
      await q<{ reason_code: string | null }>(
        `select reason_code from session_runners where session_id = $1 and process_key = $2`,
        [s, p]
      )
    ).toEqual([{ reason_code: null }]);
  });
});
