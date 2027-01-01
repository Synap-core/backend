/**
 * Hub Protocol REST — POST /import/enqueue-corpus + GET /import/corpus-job/:jobId
 *
 * The background corpus door: the CLI speaks Hub REST, and before this route
 * Hub REST exposed only the PER-FILE synchronous `/import/analyze` — so a
 * many-file corpus ran N synchronous requests against the request timeout
 * instead of one chunked background job.
 *
 * These are DB-free door tests. They pin the two things that are provable
 * without Postgres and that this repo has been bitten by twice today:
 *
 *   1. a malformed `jobId` is a 400 at the door, NOT a 500 — the column is a
 *      `uuid`, so an unchecked id reaches Postgres, throws, and the handler's
 *      catch-all reports a CLIENT mistake as a SERVER fault;
 *   2. the route is a THIN door — it enqueues onto the same `import-corpus`
 *      queue with the payload the corpus worker reads (`ImportCorpusPayload`)
 *      and re-derives no chunking of its own. It is the one door onto the
 *      queue: the tRPC `import.enqueueLargeImport` door had no client and was
 *      removed (intake waves 3+6).
 *
 * Strategy mirrors links.test.ts: an isolated Hono app mounting only
 * `registerCaptureRoutes`, with the heavy dependencies mocked.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const USER_ID = "user-1";
const OTHER_USER_ID = "user-2";
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";
const AGENT_SESSION_ID = "55555555-5555-4555-8555-555555555555";
const EXPLICIT_SESSION_ID = "66666666-6666-4666-8666-666666666666";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const sendMock = vi.fn(async () => JOB_ID);
// The poll's lean job read (services/import/corpus-job-read.ts): the row
// without its payload. Its SQL runs against pgboss on a live pod only.
const readJobMock = vi.fn();
// pg-boss `getQueueSize(name, { before })`: the import queue's counts the
// `waiting` reason is read from. Keyed by `before` ("active" = created+retry,
// "completed" = created+retry+active).
const queueSizes = { active: 1, completed: 1 } as Record<string, number>;
const getQueueSizeMock = vi.fn(
  async (_name: string, opts?: { before: string }) =>
    queueSizes[opts?.before ?? "active"] ?? 0
);

vi.mock("@synap/jobs", () => ({
  getBoss: () => ({
    send: sendMock,
    getQueueSize: getQueueSizeMock,
  }),
}));

// The run's progress as its session records it (owner-floored read).
const readProgressMock = vi.fn(
  async (_sessionId: string, _userId: string) => null as unknown
);
vi.mock("../../../services/import/corpus-job-read.js", () => ({
  readCorpusJob: (...args: unknown[]) => readJobMock(...args),
  readCorpusRunProgress: (sessionId: string, userId: string) =>
    readProgressMock(sessionId, userId),
}));

// The REAL queue name and send options: the options are under test.
vi.mock("@synap/jobs/workers/import-corpus-worker.js", async (importOriginal) =>
  importOriginal()
);

// The run session the door ensures before enqueue. Stubbed: minting a real
// one needs a database, so with the real helper the parity test below was red
// wherever DATABASE_URL is unset (the devbox, knowledge 294fcd14) and green
// only in CI. The helper has its own suite (import-session-origin.test.ts).
const RUN_SESSION_ID = "44444444-4444-4444-8444-444444444444";
vi.mock("../../../services/import/session.js", () => ({
  resolveImportSession: vi.fn(async () => ({
    sessionId: RUN_SESSION_ID,
    sessionSource: "minted",
    requestedSessionIgnored: false,
  })),
}));

// NOTE: `@synap/database` is deliberately NOT mocked. Its barrel is re-exported
// through the access registry, so a narrow stub breaks module load; the real
// module is import-safe (no connection until a query runs) and these two routes
// never issue one.

const resolveActingContextMock = vi.fn();
const resolveActorIdMock = vi.fn();
const getConfinedWorkspaceMock = vi.fn(
  (_c: unknown, ws?: string) => ws ?? null
);

vi.mock("../confine-workspace.js", () => ({
  getConfinedWorkspace: (...args: unknown[]) =>
    getConfinedWorkspaceMock(...(args as [unknown, string?])),
}));

vi.mock("./_shared.js", async (importOriginal) => {
  // Keep the REAL isUuid / uuidPathParam — they are the thing under test.
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    resolveActingContext: (...args: unknown[]) =>
      resolveActingContextMock(...args),
    resolveActorId: (...args: unknown[]) => resolveActorIdMock(...args),
  };
});

// The session handle door (its own suite pins the ownership SQL): a body
// handle is the caller's own when it is in this set, else refused.
const ownedSessionIds = new Set<string>();
vi.mock("../_middleware/session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireOwnedSessionHandle: vi.fn(
    async (_userId: string, header?: string | null, body?: string | null) => {
      if (!body || body === header) return header ?? undefined;
      if (ownedSessionIds.has(body)) return body;
      const { TRPCError } = await import("@trpc/server");
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "The session named on this request is not yours.",
      });
    }
  ),
}));

// Imports must come AFTER vi.mock (ESM hoisting handles this).
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  runWithCallingKey,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { registerCaptureRoutes } from "./capture.js";
import { resolveImportSession } from "../../../services/import/session.js";
import type { HubHono, HubVariables } from "./_shared.js";

function buildTestApp(
  scopes: string[] = ["hub-protocol.write", "hub-protocol.read"],
  headerSessionId?: string
): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", USER_ID);
    c.set("scopes", scopes);
    // What the X-Session-Id middleware sets once the header verifies.
    if (headerSessionId) c.set("sessionId", headerSessionId);
    await next();
  });
  registerCaptureRoutes(app);
  return app;
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: WORKSPACE_ID,
    source: "markdown",
    items: [
      { path: "notes/one.md", content: "Alice runs the Berlin office." },
      { path: "notes/two.md", content: "Bob joined in March." },
    ],
    ...overrides,
  };
}

async function postEnqueue(app: HubHono, body: unknown) {
  return app.request("/import/enqueue-corpus", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  queueSizes.active = 1;
  queueSizes.completed = 1;
  sendMock.mockResolvedValue(JOB_ID);
  resolveActorIdMock.mockResolvedValue({ actorId: USER_ID });
  resolveActingContextMock.mockResolvedValue({
    ok: true,
    userId: USER_ID,
    workspaceId: WORKSPACE_ID,
    role: "editor",
  });
});

describe("GET /import/corpus-job/:jobId — input validation", () => {
  it("rejects a malformed jobId with 400 at the door, never reaching pg-boss", async () => {
    const app = buildTestApp();
    const res = await app.request("/import/corpus-job/not-a-uuid");

    expect(res.status).toBe(400);
    // The load-bearing assertion: a client mistake must not become a 500. It
    // only stays a 400 if the shape check happens BEFORE the uuid query.
    expect(readJobMock).not.toHaveBeenCalled();
  });

  it("rejects a truncated (display-shortened) uuid with 400", async () => {
    const app = buildTestApp();
    const res = await app.request(`/import/corpus-job/${JOB_ID.slice(0, 8)}`);

    expect(res.status).toBe(400);
    expect(readJobMock).not.toHaveBeenCalled();
  });

  it("accepts a well-formed uuid and forwards it to the queue lookup", async () => {
    readJobMock.mockResolvedValue({
      state: "completed",
      userId: USER_ID,
      createdOn: null,
      completedOn: null,
    });

    const app = buildTestApp();
    const res = await app.request(`/import/corpus-job/${JOB_ID}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      jobId: JOB_ID,
      state: "completed",
    });
    expect(readJobMock).toHaveBeenCalledWith(JOB_ID);
  });

  it("returns the job output — the file-level outcome the CLI reports", async () => {
    // The worker's ImportCorpusResult, as pg-boss stored it. Without this field
    // on the wire the poller sees only `state: "completed"`, so a run that
    // dropped 2 of 3 files is indistinguishable from a clean one.
    const output = {
      proposalId: "prop-1",
      workspaceId: WORKSPACE_ID,
      filesProcessed: 1,
      filesFailed: 2,
      qualityScore: 41,
      findings: [
        {
          id: "files-failed",
          severity: "warn",
          message: "2 file(s) failed deep structure (timeouts/empty)",
        },
      ],
    };
    readJobMock.mockResolvedValue({
      state: "completed",
      userId: USER_ID,
      createdOn: null,
      completedOn: null,
      output,
    });

    const app = buildTestApp();
    const res = await app.request(`/import/corpus-job/${JOB_ID}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      jobId: JOB_ID,
      state: "completed",
      output,
    });
  });

  it("reports a missing output as null (older pod / unfinished job), never as success", async () => {
    readJobMock.mockResolvedValue({
      state: "active",
      userId: USER_ID,
      createdOn: null,
      completedOn: null,
    });

    const app = buildTestApp();
    const res = await app.request(`/import/corpus-job/${JOB_ID}`);

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.output).toBeNull();
    // Additive, not replacing: the pre-existing fields must survive.
    expect(body).toMatchObject({ jobId: JOB_ID, state: "active" });
  });

  it("names the run session and returns the progress it records", async () => {
    const progress = {
      state: "running",
      jobId: JOB_ID,
      filesTotal: 3,
      filesProcessed: 1,
      filesFailed: 0,
      chunk: 1,
      chunks: 3,
      updatedAt: "2026-12-11T10:00:00.000Z",
    };
    readJobMock.mockResolvedValue({
      state: "active",
      userId: USER_ID,
      sessionId: RUN_SESSION_ID,
      createdOn: null,
      completedOn: null,
    });
    readProgressMock.mockResolvedValueOnce(progress);

    const res = await buildTestApp().request(`/import/corpus-job/${JOB_ID}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      sessionId: RUN_SESSION_ID,
      progress,
    });
    // Owner-floored on the caller, never on the job's say-so alone.
    expect(readProgressMock).toHaveBeenCalledWith(RUN_SESSION_ID, USER_ID);
  });

  it("a failed job's pg-boss output (its error and stack) never reaches the poller", async () => {
    readJobMock.mockResolvedValue({
      state: "failed",
      userId: USER_ID,
      createdOn: null,
      completedOn: null,
      output: {
        message: 'relation "x" does not exist',
        stack: "Error: relation\n    at /app/node_modules/pg/lib/client.js:1",
      },
    });
    const res = await buildTestApp().request(`/import/corpus-job/${JOB_ID}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.output).toBeNull();
    expect(JSON.stringify(body)).not.toContain("node_modules");
  });

  it("a completed job's output is projected to its declared keys", async () => {
    readJobMock.mockResolvedValue({
      state: "completed",
      userId: USER_ID,
      createdOn: null,
      completedOn: null,
      output: { proposalId: "prop-1", internal: { secret: true } },
    });
    const res = await buildTestApp().request(`/import/corpus-job/${JOB_ID}`);
    expect(((await res.json()) as { output: unknown }).output).toEqual({
      proposalId: "prop-1",
    });
  });

  it("a run that filed nothing because the same read waits for review says so (finding 55b4b295)", async () => {
    readJobMock.mockResolvedValue({
      state: "completed",
      userId: USER_ID,
      createdOn: null,
      completedOn: null,
      output: {
        proposalId: "prop-1",
        workspaceId: null,
        findings: [],
        deduplicated: true,
      },
    });
    const res = await buildTestApp().request(`/import/corpus-job/${JOB_ID}`);
    expect(((await res.json()) as { output: unknown }).output).toEqual({
      proposalId: "prop-1",
      workspaceId: null,
      findings: [],
      deduplicated: true,
    });
  });

  it("a failed progress read degrades that field, never the answer", async () => {
    readJobMock.mockResolvedValue({
      state: "active",
      userId: USER_ID,
      sessionId: RUN_SESSION_ID,
      createdOn: null,
      completedOn: null,
    });
    readProgressMock.mockRejectedValueOnce(new Error("db down"));
    const res = await buildTestApp().request(`/import/corpus-job/${JOB_ID}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      state: "active",
      progress: null,
      progressUnreadable: true,
    });
  });

  it("a job with no session reads no progress", async () => {
    readProgressMock.mockClear();
    readJobMock.mockResolvedValue({
      state: "active",
      userId: USER_ID,
      sessionId: null,
      createdOn: null,
      completedOn: null,
    });

    const res = await buildTestApp().request(`/import/corpus-job/${JOB_ID}`);

    expect(await res.json()).toMatchObject({ sessionId: null, progress: null });
    expect(readProgressMock).not.toHaveBeenCalled();
  });

  it("404s another user's job without revealing that it exists", async () => {
    readJobMock.mockResolvedValue({
      state: "active",
      userId: OTHER_USER_ID,
    });

    const app = buildTestApp();
    const res = await app.request(`/import/corpus-job/${JOB_ID}`);

    expect(res.status).toBe(404);
  });

  it("requires the read scope", async () => {
    const app = buildTestApp([]);
    const res = await app.request(`/import/corpus-job/${JOB_ID}`);

    expect(res.status).toBe(403);
    expect(readJobMock).not.toHaveBeenCalled();
  });
});

describe("GET /import/corpus-job/:jobId — why a job has not started", () => {
  const MIN = 60_000;
  function queued(state: string, agoMs: number, startedOn: Date | null = null) {
    readJobMock.mockResolvedValue({
      state,
      userId: USER_ID,
      createdOn: new Date(Date.now() - agoMs),
      startedOn,
      completedOn: null,
    });
  }
  async function poll() {
    const res = await buildTestApp().request(`/import/corpus-job/${JOB_ID}`);
    expect(res.status).toBe(200);
    return (await res.json()) as {
      createdOn: string | null;
      startedOn: string | null;
      waiting: { sinceSeconds: number; reason: string } | null;
    };
  }

  it("a job queued for 49 minutes with nothing running says the import worker may not be running", async () => {
    queued("created", 49 * MIN);
    queueSizes.active = 1; // this job
    queueSizes.completed = 1; // nothing active
    const body = await poll();

    expect(body.startedOn).toBeNull();
    expect(body.waiting).not.toBeNull();
    expect(body.waiting!.sinceSeconds).toBeGreaterThanOrEqual(49 * 60);
    expect(body.waiting!.sinceSeconds).toBeLessThan(49 * 60 + 5);
    expect(body.waiting!.reason).toBe(
      "Not picked up after 49 minutes, and no import is running on this pod: the pod's import worker may not be running."
    );
    // Read from the import queue itself, not the whole pod.
    expect(getQueueSizeMock).toHaveBeenCalledWith("import-corpus", {
      before: "active",
    });
    expect(getQueueSizeMock).toHaveBeenCalledWith("import-corpus", {
      before: "completed",
    });
  });

  it("a job behind another running import says so, with how many more are queued", async () => {
    queued("created", 10 * MIN);
    queueSizes.active = 3; // this job + 2 more waiting
    queueSizes.completed = 4; // + 1 running
    const body = await poll();

    expect(body.waiting!.reason).toBe(
      "Waiting for another import running on this pod to finish (2 more imports queued)."
    );
  });

  it("a job queued seconds ago is about to start, not a worker problem", async () => {
    queued("created", 5_000);
    const body = await poll();

    expect(body.waiting!.sinceSeconds).toBeLessThan(60);
    expect(body.waiting!.reason).toBe(
      "Queued; the import worker picks it up within a few seconds."
    );
  });

  it("a failed queue read says the queue could not be read, never that the worker is down", async () => {
    queued("created", 49 * MIN);
    getQueueSizeMock.mockRejectedValueOnce(new Error("pool exhausted"));
    const body = await poll();

    expect(body.waiting!.reason).toBe(
      "Not picked up yet. The import queue could not be read to say why."
    );
  });

  it("a running job has no `waiting`, and `startedOn` is an ISO time", async () => {
    const started = new Date(Date.now() - 2 * MIN);
    queued("active", 3 * MIN, started);
    const body = await poll();

    expect(body.waiting).toBeNull();
    expect(body.startedOn).toBe(started.toISOString());
    expect(body.createdOn).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Not waiting: the queue is not read at all.
    expect(getQueueSizeMock).not.toHaveBeenCalled();
  });
});

describe("POST /import/enqueue-corpus — input validation", () => {
  it("rejects a non-uuid workspaceId with 400, not 500", async () => {
    const app = buildTestApp();
    const res = await postEnqueue(app, validBody({ workspaceId: "nope" }));

    expect(res.status).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed JSON body with 400", async () => {
    const app = buildTestApp();
    const res = await app.request("/import/enqueue-corpus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });

    expect(res.status).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown source with 400", async () => {
    const app = buildTestApp();
    const res = await postEnqueue(app, validBody({ source: "notion" }));

    expect(res.status).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("rejects an empty item list with 400", async () => {
    const app = buildTestApp();
    const res = await postEnqueue(app, validBody({ items: [] }));

    expect(res.status).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("enforces the shared aggregate byte budget (schema reused from the tRPC door)", async () => {
    // 260 × 200_000 = 52_000_000 chars ≈ 49.6MiB — over the 48MiB
    // (50_331_648 char) cap declared once in routers/import.ts. Proves the
    // REST door validates through the SAME schema rather than a re-declared
    // copy that could drift.
    const chunk = "x".repeat(200_000);
    const items = Array.from({ length: 260 }, (_, i) => ({
      path: `big/${i}.md`,
      content: chunk,
    }));

    const app = buildTestApp();
    const res = await postEnqueue(app, validBody({ items }));

    expect(res.status).toBe(400);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("requires a write scope", async () => {
    const app = buildTestApp(["hub-protocol.read"]);
    const res = await postEnqueue(app, validBody());

    expect(res.status).toBe(403);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe("POST /import/enqueue-corpus — thin door onto the existing background path", () => {
  it("enqueues the corpus payload the worker reads and returns 202 + jobId", async () => {
    const app = buildTestApp();
    const res = await postEnqueue(app, validBody());

    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      queued: true,
      jobId: JOB_ID,
      itemCount: 2,
      workspaceId: WORKSPACE_ID,
    });

    // The worker's ImportCorpusPayload. The route must not re-derive chunking
    // or dedup — it hands the raw corpus over.
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith(
      "import-corpus",
      {
        userId: USER_ID,
        workspaceId: WORKSPACE_ID,
        source: "markdown",
        items: validBody().items,
        // Deterministic unless asked (D4): the schema default travels with the job.
        aiStructure: false,
        // The door stamps the resolved import session, so a session cancel
        // can find a corpus that has not started yet.
        sessionId: RUN_SESSION_ID,
      },
      {
        // Never redelivered while it runs (LONG_WALK_QUEUES in @synap/jobs).
        retryLimit: 0,
        expireInSeconds: 4 * 60 * 60,
      }
    );
  });

  it("opens a top-level run when the caller has an open session but sent no explicit one", async () => {
    // The CLI tags every call with the conversation's session (X-Session-Id);
    // that implicit handle must not parent the run (finding c56ef9c7).
    const app = buildTestApp(undefined, AGENT_SESSION_ID);
    const res = await postEnqueue(app, validBody());

    expect(res.status).toBe(202);
    const input = vi.mocked(resolveImportSession).mock.calls[0]?.[1] as {
      sessionId?: string | null;
    };
    expect(input.sessionId).toBeNull();
  });

  it("refuses a body session that is not the caller's, before anything is written", async () => {
    ownedSessionIds.clear();
    const app = buildTestApp(undefined, AGENT_SESSION_ID);
    const res = await postEnqueue(
      app,
      validBody({ sessionId: EXPLICIT_SESSION_ID })
    );

    expect(res.status).toBe(403);
    expect(vi.mocked(resolveImportSession)).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("files the run under an explicit body session (--session)", async () => {
    ownedSessionIds.add(EXPLICIT_SESSION_ID);
    const app = buildTestApp(undefined, AGENT_SESSION_ID);
    const res = await postEnqueue(
      app,
      validBody({ sessionId: EXPLICIT_SESSION_ID })
    );

    expect(res.status).toBe(202);
    const input = vi.mocked(resolveImportSession).mock.calls[0]?.[1] as {
      sessionId?: string | null;
    };
    expect(input.sessionId).toBe(EXPLICIT_SESSION_ID);
  });

  it("sends the job with no retry and its own expiry, so a long analyze is never redelivered while it runs", async () => {
    // pg-boss 10.4.2's default expiry is 15 minutes; with the boss default
    // retryLimit 3, an analyze still running at 15 minutes was expired and
    // delivered again, structuring the same corpus twice at once.
    const app = buildTestApp();
    const res = await postEnqueue(app, validBody());

    expect(res.status).toBe(202);
    expect(sendMock).toHaveBeenCalledTimes(1);
    const options = (sendMock.mock.calls[0] as unknown[])[2] as {
      retryLimit?: number;
      expireInSeconds?: number;
    };
    expect(options).toBeDefined();
    expect(options.retryLimit).toBe(0);
    expect(options.expireInSeconds).toBeGreaterThan(15 * 60);
  });

  it("carries an explicit AI opt-in to the worker", async () => {
    const app = buildTestApp();
    const res = await postEnqueue(app, { ...validBody(), aiStructure: true });
    expect(res.status).toBe(202);
    expect(sendMock).toHaveBeenCalledWith(
      "import-corpus",
      expect.objectContaining({ aiStructure: true }),
      // The send options (no retry, own expiry) ride every send.
      expect.anything()
    );
  });

  it("stamps the workspace resolved by the acting context, never the raw body value", async () => {
    // A workspace-bound service key is clamped by getConfinedWorkspace and the
    // acting context; a body-supplied workspaceId must not win.
    const CONFINED = "33333333-3333-4333-8333-333333333333";
    getConfinedWorkspaceMock.mockReturnValue(CONFINED);
    resolveActingContextMock.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      workspaceId: CONFINED,
      role: "editor",
    });

    const app = buildTestApp();
    const res = await postEnqueue(app, validBody());

    expect(res.status).toBe(202);
    expect(sendMock).toHaveBeenCalledWith(
      "import-corpus",
      expect.objectContaining({ workspaceId: CONFINED }),
      // The send options (no retry, own expiry) ride every send.
      expect.anything()
    );
  });

  it("validates the key's agent through resolveActorId, and refuses one the caller cannot act as before enqueueing", async () => {
    const AGENT = "agent-x";
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("/*", async (c, next) => {
      c.set("userId", USER_ID);
      c.set("scopes", ["hub-protocol.write"]);
      c.set("agentUserId" as never, AGENT as never);
      await next();
    });
    registerCaptureRoutes(app);

    resolveActorIdMock.mockResolvedValue({
      error: "Invalid agentUserId — must be a user with userType='agent'",
    });
    const res = await postEnqueue(app, validBody());

    expect(res.status).toBe(400);
    expect(resolveActorIdMock).toHaveBeenCalledWith(AGENT, USER_ID);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("carries the acting agent to the worker, so the proposal it files is attributed", async () => {
    // Live 0728053b (2026-10-22): an agent key's import filed a proposal with
    // agentUserId null. The worker files the corpus proposal, so the agent
    // must ride the job. A human caller's job carries none (first test above).
    const AGENT = "agent-y";
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("/*", async (c, next) => {
      c.set("userId", USER_ID);
      c.set("scopes", ["hub-protocol.write"]);
      c.set("agentUserId" as never, AGENT as never);
      await next();
    });
    registerCaptureRoutes(app);

    const res = await postEnqueue(app, validBody());

    expect(res.status).toBe(202);
    expect(sendMock).toHaveBeenCalledWith(
      "import-corpus",
      expect.objectContaining({ agentUserId: AGENT }),
      // The send options (no retry, own expiry) ride every send.
      expect.anything()
    );
  });

  it("carries the queuing key's grant to the worker, so the import fence holds there", async () => {
    // Wave 1: the worker ran with no grant, so a key limited to one space
    // queued a corpus the fence never saw. A person's job carries none (the
    // parity test above pins the exact payload).
    const { runWithGrant } = await import("@synap/database");
    const grant = {
      scopes: [
        {
          permissions: ["entity.note.create"],
          workspaceIds: [WORKSPACE_ID],
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    };
    const res = await runWithGrant(grant, () =>
      postEnqueue(buildTestApp(), validBody())
    );

    expect(res.status).toBe(202);
    expect(sendMock).toHaveBeenCalledWith(
      "import-corpus",
      expect.objectContaining({ grant }),
      expect.anything()
    );
  });

  it("propagates an acting-context rejection instead of enqueueing", async () => {
    resolveActingContextMock.mockResolvedValue({
      ok: false,
      status: 403,
      error: "userId does not match the authenticated session",
    });

    const app = buildTestApp();
    const res = await postEnqueue(app, validBody({ userId: OTHER_USER_ID }));

    expect(res.status).toBe(403);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe("GET /import/corpus-job/:jobId — a scoped key follows the job it queued", () => {
  // An agent's or a computer's key: limited permissions, every space.
  const scoped: KeyGrant = {
    scopes: [
      {
        permissions: ["entity.*.read", "entity.*.create"],
        workspaceIds: null,
        projectIds: null,
        entityIds: null,
      },
    ],
    clientId: null,
  };
  const poll = (key: string) =>
    runWithGrant(scoped, () =>
      runWithCallingKey(key, () =>
        buildTestApp().request(`/import/corpus-job/${JOB_ID}`)
      )
    );
  const job = (apiKeyId: string | null) =>
    readJobMock.mockResolvedValue({
      state: "completed",
      userId: USER_ID,
      apiKeyId,
      createdOn: null,
      completedOn: null,
    });

  it("reads the job its own key queued (it was refused: the CLI said 'waiting for a worker' for 10 min)", async () => {
    job("key-a");
    const res = await poll("key-a");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      jobId: JOB_ID,
      state: "completed",
    });
  });

  it("never reads a job another key queued, or one a person queued", async () => {
    job("key-b");
    expect((await poll("key-a")).status).toBe(404);
    job(null);
    expect((await poll("key-a")).status).toBe(404);
  });
});
