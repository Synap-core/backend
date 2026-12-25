/**
 * `work.owed_to_person` through the REAL needs-you door on PGlite: the
 * metric's own server context (`readOwnerNeedsYou`: `{db, authenticated,
 * userId, workspaceId: null}`, no request grant) driven through the real
 * `signals.needsYou` (`readAttention`, `rosterReadFor`, the owed half
 * `listNeedsYouOwed`, `countNeedsYou`) and the real owner resolver
 * (`resolvePodOwnerUserId`). If the hand-built context lacked what the read
 * needs, `needsYou` would throw or count nothing here.
 *
 * Stubbed, as in `routers/signals.needs-you-session-pointer.pglite.test.ts`
 * (same harness, same reasons; each has its own PGlite suite): the proposal
 * clusters (`proposals.groups`), the access-request, permission,
 * broken-connection, guides-left-off, landed-need, space-invite and convertible-goal halves,
 * and the project review counts. So this pins the OWED half and the door's
 * plumbing, not every half of needs-you.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { installEventProjections } from "@synap/database/testing/event-projections";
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
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        // The kind door of the derived decision rows (`profileSlugRows`).
        profiles: actual.profiles as never,
        focusSessions: actual.focusSessions as never,
        notifications: actual.notifications as never,
        messages: actual.messages as never,
        // The owner resolver and the pod-admin check read these.
        workspaces: actual.workspaces as never,
        workspaceMembers: actual.workspaceMembers as never,
      },
    }),
  };
});

vi.mock("../../../../../routers/proposals.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  proposalsRouter: {
    createCaller: () => ({
      groups: async () => ({ groups: [], distinct: 0, scanTruncated: false }),
    }),
  },
}));
vi.mock("../../../../signals/access-requests.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listPendingIssuers: async () => ({ rows: [], truncated: false }),
  listPendingAppRequests: async () => ({ rows: [], truncated: false }),
  listPendingKeyRequests: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../../../../signals/permission-sessions.js", () => ({
  // 0497: the population read the router calls (terminal waits + nobody runs).
  listSessionsWaitingOnYouToRun: async () => ({
    sessions: [],
    truncated: false,
  }),
  listSessionsWaitingForPermission: async () => ({
    sessions: [],
    truncated: false,
  }),
}));
vi.mock("../../../../signals/broken-connections.js", () => ({
  listBrokenConnections: async () => ({ rows: [], truncated: false }),
}));
vi.mock(
  "../../../../capabilities/guides-left-off.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listGuidesOff: async () => [],
  })
);
vi.mock("../../../../signals/landed-needs.js", () => ({
  listLandedNeedsPerson: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../../../../signals/space-invites.js", () => ({
  listOpenSpaceInvites: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../../../../signals/convertible-goals.js", () => ({
  listConvertibleGoals: async () => ({
    rows: [],
    truncated: false,
    newestAt: null,
  }),
}));
vi.mock("../../../../projects/project-needs-you.js", () => ({
  countProjectSessionsAwaitingReview: async () => ({
    review: 0,
    truncated: false,
  }),
  listProjectSessionsAwaitingReview: async () => ({
    sessions: [],
    truncated: false,
  }),
  listSessionsAwaitingReview: async () => ({
    sessions: [],
    truncated: false,
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  notifications,
  messages,
  channels,
  channelMembers,
  users,
  workspaces,
  workspaceMembers,
  apiKeys,
  accessRequests,
  podMembers,
  projectMembers,
  chatTurns,
  events,
  playbookRuns,
  proposals,
  entities,
  profiles,
  entityFacets,
} from "@synap/database";
import { owedToPersonMetric, readOwnerNeedsYou } from "../owed-to-person.js";

const OWNER = "owner-1";
const OTHER = "member-2";
const DAY = 86_400_000;
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${c.name === "created_at" || c.name === "timestamp" ? " default now()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A live session whose person owes one answer, owed for `days` days. */
async function owedSession(userId: string, days: number): Promise<string> {
  const id = randomUUID();
  const slot = {
    kind: "document",
    label: "Stripe key",
    status: "pending",
    owner: "human",
    owedSince: new Date(Date.now() - days * DAY).toISOString(),
    why: "the live restricted key",
  };
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', 'active', $3::jsonb, $4, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [id, userId, JSON.stringify([slot]), []]
  );
  return id;
}

beforeAll(async () => {
  for (const t of [
    focusSessions,
    notifications,
    messages,
    channels,
    channelMembers,
    users,
    workspaces,
    workspaceMembers,
    apiKeys,
    accessRequests,
    podMembers,
    projectMembers,
    chatTurns,
    events,
    playbookRuns,
    proposals,
    // An agent's proposed decisions (derived needs-you rows, read
    // through the kind door: `proposed-decisions.ts`).
    entities,
    profiles,
    entityFacets,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  // The needs-you clock reads the agent clock's projection (0550): its
  // table and triggers, from the migrations, as on a pod.
  await installEventProjections((s) => h.client!.exec(s));
  // The pod-admin space and its owner: what `resolvePodOwnerUserId` reads.
  const podAdmin = randomUUID();
  await q(
    "insert into workspaces (id, owner_id, name, system_slug) values ($1, $2, 'Pod admin', 'pod-admin')",
    [podAdmin, OWNER]
  );
  await q(
    "insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')",
    [randomUUID(), podAdmin, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from focus_sessions; delete from notifications; delete from messages;"
  );
});

describe("work.owed_to_person through the real signals.needsYou", () => {
  it("counts what the owner owes and how long the oldest has waited", async () => {
    await owedSession(OWNER, 3);
    await owedSession(OWNER, 1);
    // Another person's owed answer is not the owner's.
    await owedSession(OTHER, 2);

    const read = await readOwnerNeedsYou(OWNER);
    expect(read.count).toBe(2);
    expect(read.truncated).toBe(false);
    const ageDays = (Date.now() - read.oldestAt!.getTime()) / DAY;
    expect(ageDays).toBeGreaterThan(2.9);
    expect(ageDays).toBeLessThan(3.1);
  });

  it("is the metric's reading for the pod owner the resolver finds", async () => {
    await owedSession(OWNER, 3);
    const v = await owedToPersonMetric.read({ now: new Date() });
    expect(v.value).toBe(1);
    expect(v.breakdown).toEqual({ count: 1, oldestDays: 3 });
    expect(v.mark).toBe("neutral");
  });

  it("reads 0, not null, when nothing waits on the owner", async () => {
    await owedSession(OTHER, 2);
    const v = await owedToPersonMetric.read({ now: new Date() });
    expect(v.value).toBe(0);
    expect(v.breakdown).toEqual({ count: 0, oldestDays: 0 });
  });
});
