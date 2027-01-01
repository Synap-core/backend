/**
 * The needs-you read is shared per READER, through the REAL router on PGlite
 * (`signals.count` → `readAttention` → `attention-share.ts`):
 *
 *  - the same person asking twice computes once;
 *  - under a key grant (`runWithGrant`) and under a calling key
 *    (`runWithCallingKey`) the read computes its own: the request store's
 *    facts are in the key (`requestReadFacts`), and the Hub door's context
 *    names no agent, so they are what tells one key from another; a second
 *    call under that same grant or key then shares its answer (the answer
 *    was complete and kept, so the split row is not a failed read recomputed);
 *  - a read that must see its own run's writes (`freshAttention`, the KPI
 *    check) computes every time.
 *
 * The counted seam is the captures half (`listUnfinishedCaptures`): it runs
 * once per computation at the floor. The share is the module's one share,
 * swapped for one that keeps: under the test runner it keeps nothing, so the
 * other router suites still see their direct row writes.
 *
 * Negative controls: delete `grant: getRequestGrant(),` or
 * `apiKeyId: getRequestApiKeyId(),` from `requestReadFacts()` (signals.ts)
 * and the matching row goes red (the second reader is served the first's
 * answer); make `readAttention` call `computeAttention` directly and the
 * first row goes red (two computations).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** One per computation of the needs-you read at the floor. */
  captureReads: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema: { profiles: actual.profiles as never } }),
  };
});

vi.mock("../services/signals/attention-share.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../services/signals/attention-share.js")
    >();
  return {
    ...actual,
    attentionShare: actual.createAttentionShare({ keepMs: 60_000 }),
  };
});

vi.mock("../services/intake/capture-room.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listUnfinishedCaptures: async () => {
    h.captureReads += 1;
    return { captures: [], truncated: false };
  },
}));

vi.mock("../services/status/status-facts.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readOpenWorkUnits: async () => new Map(),
}));
vi.mock("../services/signals/access-requests.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listPendingIssuers: async () => ({ rows: [], truncated: false }),
  listPendingAppRequests: async () => ({ rows: [], truncated: false }),
  listPendingKeyRequests: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../services/signals/permission-sessions.js", () => ({
  listSessionsWaitingOnYouToRun: async () => ({
    sessions: [],
    truncated: false,
  }),
  listSessionsWaitingForPermission: async () => ({
    sessions: [],
    truncated: false,
  }),
}));
vi.mock("../services/signals/broken-connections.js", () => ({
  listBrokenConnections: async () => ({ rows: [], truncated: false }),
}));
// Guides an install left off: pinned by their own PGlite suite
// (`guides-left-off.pglite.test.ts`); none here.
vi.mock(
  "../services/capabilities/guides-left-off.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listGuidesOff: async () => [],
  })
);
vi.mock("../services/signals/landed-needs.js", () => ({
  listLandedNeedsPerson: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../services/signals/space-invites.js", () => ({
  listOpenSpaceInvites: async () => ({ rows: [], truncated: false }),
}));
vi.mock("../services/signals/convertible-goals.js", () => ({
  listConvertibleGoals: async () => ({
    rows: [],
    truncated: false,
    newestAt: null,
  }),
}));
vi.mock("../services/projects/project-needs-you.js", () => ({
  listSessionsAwaitingReview: async () => ({ sessions: [], truncated: false }),
}));

import type { PgTable } from "drizzle-orm/pg-core";
import {
  pgliteRecordRuleDdl,
  pgliteTableDdl,
} from "../__tests__/pglite-ddl.js";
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
  proposals,
  entities,
  profiles,
  entityFacets,
  proposalSnoozes,
  projects,
  events,
  chatTurns,
  automationRuns,
  automationStepRuns,
  playbookRuns,
  runWithCallingKey,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import { signalsRouter } from "./signals.js";
import { attentionShare } from "../services/signals/attention-share.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

const USER = "user-1";

/** A key that may do anything the person may: its reads equal the person's. */
const FULL_GRANT: KeyGrant = {
  scopes: [{ permissions: ["*"] }],
  clientId: null,
};

const caller = (extra: Record<string, unknown> = {}) =>
  signalsRouter.createCaller({
    db: null,
    authenticated: true,
    userId: USER,
    ...extra,
  } as never);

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
    proposals,
    entities,
    profiles,
    entityFacets,
    proposalSnoozes,
    projects,
    events,
    chatTurns,
    automationRuns,
    automationStepRuns,
    playbookRuns,
  ]) {
    await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
  }
  await h.client!.exec(pgliteRecordRuleDdl());
  await installEventProjections((s) => h.client!.exec(s));
  await h.client!.query(
    `insert into users (id, name, user_type) values ($1, 'Me', 'human')`,
    [USER]
  );
});

beforeEach(() => {
  attentionShare.dropUser(USER);
  h.captureReads = 0;
});

describe("the needs-you read is shared per reader, through signals.count", () => {
  it("the same person asking twice computes once, and both get the count", async () => {
    const first = await caller().count({});
    const second = await caller().count({});
    expect(h.captureReads).toBe(1);
    expect(second).toEqual(first);
  });

  it("under a key grant it computes its own; a second call under it shares", async () => {
    await caller().count({});
    expect(h.captureReads).toBe(1);
    await runWithGrant(FULL_GRANT, () => caller().count({}));
    expect(h.captureReads).toBe(2);
    await runWithGrant(FULL_GRANT, () => caller().count({}));
    expect(h.captureReads).toBe(2);
  });

  it("under a calling key it computes its own; a second call under it shares", async () => {
    await caller().count({});
    expect(h.captureReads).toBe(1);
    await runWithCallingKey("key-a", () => caller().count({}));
    expect(h.captureReads).toBe(2);
    await runWithCallingKey("key-a", () => caller().count({}));
    expect(h.captureReads).toBe(2);
    await runWithCallingKey("key-b", () => caller().count({}));
    expect(h.captureReads).toBe(3);
  });

  it("a read that must see its own run's writes computes every time", async () => {
    await caller({ freshAttention: true }).count({});
    await caller({ freshAttention: true }).count({});
    expect(h.captureReads).toBe(2);
  });
});
