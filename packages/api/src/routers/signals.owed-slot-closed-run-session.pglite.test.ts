/**
 * A human-owned decision slot on a CLOSED, playbook-origin (`kind: run`),
 * NULL-workspace, project-filed session — the exact shape the founder reported
 * as "I can't find this" (session efb6f3c5, 2026-09-27) — driven through the
 * REAL `signals.list` / `signals.count` procedures on PGlite.
 *
 * Why this shape, field by field (each is a lens something could drop it on):
 *  - status `closed`   — the reaper closed the run; the slot is still owed.
 *                        Seeded closed directly: a close
 *                        through the door retires a decision ask with no ask
 *                        (`retirementForClose`, `session_ended`), so this pins
 *                        the read, not what the close leaves.
 *  - origin `playbook` — derives `kind: run`, which every `kind: 'work'`
 *                        session list excludes.
 *  - workspace NULL    — a pod-personal session; a workspace-string lens
 *                        (`workspace_id = X`) never matches it.
 *  - project set       — the project lens must still reach it.
 *  - `ref.url`         — an external artifact; the row must still address the
 *                        SESSION (where the answer verbs are), never the URL.
 *  - a `session.needs_you` notification — folds into the slot row, so the
 *                        decision is one row, not zero and not two.
 *
 * The pod's read was already correct for this shape; the defect was on the
 * browser's Home (it listed sessions, not slots — see `home-model.ts`
 * `homeOwedSlotRows`). This pins that the pod keeps delivering the row every
 * surface now renders, and that the row NAMES the decision.
 *
 * Stubbed, as in `signals.needs-you-session-pointer.pglite.test.ts`:
 * `proposals.groups` (proposal half not under test) and the project review
 * count (project scope only, returns 0).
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

vi.mock("../notifications/subject-access.js", () => ({
  // Who may open what it is about: `notices-follow-their-reader`.
  withholdUnreadable: async (_userId: string, rows: unknown[]) => rows,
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
      },
    }),
  };
});

vi.mock("./proposals.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./proposals.js")>()),
  proposalsRouter: {
    createCaller: () => ({
      groups: async () => ({ groups: [], distinct: 0, scanTruncated: false }),
    }),
  },
}));

// The access-request halves (pod admins): pinned by their own PGlite suite
// (`access-requests.pglite.test.ts`); empty here, as for a member.
vi.mock("../services/signals/access-requests.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listPendingIssuers: async () => ({ rows: [], truncated: false }),
  listPendingAppRequests: async () => ({ rows: [], truncated: false }),
  listPendingKeyRequests: async () => ({ rows: [], truncated: false }),
}));
// The broken-connection half: pinned by its own PGlite suite
// (`broken-connections.pglite.test.ts`); none here.
// The sessions waiting on a permission (D-R1): pinned by their own suites
// (`needs-you-folds.tripwire.test.ts`, `permission-sessions.pglite.test.ts`);
// none here (this file creates no session_runners table).
vi.mock("../services/signals/permission-sessions.js", () => ({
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
// What recent approvals landed that needs the person: pinned by its own
// PGlite suite (`landed-needs.pglite.test.ts`); none here.
vi.mock("../services/signals/landed-needs.js", () => ({
  listLandedNeedsPerson: async () => ({ rows: [], truncated: false }),
}));
// The viewer's open space invites: pinned by their own PGlite suite
// (`space-invites.pglite.test.ts`); none here.
vi.mock("../services/signals/space-invites.js", () => ({
  listOpenSpaceInvites: async () => ({ rows: [], truncated: false }),
}));
// The "Make them goals" card's read: pinned by its own PGlite suite
// (`signals.convertible-goals.pglite.test.ts`); none here.
vi.mock("../services/signals/convertible-goals.js", () => ({
  listConvertibleGoals: async () => ({
    rows: [],
    truncated: false,
    newestAt: null,
  }),
}));
vi.mock("../services/projects/project-needs-you.js", () => ({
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
  db,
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
import { signalsRouter } from "./signals.js";

const USER = "user-1";
const PROJECT = randomUUID();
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

const LABEL =
  "Validate round-2 plan: 9 decisions (enforcement, identity, cap, asking you, playbook offer, live updates, shared sessions, @ai principal, connector blocker)";

/** The founder's slot, verbatim in shape (the pod's `synap_get_session`). */
const FOUNDER_SLOT = {
  ref: {
    url: "https://claude.ai/code/artifact/9ed62a26-8fd8-4414-a61a-7d4a0da27a1f",
  },
  why: "Each decision has options + a recommendation in the recap doc; tick or rewrite them.",
  kind: "decision",
  label: LABEL,
  owner: "human",
  status: "pending",
  // Fresh: an owed ask 7+ days old leaves the headline for Review later
  // (founder, 2026-10-26), which this test is not about.
  owedSince: new Date(Date.now() - 3_600_000).toISOString(),
  blockedReason: "decision",
};

