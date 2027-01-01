/**
 * THE QUESTION DOORS TAKE `resolvesWhen` (plan b4e8769a A7, PR2), on PGlite.
 *
 * Real: the one check every door runs (`vetAskResolvesWhen`: shape, clock,
 * whose, already happened, with THE birth judgement `untilMetNow` of
 * @synap/jobs), the door's stamp (`stampAskLife`) written through THE slot
 * door (`updateExpectedOutputsLocked`, which binds the Wait), and the block
 * door (`blockExpectedOutput`), which `post_message` kind `question` and the
 * tRPC / Hub block routes call.
 *
 * Stubbed, as in `question-waits.pglite.test.ts`: the queue, the room line,
 * the request's title; and the block door's after-commit tail (the push, the
 * `slot_asked` row, the guidance), which is not what this suite checks.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  notified: 0,
}));

vi.mock("../needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    readPodAiAvailability: async () => ({
      availability: undefined,
      sync: null,
    }),
    EventRepository: class {
      async append() {
        return {};
      }
    },
  };
});

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getBoss: () => ({ send: async () => "job" }),
    dispatchLifecycleTransition: vi.fn(async () => true),
    registerReactor: vi.fn(),
  };
});

vi.mock("../../object-graph/graph-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  proposalNeighborNames: async (rows: Array<{ id: string }>) =>
    new Map(rows.map((r) => [r.id, "Publish the March post"])),
}));

vi.mock("../notify-needs-you.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifySessionNeedsYou: async () => {
    h.notified += 1;
    return true;
  },
}));
vi.mock("../slot-asked-event.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweSlotsAsked: async () => [],
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  events,
  focusSessions,
  eventOutbox,
  lifecycleTransitionOutbox,
  projectTracks,
  projects,
  proposals,
  users,
} from "@synap/database/schema";
import type { ExpectedOutput } from "@synap/playbooks";
import { isOwedByYouIn } from "@synap-core/types/units";
import { updateExpectedOutputsLocked } from "../delegate-output.js";
import {
  vetAskResolvesWhen,
  vetSlotListResolvesWhen,
} from "../ask-resolves-when.js";
import { stampAskLife } from "../update-session.js";
import { blockExpectedOutput } from "../block-output.js";
import { pgliteRecordRuleDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0499 = readFileSync(
  join(HERE, "../../../../../database/migrations/0499_waits.sql"),
  "utf8"
);
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      type.startsWith("timestamp") && c.hasDefault ? " default now()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const USER = "u1";
const OTHER = "u2";
const AGENT_ID = "a1";
const AGENT = { kind: "agent" as const, userId: USER, agentUserId: AGENT_ID };
const KEY = "validate";
const QUESTION = "Validate the March post?";
const CONFIRM = { mode: "confirm" as const, prompt: QUESTION };

const askWaitsOf = async (sessionId: string) =>
  (
    await q<{ until_ref: string; state: string }>(
      `select until_ref, state from waits where origin = 'ask' and subject_id like $1`,
      [`${sessionId}/%`]
    )
  ).rows;
const slotsOf = async (sessionId: string) =>
  (
    await q<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.expected_outputs;
const slotOf = async (sessionId: string) =>
  (await slotsOf(sessionId)).find((o) => o.key === KEY)!;

/** A session of `owner`'s, with one declared slot the agent owes. */
async function session(owner = USER): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id, expected_outputs, updated_at)
     values ($1, $2, 'g', 'active', $3, $4::jsonb, now())`,
    [
      id,
      owner,
      randomUUID(),
      JSON.stringify([{ key: KEY, label: QUESTION, kind: "decision" }]),
    ]
  );
  return id;
}

async function proposal(sessionId: string, status = "pending") {
  const id = randomUUID();
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, session_id, created_at, updated_at, reviewed_at)
     values ($1, 'entity', 'e1', 'create', '{"actsWithAccountOf":null}'::jsonb, $2, $3, now(), now(), $4)`,
    [
      id,
      status,
      sessionId,
      status === "pending" ? null : "2026-12-13T13:02:00Z",
    ]
  );
  return id;
}

