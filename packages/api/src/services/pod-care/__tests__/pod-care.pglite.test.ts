/**
 * Pod care (decision 9c39c3b4, slice one) on PGlite through the real pieces:
 * `runPodCare` (ONE card for the pod OWNER per disk alert, kept current,
 * never twinned; the watcher that runs the picked fix one host action at a
 * time and ends done or failed) and `applyPodCareAnswer` (runs nothing unless
 * the owner tapped it themselves).
 *
 * The host is a fake of the action door's contract (`clean-request.ts`): one
 * request at a time (`busy` otherwise), and one result file keyed by the
 * request id. The answer door's own suites own the tap; here the stored
 * answer is written as that door writes it, and the reactor re-reads it.
 *
 * Rows that rule out a wrong rule: an admin's, another member's, an agent's
 * and a relayed answer (each would run a host action under a looser check);
 * a host that refused (a "done" here would be a lie); a disk whose Docker
 * space may be another mount (a day count there would be invented).
 */

import { pgliteWaitsDdl } from "../../../__tests__/pglite-ddl.js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  createdSessions: [] as Array<Record<string, unknown>>,
  notified: [] as Array<{ recipientUserId?: string; newlyOwed: number }>,
}));

vi.mock("../../focus-sessions/needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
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
// The session door's own suites own what a start does; here: WHOSE card
// session is opened, and that it is opened once.
vi.mock("../../focus-sessions/create-session.js", () => ({
  createFocusSession: async (p: Record<string, unknown>) => {
    h.createdSessions.push(p);
    const id = randomUUID();
    await h.client!.query(
      `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
       values ($1, $2, $3, $4, 'active', '[]'::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
      [id, p.userId, p.goal, p.title]
    );
    return { status: "created", session: { id } };
  },
}));
// The needs-you producer's own suite owns the push; here: who is told, and
// only a NEW card counts as news (the REAL `newlyOwedSlots`).
vi.mock("../../focus-sessions/notify-needs-you.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../focus-sessions/notify-needs-you.js")
    >();
  return {
    ...actual,
    notifySessionNeedsYou: async (p: {
      recipientUserId?: string;
      reason: { kind: string; before?: unknown; after?: unknown };
    }) => {
      h.notified.push({
        recipientUserId: p.recipientUserId,
        newlyOwed:
          p.reason.kind === "slots"
            ? actual.newlyOwedSlots(
                p.reason.before as never,
                p.reason.after as never
              ).length
            : 0,
      });
      return true;
    },
  };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import {
  focusSessions,
  lifecycleTransitionOutbox,
  users,
} from "@synap/database/schema";
import type {
  CleanRequest,
  HostActionRefusal,
  HostActionsStatus,
} from "../../pod-health/clean-request.js";
import {
  applyPodCareAnswer,
  POD_CARE_NOTICE_KIND,
  POD_CARE_RUN_KIND,
  POD_CARE_SLOT_KIND,
  runPodCare,
  type PodCareDeps,
} from "../index.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : c.name === "metadata"
            ? ` default '{}'::jsonb`
            : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const ADMIN = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();
const GB = 1e9;
const T0 = Date.parse("2026-12-07T10:00:00.000Z");

type Slot = Record<string, any>;

/** The tick's read: one disk `data`, Docker merged into it unless `separate`. */
function readAt(
  level: "ok" | "warning" | "critical",
  o: { separate?: boolean } = {}
) {
  return {
    evaluation: {
      level,
      hostState: "fresh",
      hostSampledAt: null,
      state: {
        version: 1,
        hostSampledAt: null,
        evaluatedAt: null,
        metrics: {
          "disk:data": {
            level,
            since: null,
            overWarn: 3,
            overCritical: 0,
            notified: null,
            value: 88,
          },
        },
        diskHistory: {},
      },
      readings: [
        {
          key: "disk:data",
          kind: "disk",
          label: "data",
          value: 88,
          unit: "percent",
          mark: level,
          since: null,
          alerting: true,
          detail: {
            availBytes: 20 * GB,
            daysLeft: level === "critical" ? 5 : 20,
            growthBytesPerDay: GB,
          },
        },
      ],
      reclaimable: {
        buildCacheBytes: 6 * GB,
        imagesReclaimableBytes: 4 * GB,
        sampledAt: null,
      },
    },
    host: {
      read: "ok",
      resources: o.separate
        ? { disks: [{ label: "data" }, { label: "docker" }], mergedLabels: [] }
        : { disks: [{ label: "data" }], mergedLabels: ["docker"] },
    },
  } as never;
}

/** The host action door's contract: one request at a time, one result. */
function fakeHost(owner = OWNER) {
  const host = {
    clock: T0,
    owner,
    pending: null as CleanRequest | null,
    last: { read: "absent" } as HostActionsStatus["last"],
    requests: [] as CleanRequest[],
    refuse: null as HostActionRefusal | null,
    finish(
      status: "done" | "refused" | "failed",
      freedBytes: number | null,
      detail: string | null = null
    ) {
      const r = host.pending!;
      host.pending = null;
      host.last = {
        read: "ok",
        result: {
          id: r.id,
          action: r.action,
          status,
          detail,
          freedBytes,
          finishedAt: new Date(host.clock).toISOString(),
        },
      };
    },
  };
  const deps: PodCareDeps = {
    now: () => new Date(host.clock),
    owner: async () => host.owner,
    request: async ({ action, requestedBy }) => {
      if (host.refuse) return { ok: false, reason: host.refuse };
      if (host.pending) return { ok: false, reason: "busy" };
      const request: CleanRequest = {
        id: randomUUID(),
        action,
        requestedBy,
        requestedAt: new Date(host.clock).toISOString(),
      };
      host.pending = request;
      host.requests.push(request);
      return { ok: true, request };
    },
    readHost: async () => ({ pending: host.pending, last: host.last }),
    readStorage: async () => null,
  };
  return { host, deps };
}

const sessionsOf = async (userId: string) =>
  (
    await q<{ id: string; expected_outputs: Slot[] }>(
      `select id, expected_outputs from focus_sessions where user_id = $1`,
      [userId]
    )
  ).rows;
const slotsOf = async (owner = OWNER) =>
  (await sessionsOf(owner)).flatMap((s) => s.expected_outputs);
const openCards = async (owner = OWNER) =>
  (await slotsOf(owner)).filter(
    (o) =>
      o.kind === POD_CARE_SLOT_KIND &&
      o.owner === "human" &&
      !o.answer &&
      !o.retiredAt
  );
const runOutputs = async () =>
  (await slotsOf()).filter((o) => o.kind === POD_CARE_RUN_KIND);

/** Writes the answer as the answer door stores it (hand-back included). */
async function answer(
  label: string,
  value: Record<string, unknown>,
  by: string,
  extra: Record<string, unknown> = {},
  sessionOwner = OWNER
) {
  const [s] = await sessionsOf(sessionOwner);
  const outs = s!.expected_outputs.map((o) =>
    o.label === label
      ? {
          ...o,
          owner: "agent",
          ask: null,
          answer: {
            text: "answered",
            messageId: null,
            answeredBy: by,
            answeredAt: new Date().toISOString(),
            value,
            askSnapshot: {
              mode: "choose",
              options: o.ask.options,
              chosenKey: null,
              recommendedKey: null,
              followedRecommendation: null,
            },
            ...extra,
          },
        }
      : o
  );
  await q(
    `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
    [s!.id, JSON.stringify(outs)]
  );
  return s!.id;
}
const pickRecommended = (card: Slot) => {
  const o = card.ask.options[0];
  return { type: "chip", chip: { label: o.label, value: o.value } };
};

beforeAll(async () => {
  for (const t of [lifecycleTransitionOutbox, focusSessions, users])
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  // A question's slot write binds its Wait (A6): `waits` and `events`.
  await h.client!.exec(pgliteWaitsDdl());
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from focus_sessions; delete from users;`);
  for (const [id, type] of [
    [OWNER, "human"],
    [ADMIN, "human"],
    [MEMBER, "human"],
    [AGENT, "agent"],
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, 'u', $3)`,
      [id, `${id}@x`, type]
    );
  h.createdSessions.length = 0;
  h.notified.length = 0;
});

describe("one card, for the owner, never twinned", () => {
  it("files ONE card on the owner's session; a second tick files no second card; only the owner is told", async () => {
    const { deps } = fakeHost();
    await runPodCare(readAt("warning"), deps);
    await runPodCare(readAt("warning"), deps);
    expect(h.createdSessions).toEqual([
      expect.objectContaining({ userId: OWNER }),
    ]);
    expect(await sessionsOf(ADMIN)).toEqual([]);
    const cards = await openCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.ask).toMatchObject({
      mode: "choose",
      stakes: "commitment",
      presentation: "recommendation",
      allowOther: false,
    });
    expect(cards[0]!.ask.options[0]).toMatchObject({
      value: "free-docker-cache-and-images",
      recommended: true,
    });
    expect(h.notified.filter((n) => n.newlyOwed > 0)).toEqual([
      { recipientUserId: OWNER, newlyOwed: 1 },
    ]);
  });

  it("a level change keeps the SAME card current", async () => {
    const { deps } = fakeHost();
    await runPodCare(readAt("warning"), deps);
    await runPodCare(readAt("critical"), deps);
    const cards = await openCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.why).toMatch(/about 5 days/);
  });

  it("the alert clearing withdraws the open card", async () => {
    const { deps } = fakeHost();
    await runPodCare(readAt("warning"), deps);
    await runPodCare(readAt("ok"), deps);
    expect(await openCards()).toEqual([]);
  });

  it("promises days only when Docker's space is the alerting disk", async () => {
    const { deps } = fakeHost();
    await runPodCare(readAt("warning", { separate: true }), deps);
    const [card] = await openCards();
    expect(card!.ask.options[0].description).toBe(
      "Frees about 10 GB. How many days that buys is unknown: it may be another disk."
    );
  });
});

describe("only the owner's own tap runs anything", () => {
  for (const [who, by, extra, owner] of [
    ["an admin", ADMIN, {}, OWNER],
    ["another member", MEMBER, {}, OWNER],
    ["an agent", AGENT, {}, OWNER],
    [
      "an agent's relay the owner never tapped",
      OWNER,
      { via: "relayed", relayedBy: AGENT },
      OWNER,
    ],
  ] as const) {
    it(`${who}: nothing runs`, async () => {
      const { host, deps } = fakeHost();
      await runPodCare(readAt("warning"), deps);
      const [card] = await openCards();
      const sessionId = await answer(
        card!.label,
        pickRecommended(card!),
        by,
        extra
      );
      host.owner = owner;
      const out = await applyPodCareAnswer(
        { sessionId, expectedLabel: card!.label },
        deps
      );
      expect(out.ran).toBe(false);
      expect(host.requests).toEqual([]);
      expect(await runOutputs()).toEqual([]);
    });
  }
});

describe("an agent's tap runs nothing, even where it is resolved as owner", () => {
  it("the person floor holds on its own (an agent never holds a seat)", async () => {
    const { host, deps } = fakeHost(AGENT);
    await runPodCare(readAt("warning"), deps);
    const [card] = await openCards(AGENT);
    const sessionId = await answer(
      card!.label,
      pickRecommended(card!),
      AGENT,
      {},
      AGENT
    );
    expect(
      await applyPodCareAnswer({ sessionId, expectedLabel: card!.label }, deps)
    ).toEqual({ ran: false, reason: "agent" });
    expect(host.requests).toEqual([]);
  });
});

describe("the owner's pick runs, one host action at a time", () => {
  it("step two is asked only once the host answered step one; done says what the host freed", async () => {
    const { host, deps } = fakeHost();
    await runPodCare(readAt("warning"), deps);
    const [card] = await openCards();
    const sessionId = await answer(card!.label, pickRecommended(card!), OWNER);
    const out = await applyPodCareAnswer(
      { sessionId, expectedLabel: card!.label },
      deps
    );
    expect(out).toMatchObject({
      ran: true,
      remedy: "free-docker-cache-and-images",
    });
    // The reactor fired twice (a redelivery): applied once.
    expect(
      await applyPodCareAnswer({ sessionId, expectedLabel: card!.label }, deps)
    ).toEqual({ ran: false, reason: "already_applied" });
    expect(host.requests.map((r) => r.action)).toEqual(["prune-build-cache"]);
    expect(host.requests[0]!.requestedBy).toBe(OWNER);

    host.clock += 2 * 60_000;
    await runPodCare(readAt("warning"), deps);
    expect(host.requests.map((r) => r.action)).toEqual(["prune-build-cache"]);
    expect((await runOutputs())[0]).toMatchObject({
      status: "pending",
      why: "Step 1 of 2: trimming the build cache.",
    });

    host.finish("done", 3 * GB);
    host.clock += 2 * 60_000;
    await runPodCare(readAt("warning"), deps);
    expect(host.requests.map((r) => r.action)).toEqual([
      "prune-build-cache",
      "prune-old-images",
    ]);

    host.finish("done", 2 * GB);
    host.clock += 2 * 60_000;
    await runPodCare(readAt("warning"), deps);
    const [run] = await runOutputs();
    expect(run).toMatchObject({
      label: "Freed 5.0 GB on the data disk",
      claimedDone: true,
      status: "pending",
    });
    // Settled at this level: no new card while the disk still warns.
    await runPodCare(readAt("warning"), deps);
    expect(await openCards()).toEqual([]);
    expect(host.requests).toHaveLength(2);
  });

  it("a refused step is a FAILED card with the host's words and Try again, never done", async () => {
    const { host, deps } = fakeHost();
    await runPodCare(readAt("warning"), deps);
    const [card] = await openCards();
    const sessionId = await answer(card!.label, pickRecommended(card!), OWNER);
    await applyPodCareAnswer({ sessionId, expectedLabel: card!.label }, deps);
    host.finish("refused", null, "docker daemon is not reachable");
    await runPodCare(readAt("warning"), deps);

    const [run] = await runOutputs();
    expect(run!.claimedDone).toBeUndefined();
    expect(run!.retiredAt).toBeTruthy();
    expect(host.requests).toHaveLength(1);
    const cards = await openCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.label).toBe("Try again: free room on the data disk");
    expect(cards[0]!.why).toBe(
      "The host refused trimming the build cache: docker daemon is not reachable"
    );
    // The next tick keeps the failure as said.
    await runPodCare(readAt("warning"), deps);
    expect((await openCards())[0]!.why).toMatch(
      /docker daemon is not reachable/
    );
  });

  it("a host door refusal on the first step files the failure; nothing runs", async () => {
    const { host, deps } = fakeHost();
    await runPodCare(readAt("warning"), deps);
    const [card] = await openCards();
    const sessionId = await answer(card!.label, pickRecommended(card!), OWNER);
    host.refuse = "not_ready";
    const out = await applyPodCareAnswer(
      { sessionId, expectedLabel: card!.label },
      deps
    );
    expect(out).toEqual({ ran: false, reason: "host_refused" });
    expect((await openCards())[0]!.why).toMatch(/\(not_ready\)/);
    expect(await runOutputs()).toEqual([]);
  });
});