async function seedFounderSession(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, origin, playbook_id, template_id, goal, title, status, current_stage, expected_outputs, agent_ids, metadata, criteria, created_at, updated_at, started_at, closed_at)
     values ($1, $2, null, $3, 'playbook', $4, $7, 'Agents live in sessions', 'Agents live in sessions + shell polish', 'closed', 'finishing', $5::jsonb, $6, '{}'::jsonb, '[]'::jsonb, now(), now(), now(), now())`,
    [
      id,
      USER,
      PROJECT,
      randomUUID(),
      JSON.stringify([
        { kind: "code", label: "Session page polish", status: "done" },
        FOUNDER_SLOT,
      ]),
      [],
      randomUUID(),
    ]
  );
  // The handoff announcement the one producer writes for this slot.
  await q(
    `insert into notifications (id, user_id, type, category, priority, title, body, source_type, source_id, actions, status, created_at)
     values ($1, $2, 'session.needs_you', 'ai', 'high', 'Needs you', '', 'session', $3, '[]'::jsonb, 'unread', now())`,
    [randomUUID(), USER, id]
  );
  return id;
}

const caller = () =>
  signalsRouter.createCaller({
    db,
    authenticated: true,
    userId: USER,
  } as never);

describe("signals: an owed decision on a closed, run-kind, null-workspace, project session", () => {
  beforeAll(async () => {
    // The session READ floor (`sessionReadableWhere`, roster branch) reads the
    // membership tables — the notification containers are resolved through it.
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
      // The needs-you rule's facts (agent evidence, proposal waits).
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
  });
  beforeEach(async () => {
    await h.client!.exec(
      "delete from focus_sessions; delete from notifications; delete from messages;"
    );
  });

  it("the pod-wide needs-you list carries it as ONE row that names the decision and addresses the session", async () => {
    const s = await seedFounderSession();
    const { signals } = await caller().list({ lens: "needs-you" });

    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      kind: "owed-slot",
      title: LABEL,
      blockedReason: "decision",
      slotKind: "decision",
      // The session, where the answer verbs live — not the external doc.
      target: { kind: "session", id: s },
    });
  });

  // The session is CLOSED: under the needs-you rule (decision E1) its owed
  // decision sits in the Stopped fold — still listed and counted, never
  // dropped, but out of the headline.
  it("the Synap project's needs-you list and badge carry it too (project lens, no workspace), in Stopped", async () => {
    const s = await seedFounderSession();
    const { signals } = await caller().list({
      lens: "needs-you",
      projectId: PROJECT,
    });
    expect(
      signals.map((x) => [x.kind, x.title, x.target?.id, x.needsYouClass])
    ).toEqual([["owed-slot", LABEL, s, "stopped"]]);

    const c = await caller().count({ projectId: PROJECT });
    expect(c.blocked).toBe(0);
    expect(c.folds.stopped).toBe(1);
  });

  it("the pod-wide count states it once (the handoff notification folds into the slot), in Stopped", async () => {
    await seedFounderSession();
    const c = await caller().count({});
    expect(c.blocked).toBe(0);
    expect(c.folds.stopped).toBe(1);
    expect(c.needsYou).toBe(0);
  });
});