/** The question as an ask door files it: handed to the person, plus its stamp. */
async function fileQuestion(
  sessionId: string,
  stamp: Parameters<typeof stampAskLife>[1]
) {
  const ok = await updateExpectedOutputsLocked(
    sessionId,
    (current) =>
      stampAskLife(
        current.map((o) =>
          o.key === KEY
            ? {
                ...o,
                owner: "human",
                blockedReason: "decision",
                ask: CONFIRM,
                owedSince: new Date().toISOString(),
              }
            : o
        ) as ExpectedOutput[],
        stamp
      ),
    { actor: AGENT }
  );
  expect(ok).toBe(true);
}

beforeAll(async () => {
  for (const t of [
    events,
    focusSessions,
    lifecycleTransitionOutbox,
    // The outbox a Wait change owes its fact into (`WAIT_FACT_DOOR`).
    eventOutbox,
    projects,
    projectTracks,
    proposals,
    users,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  await h.client!.exec(pgliteRecordRuleDdl());
  await h.client!.exec(M0499);
  await q(
    `insert into users (id, email, locale, timezone) values ($1, 'p@example.com', 'en', 'Europe/Paris'), ($2, 'o@example.com', 'en', null)`,
    [USER, OTHER]
  );
}, 120_000);

beforeEach(() => {
  h.notified = 0;
});

describe("the one check every question door runs (vetAskResolvesWhen)", () => {
  it("a pending request of the person's: filed with it, nothing derived", async () => {
    const s = await session();
    const p = await proposal(s);
    const life = await vetAskResolvesWhen({
      ownerId: USER,
      slot: { label: QUESTION, ask: CONFIRM },
      resolvesWhen: { moves: `proposal:${p}` },
      derive: true,
    });
    expect(life).toEqual({
      status: "ok",
      resolvesWhen: { moves: `proposal:${p}` },
      derived: false,
    });
  });

  it("already approved: NOT ASKED, with its receipt and a plain line (no id)", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    const life = await vetAskResolvesWhen({
      ownerId: USER,
      slot: { label: QUESTION, ask: CONFIRM },
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect(life.status).toBe("already");
    if (life.status !== "already") return;
    expect(life.resolvedBy).toMatchObject({
      ref: `proposal:${p}`,
      to: "approved",
      at: "2026-12-13T13:02:00.000Z",
    });
    expect(life.line).toMatch(/^Not asked: /);
    expect(life.line).toContain("“Publish the March post” was approved");
    expect(life.line).not.toContain(p);
  });

  it("another person's request is refused (resolves_when_not_yours)", async () => {
    const theirs = await session(OTHER);
    const p = await proposal(theirs);
    const life = await vetAskResolvesWhen({
      ownerId: USER,
      slot: { label: QUESTION, ask: CONFIRM },
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect(life.status).toBe("refused");
    if (life.status === "refused") {
      expect(life.reason).toContain("resolves_when_not_yours");
      expect(life.reason).toContain("NOTHING WAS FILED");
    }
  });

  it("another person's session is refused too", async () => {
    const theirs = await session(OTHER);
    const life = await vetAskResolvesWhen({
      ownerId: USER,
      slot: { label: QUESTION, ask: CONFIRM },
      resolvesWhen: { moves: `focus_session:${theirs}`, to: "done" },
    });
    expect(life.status).toBe("refused");
  });

  it("a date already past, or a shape the grammar does not read, is refused", async () => {
    const past = await vetAskResolvesWhen({
      ownerId: USER,
      slot: { label: QUESTION, ask: CONFIRM },
      resolvesWhen: { moves: "date:2020-01-01T00:00:00Z" },
    });
    expect(past.status).toBe("refused");
    const bad = await vetAskResolvesWhen({
      ownerId: USER,
      slot: { label: QUESTION, ask: CONFIRM },
      resolvesWhen: { moves: "nonsense:1" },
    });
    expect(bad.status).toBe("refused");
  });

  it("derived: a confirm whose ref is ONE of the person's requests waits on it, and says so", async () => {
    const s = await session();
    const p = await proposal(s);
    const life = await vetAskResolvesWhen({
      ownerId: USER,
      slot: {
        label: QUESTION,
        ask: CONFIRM,
        ref: { url: `https://pod.example.com/open/${p}` },
      },
      derive: true,
    });
    expect(life).toEqual({
      status: "ok",
      resolvesWhen: { moves: `proposal:${p}` },
      derived: true,
    });
  });

  it("never derived from lookedAt (review a)", async () => {
    const s = await session();
    const p = await proposal(s);
    expect(
      await vetAskResolvesWhen({
        ownerId: USER,
        slot: {
          label: QUESTION,
          ask: { ...CONFIRM, lookedAt: [{ kind: "entity", id: p }] },
        },
        derive: true,
      })
    ).toEqual({ status: "none" });
  });

  it("never derived from a pull request: 'deploy PR #1885?' is not answered by its merge (review b)", async () => {
    expect(
      await vetAskResolvesWhen({
        ownerId: USER,
        slot: {
          label: "Deploy PR #1885 to prod?",
          ask: { mode: "confirm", prompt: "Deploy PR #1885 to prod?" },
          ref: { url: "https://github.com/Synap-core/backend/pull/1885" },
        },
        derive: true,
      })
    ).toEqual({ status: "none" });
  });

  it("never derived on stakes 'commitment' (review c)", async () => {
    const s = await session();
    const p = await proposal(s);
    expect(
      await vetAskResolvesWhen({
        ownerId: USER,
        slot: {
          label: QUESTION,
          ask: { ...CONFIRM, stakes: "commitment" },
          ref: { url: `https://pod.example.com/open/${p}` },
        },
        derive: true,
      })
    ).toEqual({ status: "none" });
  });

  it("a DERIVED fact already decided never retires the question: filed as it is, with a warning (review d)", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    const life = await vetAskResolvesWhen({
      ownerId: USER,
      slot: {
        label: QUESTION,
        ask: CONFIRM,
        ref: { url: `https://pod.example.com/open/${p}` },
      },
      derive: true,
    });
    expect(life.status).toBe("none");
    if (life.status !== "none") return;
    expect(life.warning).toMatch(/already decided/);
    expect(life.warning).toMatch(/is this still needed\?/);
    expect(life.warning).not.toContain(p);
  });

  it("resolvesWhen: null is an explicit none: nothing derived (review e)", async () => {
    const s = await session();
    const p = await proposal(s);
    expect(
      await vetAskResolvesWhen({
        ownerId: USER,
        slot: {
          label: QUESTION,
          ask: CONFIRM,
          ref: { url: `https://pod.example.com/open/${p}` },
        },
        resolvesWhen: null,
        derive: true,
      })
    ).toEqual({ status: "none" });
  });

  it("nothing derived from another person's request, nor without `derive`", async () => {
    const theirs = await session(OTHER);
    const p = await proposal(theirs);
    expect(
      await vetAskResolvesWhen({
        ownerId: USER,
        slot: {
          label: QUESTION,
          ask: CONFIRM,
          ref: { url: `https://pod.example.com/open/${p}` },
        },
        derive: true,
      })
    ).toEqual({ status: "none" });
    const s = await session();
    const mine = await proposal(s);
    expect(
      await vetAskResolvesWhen({
        ownerId: USER,
        slot: {
          label: QUESTION,
          ask: CONFIRM,
          ref: { url: `https://pod.example.com/open/${mine}` },
        },
      })
    ).toEqual({ status: "none" });
  });
});

describe("the slot-list door (update_session): what it says back (review e, g)", () => {
  const asked = (extra: Partial<ExpectedOutput> = {}): ExpectedOutput =>
    ({
      key: KEY,
      label: QUESTION,
      kind: "decision",
      owner: "human",
      blockedReason: "decision",
      ask: CONFIRM,
      ...extra,
    }) as ExpectedOutput;

  it("an explicit resolvesWhen already decided: NOT ASKED, raised as a top-level warning", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    const r = await vetSlotListResolvesWhen({
      ownerId: USER,
      stored: await slotsOf(s),
      incoming: [asked({ resolvesWhen: { moves: `proposal:${p}` } })],
    });
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.askLife).toHaveLength(1);
    expect(r.askLife[0]!.resolvedBy).toBeDefined();
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/Not asked: /);
  });

  it("a derived one already decided: stamps nothing, warns", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    const r = await vetSlotListResolvesWhen({
      ownerId: USER,
      stored: await slotsOf(s),
      incoming: [asked({ ref: { url: `https://pod.example.com/open/${p}` } })],
    });
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.askLife).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/already decided/);
  });

  it("null: nothing derived, nothing stamped, the field never reaches the merge", async () => {
    const s = await session();
    const p = await proposal(s);
    const r = await vetSlotListResolvesWhen({
      ownerId: USER,
      stored: await slotsOf(s),
      incoming: [
        asked({
          ref: { url: `https://pod.example.com/open/${p}` },
          resolvesWhen: null,
        } as never),
      ],
    });
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.askLife).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect("resolvesWhen" in r.incoming[0]!).toBe(false);
  });
});