describe("Not now asks again at the next level", () => {
  it("declined at warning: no card at warning, a card at critical, and again in a new episode", async () => {
    const { host, deps } = fakeHost();
    await runPodCare(readAt("warning"), deps);
    const [card] = await openCards();
    const sessionId = await answer(card!.label, { type: "declined" }, OWNER);
    expect(
      await applyPodCareAnswer({ sessionId, expectedLabel: card!.label }, deps)
    ).toEqual({ ran: false, reason: "not_now" });
    await runPodCare(readAt("warning"), deps);
    expect(await openCards()).toEqual([]);
    await runPodCare(readAt("critical"), deps);
    expect(await openCards()).toHaveLength(1);
    expect(host.requests).toEqual([]);

    const [again] = await openCards();
    await answer(again!.label, { type: "declined" }, OWNER);
    await applyPodCareAnswer({ sessionId, expectedLabel: again!.label }, deps);
    await runPodCare(readAt("ok"), deps);
    await runPodCare(readAt("warning"), deps);
    expect(await openCards()).toHaveLength(1);
  });
});

/**
 * A backup failure as the tick saw it, with NO fresh host sample (notices
 * never wait on the host's readings: a failed backup is the pod's own fact).
 */
function backupAt(
  level: "ok" | "warning" | "critical",
  status: "ok" | "stale" | "failed" | "never"
) {
  return {
    evaluation: {
      level,
      hostState: "absent",
      hostSampledAt: null,
      state: {
        version: 1,
        hostSampledAt: null,
        evaluatedAt: null,
        metrics: {
          backup: {
            level,
            since: null,
            overWarn: 0,
            overCritical: 0,
            notified: null,
            value: null,
          },
        },
        diskHistory: {},
      },
      readings: [
        {
          key: "backup",
          kind: "backup",
          value: null,
          unit: "ms",
          mark: level,
          since: null,
          alerting: true,
          detail: { status, lastSuccessAt: "2026-12-05T03:00:00.000Z" },
        },
      ],
      reclaimable: null,
    },
    host: { read: "absent" },
  } as never;
}

