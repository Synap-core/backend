/**
 * Hub `GET /attention/lens-page` for a key bounded by a grant (a pod app's
 * token, the Today table's "Moved since you left"): ONE fetch of THE lens
 * page, narrowed to what the grant reads, `withheld` naming what it did not.
 *
 * Driven through the REAL hub auth door (W1 fence + identity remap +
 * `runWithGrant`), the REAL route and the REAL page read
 * (`signals.list({ lens: "page" })`) on PGlite. Stubbed: the key lookup, the
 * guest check, and the review half (replaced by a read through the REAL
 * session floor, as the needs-you suite does).
 *
 * Fixtures: spaces A and B each with a running session (Happening), a decided
 * proposal (Happened), a pending proposal, an unread notification and a data
 * event; an OLD decision in A (10 days ago); another person's session in A.
 *
 * Rows rule out:
 *  - the fence refusing a session reader pinned to a space, or admitting a
 *    key with no `session.read`;
 *  - a key pinned to A reading ANY row of B or the other person's session, in
 *    any class (Happening, Happened, Needs you, Proposed), or the person's
 *    notifications, or the data events (floored on the person only);
 *    NEGATIVE CONTROLS (run with the fix reverted, see the PR): the decided
 *    proposal of B returns when `proposalFloor` drops the grant clause, and
 *    B's notification + event return when `withheld` is not applied;
 *  - `since=` no longer bounding Happened;
 *  - REGRESSION: a full-access key reads what it read before (both spaces,
 *    notifications, events), `withheld` absent.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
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
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));
vi.mock("../../../services/projects/project-needs-you.js", async () => {
  const database = await import("@synap/database");
  const { sessionReadableWhere } =
    await import("../../../access/session-visibility.js");
  return {
    listSessionsAwaitingReview: async (q: {
      userId: string;
      workspaceId?: string | null;
    }) => {
      const fs = database.focusSessions;
      const rows = await (database.db as typeof database.db)
        .select({ id: fs.id, workspaceId: fs.workspaceId, title: fs.title })
        .from(fs)
        .where(
          database.and(
            // THE session floor: the owner, AND the request's grant.
            sessionReadableWhere({ userId: q.userId }),
            database.drizzleSql`${fs.metadata}->>'awaitingReview' = 'true'`,
            ...(typeof q.workspaceId === "string"
              ? [database.eq(fs.workspaceId, q.workspaceId)]
              : [])
          )
        );
      return {
        sessions: rows.map((r) => ({
          id: r.id,
          title: r.title ?? null,
          goal: null,
          updatedAt: new Date(),
          workspaceId: r.workspaceId ?? null,
          projectId: null,
          trackId: null,
        })),
        truncated: false,
      };
    },
  };
});

// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerIntentSurfacesRoutes } from "./intent-surfaces.js";

import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID(); // the person the app's key acts for
const OTHER = randomUUID(); // another person on the pod
const AGENT = randomUUID(); // the key's principal, linked to OWNER
const WS_A = randomUUID();
const WS_B = randomUUID();
const RUN_A = randomUUID(); // a running session of A
const RUN_B = randomUUID();
const RUN_OTHER = randomUUID(); // another person's running session in A
const OLD_A = randomUUID(); // a session of A that closed 10 days ago
const DECIDED_A = randomUUID(); // a proposal of A the person decided
const DECIDED_B = randomUUID();
const PENDING_A = randomUUID();
const PENDING_B = randomUUID();
const NOTE_A = "Heads up in space A";
const NOTE_B = "Heads up in space B";
const EVENT_A = "Event note A";
const EVENT_B = "Event note B";

/** Keys by bearer: each one's grant is a real `grants` row. */
const KEYS = {
  noSession: {
    id: randomUUID(),
    permissions: ["proposal.read"],
    workspaceIds: [WS_A] as string[] | null,
  },
  appA: {
    id: randomUUID(),
    permissions: ["session.read"],
    workspaceIds: [WS_A] as string[] | null,
  },
  appAProposals: {
    id: randomUUID(),
    permissions: ["session.read", "proposal.read"],
    workspaceIds: [WS_A] as string[] | null,
  },
  full: { id: randomUUID(), permissions: ["*"], workspaceIds: null },
} as const;
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(o: {
  id: string;
  ws: string;
  user?: string;
  status?: string;
  closedDaysAgo?: number;
}) {
  const at = `now() - interval '${o.closedDaysAgo ?? 0} days'`;
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, origin, expected_outputs, metadata, criteria, created_at, started_at, updated_at, closed_at)
     values ($1,$2,$3,'Work','Work','${o.status ?? "active"}','human','[]'::jsonb,'{}'::jsonb,'[]'::jsonb,${at},${at},${at},${
       o.status === "closed" ? at : "null"
     })`,
    [o.id, o.user ?? OWNER, o.ws]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  await q(
    `insert into users (id, name, email, user_type) values ($1,'Me','owner@example.test','human'), ($2,'Other','other@example.test','human')`,
    [OWNER, OTHER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@example.test','agent',$2)`,
    [AGENT, OWNER]
  );
  for (const [ws, name] of [
    [WS_A, "Space A"],
    [WS_B, "Space B"],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await session({ id: RUN_A, ws: WS_A });
  await session({ id: RUN_B, ws: WS_B });
  await session({ id: RUN_OTHER, ws: WS_A, user: OTHER });
  await session({ id: OLD_A, ws: WS_A, status: "closed", closedDaysAgo: 10 });
  for (const [id, ws, daysAgo] of [
    [DECIDED_A, WS_A, 0],
    [DECIDED_B, WS_B, 0],
  ] as const)
    await q(
      `insert into proposals (id, created_by, workspace_id, proposal_type, target_type, target_id, data, status, reviewed_by, reviewed_at, created_at, updated_at)
       values ($1,$2,$3,'create','entity',null,$4::jsonb,'approved',$2,now() - interval '${daysAgo} days',now() - interval '${daysAgo} days',now())`,
      [id, OWNER, ws, JSON.stringify({ profileSlug: "note" })]
    );
  // Two shapes, so the two spaces' pending proposals never fold into one.
  await q(
    `insert into proposals (id, created_by, workspace_id, proposal_type, target_type, target_id, data, status, created_at, updated_at)
     values ($1,$2,$3,'update','entity',gen_random_uuid(),'{}'::jsonb,'pending',now(),now())`,
    [PENDING_A, OWNER, WS_A]
  );
  await q(
    `insert into proposals (id, created_by, workspace_id, proposal_type, target_type, target_id, data, status, created_at, updated_at)
     values ($1,$2,$3,'create','entity',null,$4::jsonb,'pending',now(),now())`,
    [PENDING_B, OWNER, WS_B, JSON.stringify({ profileSlug: "note" })]
  );
  for (const [ws, title] of [
    [WS_A, NOTE_A],
    [WS_B, NOTE_B],
  ])
    await q(
      `insert into notifications (id, user_id, workspace_id, type, category, title, status, created_at, source_type, source_id) values (gen_random_uuid(),$1,$2,'inbox.priority_item','inbox',$3,'unread',now(),'entity',gen_random_uuid()::text)`,
      [OWNER, ws, title]
    );
  for (const [ws, name] of [
    [WS_A, EVENT_A],
    [WS_B, EVENT_B],
  ])
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, user_id, workspace_id, data, source)
       values (gen_random_uuid(), now(), 'entity.create.completed', gen_random_uuid()::text, 'entity', $1, $2, $3::jsonb, 'api')`,
      [OWNER, ws, JSON.stringify({ title: name, profileSlug: "note" })]
    );
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        AGENT,
        OWNER,
        `{${k.permissions.join(",")}}`,
        k.workspaceIds ? `{${k.workspaceIds.join(",")}}` : null,
      ]
    );
  }
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const name = bearer.replace(/^synap_/, "") as KeyName;
    return {
      status: "valid",
      record: {
        id: KEYS[name].id,
        userId: AGENT,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerIntentSurfacesRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

async function lensPage(key: KeyName, query = "") {
  const res = await app().request(`/api/hub/attention/lens-page${query}`, {
    headers: { authorization: `Bearer synap_${key}` },
  });
  const body = (await res.json()) as {
    page?: Record<string, { rows: unknown[] }> & { withheld?: string[] };
    withheld?: string[];
    code?: string;
  };
  return { status: res.status, body, text: JSON.stringify(body) };
}

const IN_B_OR_PRIVATE = () => [RUN_B, RUN_OTHER, DECIDED_B, PENDING_B];

describe("GET /attention/lens-page — a key bounded by a grant", () => {
  it("a key without session.read is refused by the fence", async () => {
    const { status, body } = await lensPage("noSession");
    expect(status, JSON.stringify(body)).toBe(403);
    expect(body.code).toBe("GRANT_PERMISSION_MISSING");
  });

  it("a key pinned to space A reads A's page, never B's, the other person's, or the person's notifications and events", async () => {
    const { status, text } = await lensPage("appA");
    expect(status, text).toBe(200);
    // Non-vacuity: A's rows arrive (Happening, Happened's ledger).
    expect(text).toContain(RUN_A);
    // No `proposal.read`: not even A's own decided proposal (the grant clause).
    expect(text).not.toContain(DECIDED_A);
    for (const id of IN_B_OR_PRIVATE()) expect(text).not.toContain(id);
    for (const t of [NOTE_A, NOTE_B, EVENT_A, EVENT_B])
      expect(text).not.toContain(t);
  });

  it("names what it did not read, never an empty class", async () => {
    const { body } = await lensPage("appA");
    const withheld = JSON.stringify(body);
    for (const half of ["notifications", "captures", "events", "proposals"])
      expect(withheld).toContain(`"${half}"`);
  });

  it("naming space B gives that key nothing of B", async () => {
    const { status, text } = await lensPage("appA", `?workspaceId=${WS_B}`);
    expect(status, text).toBe(200);
    for (const id of IN_B_OR_PRIVATE()) expect(text).not.toContain(id);
  });

  it("a proposal reader of A reads A's pending and decided proposals, never B's", async () => {
    const { status, text } = await lensPage("appAProposals");
    expect(status, text).toBe(200);
    expect(text).toContain(PENDING_A);
    expect(text).toContain(DECIDED_A);
    for (const id of IN_B_OR_PRIVATE()) expect(text).not.toContain(id);
  });

  it("classes without the needs-you ones keeps the fence: each token's other classes and banner equal its whole read's", async () => {
    const health = "Storage health in space A";
    await q(
      `insert into notifications (id, user_id, workspace_id, type, category, title, status, created_at, source_type, source_id) values (gen_random_uuid(),$1,$2,'pod.resource_warning','system',$3,'unread',now(),'system',null)`,
      [OWNER, WS_A, health]
    );
    for (const key of ["appA", "full"] as const) {
      const whole = await lensPage(key);
      const skip = await lensPage(key, "?classes=happening,produced,happened");
      expect(skip.status, skip.text).toBe(200);
      const page = skip.body.page as Record<string, unknown>;
      const before = whole.body.page as Record<string, unknown>;
      for (const c of ["blocking", "proposed"])
        expect(page[c]).toMatchObject({ rows: [], total: 0, notAsked: true });
      // Not asked changes nothing else: Happened (its ledger lists pending
      // proposals on either path), Produced, the banner and `withheld`.
      for (const c of ["happened", "produced", "status", "statusUnreadable"])
        expect(page[c], `${key} ${c}`).toEqual(before[c]);
      expect(page.withheld).toEqual(before.withheld);
      expect(skip.text).toContain(RUN_A);
      // Non-vacuity: the banner carries the health row for the key that may
      // read notifications, and for no other.
      if (key === "full") expect(JSON.stringify(page.status)).toContain(health);
      else expect(page.status).toBeNull();
    }
  });

  it("since= still bounds Happened", async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString();
    const month = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const recent = await lensPage(
      "appAProposals",
      `?since=${encodeURIComponent(day)}`
    );
    expect(recent.status, recent.text).toBe(200);
    expect(recent.text).toContain(DECIDED_A);
    expect(recent.text).not.toContain(OLD_A);
    const wide = await lensPage(
      "appAProposals",
      `?since=${encodeURIComponent(month)}`
    );
    expect(wide.text).toContain(OLD_A);
    for (const id of IN_B_OR_PRIVATE()) expect(wide.text).not.toContain(id);
  });

  it("REGRESSION: a full-access key reads both spaces, the notifications and events, nothing withheld", async () => {
    const { status, body, text } = await lensPage("full");
    expect(status, text).toBe(200);
    expect(JSON.stringify(body)).not.toContain('"withheld"');
    for (const id of [RUN_A, RUN_B, DECIDED_A, DECIDED_B, PENDING_A, PENDING_B])
      expect(text).toContain(id);
    for (const t of [NOTE_A, NOTE_B]) expect(text).toContain(t);
  });
});