describe("the door's stamp (stampAskLife), through the slot door", () => {
  it("a question filed with its resolvesWhen gets its Wait in the same write", async () => {
    const s = await session();
    const p = await proposal(s);
    await fileQuestion(s, [
      { label: QUESTION, resolvesWhen: { moves: `proposal:${p}` } },
    ]);
    const slot = await slotOf(s);
    expect(slot.resolvesWhen).toEqual({ moves: `proposal:${p}` });
    expect(isOwedByYouIn(slot, await slotsOf(s))).toBe(true);
    expect(await askWaitsOf(s)).toEqual([
      { until_ref: `proposal:${p}`, state: "waiting" },
    ]);
  });

  it("NOT ASKED: stored retired 'resolved' with its receipt, never owed, no Wait", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    const resolvedBy = {
      ref: `proposal:${p}`,
      eventId: null,
      at: "2026-12-13T13:02:00.000Z",
      to: "approved",
    };
    await fileQuestion(s, [
      {
        label: QUESTION,
        resolvesWhen: { moves: `proposal:${p}` },
        resolvedBy,
      },
    ]);
    const slot = await slotOf(s);
    expect(slot).toMatchObject({
      retiredReason: "resolved",
      resolvedBy,
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect(slot.answer).toBeUndefined();
    expect(isOwedByYouIn(slot, await slotsOf(s))).toBe(false);
    expect(await askWaitsOf(s)).toEqual([]);
  });

  it("never onto a slot that is no longer an open question", () => {
    const answered = {
      key: KEY,
      label: QUESTION,
      kind: "decision",
      owner: "human",
      answer: {
        text: "yes",
        messageId: null,
        answeredBy: USER,
        answeredAt: "2026-12-13T12:00:00Z",
      },
    } as ExpectedOutput;
    const agents = { key: "b", label: "Draft", kind: "document" };
    const out = stampAskLife(
      [answered, agents as ExpectedOutput],
      [
        { label: QUESTION, resolvesWhen: { moves: "date:2027-01-01" } },
        { label: "draft", resolvesWhen: { moves: "date:2027-01-01" } },
      ]
    );
    expect(out[0]).toBe(answered);
    expect(out[1]).toBe(agents);
  });
});

describe("the block door (post_message question, tRPC / Hub block)", () => {
  it("an agent's hand-over with a resolvesWhen: stamped, its Wait born, said back", async () => {
    const s = await session();
    const p = await proposal(s);
    const r = await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      why: "The post goes out on your yes.",
      unblocks: "the March post",
      ask: { ...CONFIRM, yes: { recommended: true } },
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect(r).toMatchObject({
      status: "blocked",
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect("derived" in r && r.derived).toBeFalsy();
    expect((await slotOf(s)).resolvesWhen).toEqual({ moves: `proposal:${p}` });
    expect(await askWaitsOf(s)).toEqual([
      { until_ref: `proposal:${p}`, state: "waiting" },
    ]);
    // A ROUTINE question on a machine fact is filed PARKED (A4 check 3):
    // owed, its Wait born, but no card and no push.
    expect((await slotOf(s)).parkedAt).toBeTruthy();
    expect(
      "warnings" in r && r.warnings?.some((w) => /filed parked/.test(w))
    ).toBe(true);
    expect(h.notified).toBe(0);
  });

  it("CONTROL: a commitment on the same fact is not parked: the person is told", async () => {
    const s = await session();
    const p = await proposal(s);
    const before = h.notified;
    await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      why: "The post goes out on your yes.",
      unblocks: "the March post",
      ask: { ...CONFIRM, stakes: "commitment", yes: { recommended: true } },
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect((await slotOf(s)).parkedAt).toBeUndefined();
    expect(h.notified - before).toBe(1);
  });

  it("already happened: NOT ASKED, nothing handed over, no push", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    const before = await slotOf(s);
    const r = await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      unblocks: "the March post",
      ask: { ...CONFIRM, yes: { recommended: true } },
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect(r.status).toBe("not_asked");
    if (r.status === "not_asked") expect(r.reason).toMatch(/^Not asked: /);
    expect(await slotOf(s)).toEqual(before);
    expect(await askWaitsOf(s)).toEqual([]);
    expect(h.notified).toBe(0);
  });

  it("derived on an agent's confirm whose ref is a pod link to ONE request, said back", async () => {
    const s = await session();
    const p = await proposal(s);
    const r = await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      unblocks: "the March post",
      ref: { url: `https://pod.example.com/open/${p}` },
      ask: { ...CONFIRM, yes: { recommended: true } },
    });
    expect(r.status).toBe("blocked");
    if (r.status !== "blocked") return;
    expect(r.resolvesWhen).toEqual({ moves: `proposal:${p}` });
    expect(r.derived).toMatch(/resolvesWhen was not given/);
    expect((await slotOf(s)).resolvesWhen).toEqual({ moves: `proposal:${p}` });
  });

  it("derived, its request already decided: handed over all the same, nothing retired, a warning (review d)", async () => {
    const s = await session();
    const p = await proposal(s, "approved");
    const r = await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      unblocks: "the March post",
      ref: { url: `https://pod.example.com/open/${p}` },
      ask: { ...CONFIRM, yes: { recommended: true } },
    });
    expect(r.status).toBe("blocked");
    if (r.status !== "blocked") return;
    expect(r.resolvesWhen).toBeUndefined();
    expect(r.warnings?.some((w) => /already decided/.test(w))).toBe(true);
    const slot = await slotOf(s);
    expect(slot.owner).toBe("human");
    expect(slot.retiredAt).toBeUndefined();
    expect(slot.resolvesWhen).toBeUndefined();
    expect(isOwedByYouIn(slot, await slotsOf(s))).toBe(true);
    // Only its lapse Wait (A6, on its own answer): nothing closes it on an event.
    expect(await askWaitsOf(s)).toEqual([
      { until_ref: `answer:${s}/${KEY}`, state: "waiting" },
    ]);
    expect(h.notified).toBe(1);
  });

  it("resolvesWhen: null on an agent's confirm naming ONE request: nothing derived (review e)", async () => {
    const s = await session();
    const p = await proposal(s);
    const r = await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      unblocks: "the March post",
      ref: { url: `https://pod.example.com/open/${p}` },
      ask: { ...CONFIRM, yes: { recommended: true } },
      resolvesWhen: null,
    });
    expect(r.status).toBe("blocked");
    expect((await slotOf(s)).resolvesWhen).toBeUndefined();
    // Only its lapse Wait (A6, on its own answer): nothing closes it on an event.
    expect(await askWaitsOf(s)).toEqual([
      { until_ref: `answer:${s}/${KEY}`, state: "waiting" },
    ]);
  });

  it("a system producer (askCause) never gets one derived", async () => {
    const s = await session();
    const p = await proposal(s);
    const r = await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      ref: { url: `https://pod.example.com/open/${p}` },
      ask: {
        ...CONFIRM,
        yes: { recommended: true },
      },
      askCause: { kind: "run" } as never,
    });
    expect(r.status).toBe("blocked");
    expect((await slotOf(s)).resolvesWhen).toBeUndefined();
    // Only its lapse Wait (A6, on its own answer): nothing closes it on an event.
    expect(await askWaitsOf(s)).toEqual([
      { until_ref: `answer:${s}/${KEY}`, state: "waiting" },
    ]);
  });

  it("a refusal (another person's request) files nothing", async () => {
    const s = await session();
    const theirs = await session(OTHER);
    const p = await proposal(theirs);
    const before = await slotOf(s);
    const r = await blockExpectedOutput({
      sessionId: s,
      userId: USER,
      agentUserId: AGENT_ID,
      expectedLabel: KEY,
      blockedReason: "decision",
      unblocks: "the March post",
      resolvesWhen: { moves: `proposal:${p}` },
    });
    expect(r.status).toBe("ask_refused");
    expect(await slotOf(s)).toEqual(before);
  });
});