const openNotices = async () =>
  (await slotsOf()).filter(
    (o) =>
      o.kind === POD_CARE_NOTICE_KIND &&
      o.owner === "human" &&
      !o.answer &&
      !o.retiredAt
  );

describe("a failure the pod cannot fix becomes ONE notice card (findings e59b8323, b5cac3b8)", () => {
  it("a failed backup files one act card for the owner, with no host sample; a second tick files no twin", async () => {
    const { deps } = fakeHost();
    await runPodCare(backupAt("critical", "failed"), deps);
    await runPodCare(backupAt("critical", "failed"), deps);
    const cards = await openNotices();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      label: "Get your backups working again",
      blockedReason: "capability",
      ask: { mode: "act" },
    });
    expect(cards[0]!.why).toMatch(/failed\. Last good backup: 5 Dec/);
    expect(cards[0]!.ask.steps.join(" ")).toMatch(/synap backup/);
    expect(await sessionsOf(ADMIN)).toEqual([]);
    expect(h.notified.filter((n) => n.newlyOwed > 0)).toEqual([
      { recipientUserId: OWNER, newlyOwed: 1 },
    ]);
  });

  it("the backup working again retires the card by itself", async () => {
    const { deps } = fakeHost();
    await runPodCare(backupAt("critical", "failed"), deps);
    await runPodCare(backupAt("ok", "ok"), deps);
    expect(await openNotices()).toEqual([]);
    const retired = (await slotsOf()).filter(
      (o) => o.kind === POD_CARE_NOTICE_KIND && o.retiredAt
    );
    expect(retired).toHaveLength(1);
  });

  it("a pod with no backup configured (never) gets no card and no session", async () => {
    const { deps } = fakeHost();
    await runPodCare(backupAt("ok", "never"), deps);
    expect(await sessionsOf(OWNER)).toEqual([]);
  });

  it("a card answered while the failure goes on is settled: no new card each tick, one at a higher level", async () => {
    const { deps } = fakeHost();
    await runPodCare(backupAt("warning", "stale"), deps);
    const [card] = await openNotices();
    expect(card!.why).toMatch(/No backup has succeeded since 5 Dec/);
    const sessionId = await answer(card!.label, { type: "done" }, OWNER, {
      askSnapshot: { mode: "act" },
    });
    // Nothing runs on a notice's answer: the reactor does not match it.
    expect(
      await applyPodCareAnswer({ sessionId, expectedLabel: card!.label }, deps)
    ).toEqual({ ran: false, reason: "no_answer" });
    await runPodCare(backupAt("warning", "stale"), deps);
    await runPodCare(backupAt("warning", "stale"), deps);
    expect(await openNotices()).toEqual([]);
    await runPodCare(backupAt("critical", "failed"), deps);
    expect(await openNotices()).toHaveLength(1);
  });
});
