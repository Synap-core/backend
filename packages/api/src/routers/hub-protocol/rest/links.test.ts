/**
 * Hub Protocol REST — POST /links workspace-endpoint membership tests.
 *
 * Wave 4 of WORKSPACE-RESOLUTION-PLAN (team pod) added a security check: when either
 * endpoint of a link is `workspace`, the acting user must ALSO be a member of
 * THAT endpoint workspace (not just the stamped `workspaceId`). Without it, a
 * member of consumer workspace A could wire `provider(B) --feeds--> A` and
 * have the response leak B's existence/name even without belonging to B — an
 * IDOR-shaped gap the same as the one `resolveActingContext` already closes
 * for the stamped workspace.
 *
 * Strategy: isolated Hono app mounting only `registerLinksRoutes`, with
 * `@synap/database` + `_shared.js` + the links-service + permission-check
 * mocked — mirrors the auth.test.ts pattern (avoid pulling in the full
 * hub-protocol-rest orchestrator).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const CONSUMER_WS = "11111111-1111-4111-8111-111111111111";
const PROVIDER_WS = "22222222-2222-4222-8222-222222222222";
const USER_ID = "user-1";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const workspaceRowsById = new Map<string, { id: string } | undefined>();
const membershipByWsId = new Map<string, { role: string } | null>();
// The BLOCKED session's own workspace, keyed by session id — what the
// blocked_by branch stamps on the edge (see the describe block below).
const focusSessionWorkspaceById = new Map<string, string>();
// Projects the caller can see (the `uses` branch loads one on the visibility
// floor before governance).
const visibleProjectIds = new Set<string>();

// PARTIAL mock (importOriginal + spread), not a total replacement: a total one
// makes every export this file does not name `undefined`, so the next export
// the route starts importing fails at runtime with a mock that still "passes".
// That is what `__tripwires__/database-mock-total-ratchet` counts.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const dbStub = {
    query: {
      workspaces: {
        findFirst: vi.fn(async ({ where }: { where: unknown }) => {
          // The route ANDs `eq(workspaces.id, endpointWorkspaceId)` with
          // `isNull(workspaces.archivedAt)` — our stub `eq`/`isNull`
          // encode the compared id in the returned condition object so we
          // can read it back here without a real SQL engine.
          const cond = where as { ids?: string[] };
          const id = cond.ids?.[0];
          return id ? workspaceRowsById.get(id) : undefined;
        }),
      },
      projects: {
        findFirst: vi.fn(async ({ where }: { where: unknown }) => {
          const cond = where as { ids?: string[] };
          const id = cond.ids?.[0];
          return id && visibleProjectIds.has(id) ? { id } : undefined;
        }),
      },
      focusSessions: {
        // The route ANDs `eq(focusSessions.id, fromId)` with
        // `eq(focusSessions.userId, userId)` — same `ids` encoding, so
        // `ids[0]` is the session id being looked up.
        findFirst: vi.fn(async ({ where }: { where: unknown }) => {
          const cond = where as { ids?: string[] };
          const sessionId = cond.ids?.[0];
          const workspaceId = sessionId
            ? focusSessionWorkspaceById.get(sessionId)
            : undefined;
          return workspaceId !== undefined ? { workspaceId } : undefined;
        }),
      },
    },
  };
  return {
    ...actual,
    db: dbStub,
    // The `uses` branch runs THE governed `uses` writer, which reads the
    // project through `getDb()` — the same stub.
    getDb: vi.fn(async () => dbStub),
    eq: vi.fn((_col: unknown, val: unknown) => ({ ids: [val as string] })),
    and: vi.fn((...conds: { ids?: string[] }[]) => ({
      ids: conds.flatMap((c) => c.ids ?? []),
    })),
    isNull: vi.fn(() => ({ ids: [] })),
    ownerPrivateVisibleWhere: vi.fn(() => ({ ids: [] })),
    getWorkspaceMembership: vi.fn(
      async (_db: unknown, workspaceId: string) =>
        membershipByWsId.get(workspaceId) ?? null
    ),
    focusSessions: { id: "id", userId: "user_id", workspaceId: "workspace_id" },
  };
});

vi.mock("@synap/database/schema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database/schema")>()),
  workspaces: { id: "id", archivedAt: "archived_at" },
  projects: { id: "id", workspaceId: "workspace_id", userId: "user_id" },
}));

vi.mock("../../../services/links/links-service.js", () => ({
  createLink: vi.fn(async (input: Record<string, unknown>) => ({
    id: "link-1",
    ...input,
  })),
  getLinksFor: vi.fn(async () => []),
}));

vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ status: "applied" })),
}));

// Session owner per id — drives the floor below. The floor's SQL is the
// service's own; this file tests that the HANDLER consults it, before
// governance, and applies through the dedicated producer.
const sessionOwners = new Map<string, string>();
// Edges the producer reports as already existing (`inserted: 0`) — keyed
// `${sessionId}::${blockerSessionId}`. Absent ⇒ a fresh insert (`inserted: 1`).
const existingEdges = new Set<string>();

vi.mock(
  "../../../services/focus-sessions/session-blocked-by.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../services/focus-sessions/session-blocked-by.js")
      >();
    const floor = (i: {
      sessionId: string;
      blockerSessionId: string;
      userId: string;
    }) =>
      i.sessionId === i.blockerSessionId
        ? ({ ok: false, reason: "self_blocker" } as const)
        : sessionOwners.get(i.sessionId) === i.userId &&
            sessionOwners.get(i.blockerSessionId) === i.userId
          ? ({
              ok: true,
              workspaceId: focusSessionWorkspaceById.get(i.sessionId) ?? null,
            } as const)
          : ({ ok: false, reason: "not_found" } as const);
    return {
      ...actual,
      validateSessionBlocker: vi.fn(async (i: Parameters<typeof floor>[0]) =>
        floor(i)
      ),
      addSessionBlocker: vi.fn(async (i: Parameters<typeof floor>[0]) => {
        const v = floor(i);
        if (!v.ok) return { linked: false, reason: v.reason };
        const key = `${i.sessionId}::${i.blockerSessionId}`;
        return { linked: true, inserted: existingEdges.has(key) ? 0 : 1 };
      }),
    };
  }
);

// The endpoint floor's SQL is exercised for real in
// `link-endpoint-visibility.pglite.test.ts`; here it is driven by the same
// maps the rest of this file uses, so these tests pin that the HANDLER
// consults it before governance and returns its refusal verbatim.
// The session handle door (`requireOwnedSessionHandle`, its own suite pins the
// ownership SQL): here it follows the same contract over a set of sessions
// the caller owns (a body handle that is not theirs is refused), so these
// tests pin that the HANDLER asks it.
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

vi.mock("./link-endpoint-visibility.js", () => ({
  checkLinkEndpointsVisible: vi.fn(
    async (e: {
      fromType: string;
      fromId: string;
      toType: string;
      toId: string;
    }) => {
      for (const [type, id] of [
        [e.fromType, e.fromId],
        [e.toType, e.toId],
      ]) {
        if (
          type === "workspace" &&
          !(workspaceRowsById.get(id!) && membershipByWsId.get(id!))
        ) {
          return { status: 403, error: `Access denied to workspace ${id}` };
        }
        if (type === "project" && !visibleProjectIds.has(id!)) {
          return { status: 404, error: "Project not found" };
        }
      }
      return null;
    }
  ),
}));

// THE dependency door: every dependency edge that is NOT session↔session
// `blocked_by` (cross-kind `blocked_by`, `replaces`). Its own floor + store
// write are exercised in `dependency-links.test.ts`; this pins the ROUTING.
const governedDependencyLinkMock = vi.fn(
  async (_i: Record<string, unknown>): Promise<Record<string, unknown>> => ({
    status: "created",
    linkId: "dep-link-1",
    inserted: 1,
  })
);
vi.mock("../../../services/links/dependency-links.js", () => ({
  DEPENDENCY_CYCLE_ERROR: "cycle",
  governedDependencyLink: (i: Record<string, unknown>) =>
    governedDependencyLinkMock(i),
}));

const resolveActingContextMock = vi.fn();

vi.mock("./_shared.js", () => ({
  hasScope: (scopes: string[], required: string) => scopes.includes(required),
  logger: { error: vi.fn(), warn: vi.fn() },
  httpStatusForTrpcError: (err: unknown) =>
    (err as { code?: string }).code === "FORBIDDEN" ? 403 : 500,
  resolveActingContext: (...args: unknown[]) =>
    resolveActingContextMock(...args),
  // Mirrors the real resolver's shape: an agentUserId, when supplied,
  // resolves to itself as the actor; otherwise the actor IS the human.
  resolveActorId: vi.fn(
    async (agentUserId: string | undefined, userId: string) => ({
      actorId: agentUserId ?? userId,
    })
  ),
}));

// Imports must come AFTER vi.mock (ESM hoisting handles this).
import { OpenAPIHono } from "@hono/zod-openapi";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";
import { registerLinksRoutes } from "./links.js";
import type { HubHono, HubVariables } from "./_shared.js";

function buildTestApp(): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", USER_ID);
    c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
    await next();
  });
  registerLinksRoutes(app);
  return app;
}

async function postLinks(app: HubHono, body: Record<string, unknown>) {
  return app.request("/links", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /links — workspace-endpoint membership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workspaceRowsById.clear();
    membershipByWsId.clear();
    resolveActingContextMock.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      workspaceId: CONSUMER_WS,
      role: "editor",
    });
  });

  it("rejects a feeds edge when the caller is a member of the consumer but not the provider workspace", async () => {
    workspaceRowsById.set(CONSUMER_WS, { id: CONSUMER_WS });
    workspaceRowsById.set(PROVIDER_WS, { id: PROVIDER_WS });
    membershipByWsId.set(CONSUMER_WS, { role: "editor" });
    membershipByWsId.set(PROVIDER_WS, null); // NOT a member of the provider

    const app = buildTestApp();
    const res = await postLinks(app, {
      workspaceId: CONSUMER_WS,
      fromType: "workspace",
      fromId: PROVIDER_WS,
      toType: "workspace",
      toId: CONSUMER_WS,
      linkType: "feeds",
    });

    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toMatch(new RegExp(PROVIDER_WS));
  });

  it("creates a feeds edge when the caller is a member of BOTH workspaces", async () => {
    workspaceRowsById.set(CONSUMER_WS, { id: CONSUMER_WS });
    workspaceRowsById.set(PROVIDER_WS, { id: PROVIDER_WS });
    membershipByWsId.set(CONSUMER_WS, { role: "editor" });
    membershipByWsId.set(PROVIDER_WS, { role: "viewer" });

    const app = buildTestApp();
    const res = await postLinks(app, {
      workspaceId: CONSUMER_WS,
      fromType: "workspace",
      fromId: PROVIDER_WS,
      toType: "workspace",
      toId: CONSUMER_WS,
      linkType: "feeds",
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("created");
  });

  it("rejects when the provider workspace is archived", async () => {
    workspaceRowsById.set(CONSUMER_WS, { id: CONSUMER_WS });
    // Archived provider never lands in workspaceRowsById because the mocked
    // findFirst only returns rows that pass the isNull(archivedAt) AND — a
    // real archived row would be filtered by the DB predicate.
    membershipByWsId.set(CONSUMER_WS, { role: "editor" });
    membershipByWsId.set(PROVIDER_WS, { role: "viewer" });

    const app = buildTestApp();
    const res = await postLinks(app, {
      workspaceId: CONSUMER_WS,
      fromType: "workspace",
      fromId: PROVIDER_WS,
      toType: "workspace",
      toId: CONSUMER_WS,
      linkType: "feeds",
    });

    expect(res.status).toBe(403);
  });

  it("does not membership-check a non-workspace edge beyond the stamped workspace", async () => {
    const app = buildTestApp();
    const res = await postLinks(app, {
      workspaceId: CONSUMER_WS,
      fromType: "entity",
      fromId: "entity-1",
      toType: "tool",
      toId: "tool-1",
      linkType: "about",
    });

    expect(res.status).toBe(200);
  });
});

describe("document endpoints — read here, never written here", () => {
  const DOCUMENT_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  beforeEach(() => {
    vi.clearAllMocks();
    resolveActingContextMock.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      workspaceId: CONSUMER_WS,
      role: "editor",
    });
  });

  it.each([
    [
      "from",
      {
        fromType: "document",
        fromId: DOCUMENT_ID,
        toType: "entity",
        toId: "entity-1",
      },
    ],
    [
      "to",
      {
        fromType: "entity",
        fromId: "entity-1",
        toType: "document",
        toId: DOCUMENT_ID,
      },
    ],
  ])(
    "refuses a %s-document edge with 400, before governance, writing nothing",
    async (_end, endpoints) => {
      const { createLink } =
        await import("../../../services/links/links-service.js");
      const { checkPermissionOrPropose } =
        await import("../../../utils/permission-check.js");
      const res = await postLinks(buildTestApp(), {
        workspaceId: CONSUMER_WS,
        linkType: "produced",
        ...endpoints,
      });

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/document links/);
      expect(checkPermissionOrPropose).not.toHaveBeenCalled();
      expect(createLink).not.toHaveBeenCalled();
    }
  );

  it("still reads a document's links", async () => {
    const res = await buildTestApp().request(
      `/links?type=document&id=${DOCUMENT_ID}`
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ links: [] });
  });
});

describe("POST /links — blocked_by goes through the session blocker floor", () => {
  const MY_SESSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const MY_OTHER_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const VICTIM_SESSION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  // The blocked session's OWN workspace — deliberately different from the
  // request-stamped CONSUMER_WS, so a test asserting the wrong one fails.
  const SESSION_WS = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    vi.clearAllMocks();
    sessionOwners.clear();
    existingEdges.clear();
    focusSessionWorkspaceById.clear();
    sessionOwners.set(MY_SESSION, USER_ID);
    sessionOwners.set(MY_OTHER_SESSION, USER_ID);
    sessionOwners.set(VICTIM_SESSION, "victim-user");
    focusSessionWorkspaceById.set(MY_SESSION, SESSION_WS);
    resolveActingContextMock.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      workspaceId: CONSUMER_WS,
      role: "editor",
    });
  });

  async function writeCalls() {
    const { createLink } =
      await import("../../../services/links/links-service.js");
    const { addSessionBlocker } =
      await import("../../../services/focus-sessions/session-blocked-by.js");
    const { checkPermissionOrPropose } =
      await import("../../../utils/permission-check.js");
    return {
      createLink: vi.mocked(createLink),
      addSessionBlocker: vi.mocked(addSessionBlocker),
      checkPermissionOrPropose: vi.mocked(checkPermissionOrPropose),
    };
  }

  it("refuses a cross-owner edge with 404, before governance, writing nothing", async () => {
    const res = await postLinks(buildTestApp(), {
      workspaceId: CONSUMER_WS,
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: VICTIM_SESSION,
      linkType: "blocked_by",
    });

    expect(res.status).toBe(404);
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).not.toHaveBeenCalled();
    expect(calls.createLink).not.toHaveBeenCalled();
    expect(calls.addSessionBlocker).not.toHaveBeenCalled();
  });

  it("refuses a self-edge with 400", async () => {
    const res = await postLinks(buildTestApp(), {
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_SESSION,
      linkType: "blocked_by",
    });

    expect(res.status).toBe(400);
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).not.toHaveBeenCalled();
    expect(calls.createLink).not.toHaveBeenCalled();
  });

  it("a cross-kind endpoint leaves the session floor for THE dependency door (B4)", async () => {
    const res = await postLinks(buildTestApp(), {
      fromType: "entity",
      fromId: "entity-1",
      toType: "session",
      toId: MY_SESSION,
      linkType: "blocked_by",
    });

    expect(res.status).toBe(200);
    const calls = await writeCalls();
    expect(governedDependencyLinkMock).toHaveBeenCalledTimes(1);
    expect(calls.addSessionBlocker).not.toHaveBeenCalled();
    expect(calls.checkPermissionOrPropose).not.toHaveBeenCalled();
    expect(calls.createLink).not.toHaveBeenCalled();
  });

  it("applies a same-owner edge through addSessionBlocker (from = blocked, to = blocker), governed and stamped with the BLOCKED session's own workspace, never raw createLink", async () => {
    const res = await postLinks(buildTestApp(), {
      workspaceId: CONSUMER_WS,
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_OTHER_SESSION,
      linkType: "blocked_by",
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      status: "created",
      link: null,
      blockedBy: { inserted: 1 },
    });
    const calls = await writeCalls();
    // Governance is judged in SESSION_WS (the blocked session's own
    // workspace), NOT CONSUMER_WS (the request-stamped workspace) — so a
    // filed proposal's workspaceId always matches the edge it would create.
    expect(calls.checkPermissionOrPropose).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: SESSION_WS })
    );
    // `addSessionBlocker` derives the edge's workspace itself; the caller
    // never passes one.
    expect(calls.addSessionBlocker).toHaveBeenCalledWith({
      sessionId: MY_SESSION,
      blockerSessionId: MY_OTHER_SESSION,
      userId: USER_ID,
    });
    expect(calls.createLink).not.toHaveBeenCalled();
  });

  it("carries a PR release (`metadata.releaseOn`) to the session door and the governed data, in its one spelling", async () => {
    const res = await postLinks(buildTestApp(), {
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_OTHER_SESSION,
      linkType: "blocked_by",
      metadata: { releaseOn: "pr:Synap-core/Backend#12" },
    });

    expect(res.status).toBe(200);
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: { releaseOn: "pr:synap-core/backend#12" },
        }),
      })
    );
    expect(calls.addSessionBlocker).toHaveBeenCalledWith({
      sessionId: MY_SESSION,
      blockerSessionId: MY_OTHER_SESSION,
      userId: USER_ID,
      releaseOn: "pr:synap-core/backend#12",
    });
  });

  it("refuses a PR release that differs from an existing link's with 409 and its reason, before governance (the floor is asked with the PR)", async () => {
    const { validateSessionBlocker } =
      await import("../../../services/focus-sessions/session-blocked-by.js");
    vi.mocked(validateSessionBlocker).mockResolvedValueOnce({
      ok: false,
      reason: "release_differs",
    });
    const res = await postLinks(buildTestApp(), {
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_OTHER_SESSION,
      linkType: "blocked_by",
      metadata: { releaseOn: "pr:Synap-core/backend#13" },
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: expect.stringContaining("already waits on that session"),
    });
    expect(vi.mocked(validateSessionBlocker)).toHaveBeenCalledWith(
      expect.objectContaining({ releaseOn: "pr:synap-core/backend#13" })
    );
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).not.toHaveBeenCalled();
    expect(calls.addSessionBlocker).not.toHaveBeenCalled();
  });

  it.each([
    [{ releaseOn: "backend#12" }],
    [{ releaseOn: "pr:Synap-core/backend#0" }],
    [{ releaseOn: "main:Synap-core/backend" }],
    [{ releaseOn: "pr:Synap-core/backend#12", note: "x" }],
    [{ note: "x" }],
  ])(
    "refuses a malformed PR release, or any other metadata, with 400 before governance: %j",
    async (metadata) => {
      const res = await postLinks(buildTestApp(), {
        fromType: "session",
        fromId: MY_SESSION,
        toType: "session",
        toId: MY_OTHER_SESSION,
        linkType: "blocked_by",
        metadata,
      });

      expect(res.status).toBe(400);
      const calls = await writeCalls();
      expect(calls.checkPermissionOrPropose).not.toHaveBeenCalled();
      expect(calls.addSessionBlocker).not.toHaveBeenCalled();
    }
  );

  it("reports an already-existing edge with inserted: 0", async () => {
    existingEdges.add(`${MY_SESSION}::${MY_OTHER_SESSION}`);

    const res = await postLinks(buildTestApp(), {
      workspaceId: CONSUMER_WS,
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_OTHER_SESSION,
      linkType: "blocked_by",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "created",
      link: null,
      blockedBy: { inserted: 0 },
    });
  });

  it("refuses metadata sent with blocked_by, before governance, writing nothing", async () => {
    const res = await postLinks(buildTestApp(), {
      workspaceId: CONSUMER_WS,
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_OTHER_SESSION,
      linkType: "blocked_by",
      metadata: { note: "should be refused" },
    });

    expect(res.status).toBe(400);
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).not.toHaveBeenCalled();
    expect(calls.addSessionBlocker).not.toHaveBeenCalled();
    expect(calls.createLink).not.toHaveBeenCalled();
  });

  it("refuses metadata sent with spawned_from (a forged lane target, W7), before governance, writing nothing", async () => {
    for (const metadata of [{ forOutput: "pr" }, { suspended: "x" }, {}]) {
      const res = await postLinks(buildTestApp(), {
        workspaceId: CONSUMER_WS,
        fromType: "session",
        fromId: MY_SESSION,
        toType: "session",
        toId: MY_OTHER_SESSION,
        linkType: "spawned_from",
        metadata,
      });

      expect(res.status, JSON.stringify(metadata)).toBe(400);
      expect(await res.json()).toMatchObject({
        error: expect.stringContaining("spawned_from links do not support"),
      });
    }
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).not.toHaveBeenCalled();
    expect(calls.addSessionBlocker).not.toHaveBeenCalled();
    expect(calls.createLink).not.toHaveBeenCalled();
  });

  it("governs an agent-attributed blocked_by with userId = the human and agentUserId = the agent, never the agent as userId", async () => {
    const AGENT_USER_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    const res = await postLinks(buildTestApp(), {
      workspaceId: CONSUMER_WS,
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_OTHER_SESSION,
      linkType: "blocked_by",
      agentUserId: AGENT_USER_ID,
    });

    expect(res.status).toBe(200);
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        agentUserId: AGENT_USER_ID,
      })
    );
    // The producer's ownership floor must ALSO stay on the human, not the agent.
    expect(calls.addSessionBlocker).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID })
    );
  });

  it("falls back to the key's bound agentUserId when the body omits it, mirroring runs.ts", async () => {
    const KEY_AGENT_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("/*", async (c, next) => {
      c.set("userId", USER_ID);
      c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
      c.set("agentUserId", KEY_AGENT_ID);
      await next();
    });
    registerLinksRoutes(app);

    const res = await postLinks(app, {
      workspaceId: CONSUMER_WS,
      fromType: "session",
      fromId: MY_SESSION,
      toType: "session",
      toId: MY_OTHER_SESSION,
      linkType: "blocked_by",
      // agentUserId deliberately absent from the body.
    });

    expect(res.status).toBe(200);
    const calls = await writeCalls();
    expect(calls.checkPermissionOrPropose).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        agentUserId: KEY_AGENT_ID,
      })
    );
  });

  it("floors on the authenticated principal, not a caller-supplied userId", async () => {
    const res = await postLinks(buildTestApp(), {
      userId: "victim-user",
      fromType: "session",
      fromId: VICTIM_SESSION,
      toType: "session",
      toId: MY_SESSION,
      linkType: "blocked_by",
    });

    // resolveActingContext binds USER_ID; the body's userId must not reach the floor.
    expect(res.status).toBe(404);
    const calls = await writeCalls();
    expect(calls.addSessionBlocker).not.toHaveBeenCalled();
  });
});

describe("POST /links — project --uses--> workspace", () => {
  const PROJECT = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    vi.clearAllMocks();
    workspaceRowsById.clear();
    membershipByWsId.clear();
    visibleProjectIds.clear();
    workspaceRowsById.set(CONSUMER_WS, { id: CONSUMER_WS });
    membershipByWsId.set(CONSUMER_WS, { role: "editor" });
    resolveActingContextMock.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      workspaceId: CONSUMER_WS,
      role: "editor",
    });
  });

  const usesBody = {
    workspaceId: CONSUMER_WS,
    fromType: "project",
    fromId: PROJECT,
    toType: "workspace",
    toId: CONSUMER_WS,
    linkType: "uses",
  };

  it("404s a project the caller cannot see, before governance", async () => {
    const res = await postLinks(buildTestApp(), usesBody);
    expect(res.status).toBe(404);
    expect(checkPermissionOrPropose).not.toHaveBeenCalled();
  });

  it("forwards reasoning to the gate and returns the review link when it proposes", async () => {
    visibleProjectIds.add(PROJECT);
    vi.mocked(checkPermissionOrPropose).mockResolvedValueOnce({
      granted: false,
      proposalId: "prop-uses",
      reviewPath: "/open/prop-uses",
      reviewUrl: "https://pod.example/open/prop-uses",
    } as never);
    const res = await postLinks(buildTestApp(), {
      ...usesBody,
      reasoning: "Architech runs through Operations",
    });
    expect(await res.json()).toEqual({
      status: "proposed",
      proposalId: "prop-uses",
      reviewPath: "/open/prop-uses",
      reviewUrl: "https://pod.example/open/prop-uses",
    });
    expect(
      vi.mocked(checkPermissionOrPropose).mock.calls[0]?.[0]
    ).toMatchObject({
      reasoning: "Architech runs through Operations",
    });
  });

  // Rules out "a malformed purpose reads as a clear": only a string or null.
  it("refuses a non-string metadata.purpose with 400, before governance", async () => {
    visibleProjectIds.add(PROJECT);
    const res = await postLinks(buildTestApp(), {
      ...usesBody,
      metadata: { purpose: 42 },
    });
    expect(res.status).toBe(400);
    expect(checkPermissionOrPropose).not.toHaveBeenCalled();
  });

  it("files the gate under the caller's session, with the purpose", async () => {
    visibleProjectIds.add(PROJECT);
    vi.mocked(checkPermissionOrPropose).mockResolvedValueOnce({
      granted: false,
      proposalId: "prop-uses-2",
    } as never);
    const SESSION = "44444444-4444-4444-8444-444444444444";
    ownedSessionIds.add(SESSION);
    await postLinks(buildTestApp(), {
      ...usesBody,
      sessionId: SESSION,
      metadata: { purpose: "Win the first clients" },
    });
    expect(
      vi.mocked(checkPermissionOrPropose).mock.calls[0]?.[0]
    ).toMatchObject({
      sessionId: SESSION,
      data: { metadata: { purpose: "Win the first clients" } },
    });
  });

  // Rules out "the body's session wins": another user's session named in the
  // body is refused (a session that asks first must hold the write that names
  // it), and nothing reaches the gate.
  it("refuses another user's session named in the body, before the gate", async () => {
    visibleProjectIds.add(PROJECT);
    ownedSessionIds.clear();
    const res = await postLinks(buildTestApp(), {
      ...usesBody,
      sessionId: "55555555-5555-4555-8555-555555555555",
    });
    expect(res.status).toBe(403);
    expect(checkPermissionOrPropose).not.toHaveBeenCalled();
  });
});

describe("POST /links — the dependency door (cross-kind blocked_by, replaces)", () => {
  const AGENT = "99999999-9999-4999-8999-999999999999";
  const T1 = "aaaaaaaa-0000-4000-8000-000000000001";
  const T2 = "aaaaaaaa-0000-4000-8000-000000000002";
  beforeEach(() => {
    vi.clearAllMocks();
    resolveActingContextMock.mockResolvedValue({
      ok: true,
      userId: USER_ID,
      workspaceId: CONSUMER_WS,
      role: "editor",
    });
  });

  it("routes entity --blocked_by--> track to the dependency door as the AGENT, never the session producer or createLink", async () => {
    const { addSessionBlocker } =
      await import("../../../services/focus-sessions/session-blocked-by.js");
    const { createLink } =
      await import("../../../services/links/links-service.js");
    const res = await postLinks(buildTestApp(), {
      fromType: "entity",
      fromId: T1,
      toType: "track",
      toId: T2,
      linkType: "blocked_by",
      agentUserId: AGENT,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "created",
      dependency: { linkId: "dep-link-1", inserted: 1 },
    });
    expect(governedDependencyLinkMock).toHaveBeenCalledTimes(1);
    expect(governedDependencyLinkMock.mock.calls[0]![0]).toMatchObject({
      edge: {
        fromType: "entity",
        fromId: T1,
        toType: "track",
        toId: T2,
        linkType: "blocked_by",
      },
      userId: USER_ID,
      agentUserId: AGENT,
    });
    expect(vi.mocked(addSessionBlocker)).not.toHaveBeenCalled();
    expect(vi.mocked(createLink)).not.toHaveBeenCalled();
    // Governance is the door's — the handler must not gate twice.
    expect(vi.mocked(checkPermissionOrPropose)).not.toHaveBeenCalled();
  });

  it("replaces between two sessions also goes through the door; a proposal is returned as proposed", async () => {
    governedDependencyLinkMock.mockResolvedValueOnce({
      status: "proposed",
      proposalId: "prop-1",
    });
    const res = await postLinks(buildTestApp(), {
      fromType: "session",
      fromId: T1,
      toType: "session",
      toId: T2,
      linkType: "replaces",
    });
    expect(await res.json()).toMatchObject({
      status: "proposed",
      proposalId: "prop-1",
    });
    expect(governedDependencyLinkMock).toHaveBeenCalledTimes(1);
  });

  it("S6: an edge that already existed answers `exists`, never `created`", async () => {
    governedDependencyLinkMock.mockResolvedValueOnce({
      status: "exists",
      linkId: "dep-link-1",
      inserted: 0,
    });
    const res = await postLinks(buildTestApp(), {
      fromType: "entity",
      fromId: T1,
      toType: "track",
      toId: T2,
      linkType: "blocked_by",
    });
    expect(await res.json()).toMatchObject({
      status: "exists",
      dependency: { linkId: "dep-link-1", inserted: 0 },
    });
  });

  it("returns the door's refusal status verbatim", async () => {
    governedDependencyLinkMock.mockResolvedValueOnce({
      status: "refused",
      reason: "invalid_pair",
      httpStatus: 400,
      error: "blocked_by links connect two units of work",
    });
    const res = await postLinks(buildTestApp(), {
      fromType: "playbook",
      fromId: T1,
      toType: "entity",
      toId: T2,
      linkType: "blocked_by",
    });
    expect(res.status).toBe(400);
  });
});
