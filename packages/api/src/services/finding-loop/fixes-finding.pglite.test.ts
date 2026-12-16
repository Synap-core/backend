/**
 * Fixes-finding (founder decision a74280cf): a merged PR's `Fixes-finding:`
 * line moves the findings it names to fixed and puts the PR in their evidence.
 *
 * Real, against PGlite: the read that resolves a named id (full or a prefix,
 * by uuid range), its visibility floor (`ownerPrivateVisibleWhere`), and the
 * one-statement evidence append (once per PR url, under the cap). Stubbed:
 * THE status door (`moveStatus` has its own tests): here it records what it
 * was ASKED (the actor, the compare-and-set) and applies the move with the
 * same compare-and-set, so a replay reads what a real move left behind.
 *
 * Rows that rule out a wrong rule:
 *  - open and fixing move; won't fix and verified never move;
 *  - a merge into a feature branch moves nothing and writes nothing;
 *  - a replay moves nothing and appends nothing twice;
 *  - another person's pod-personal finding is not found, never moved;
 *  - a prefix two findings share moves neither;
 *  - a non-finding row under the named id is not a finding.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  moves: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../lifecycle/move-status.js", () => ({
  moveStatus: async (input: {
    entityId: string;
    to: string;
    expectedFrom?: string | null;
  }) => {
    h.moves.push(input as unknown as Record<string, unknown>);
    const { rows } = await h.client!.query<{ status: string | null }>(
      `update entities set status = $1, status_category = 'done'
         where id = $2 and status is not distinct from $3
       returning status`,
      [input.to, input.entityId, input.expectedFrom ?? null]
    );
    if (rows.length > 0) return { status: "moved", transition: {} };
    const { rows: now } = await h.client!.query<{ status: string | null }>(
      `select status from entities where id = $1`,
      [input.entityId]
    );
    return {
      status: "conflict",
      expectedFrom: input.expectedFrom ?? null,
      actual: now[0]?.status ?? null,
    };
  },
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  applyFixesFinding,
  fixesFindingEvidenceLine,
  uuidPrefixRange,
} from "./fixes-finding.js";
import type { PullRequestEvent } from "@synap-core/types";

const OWNER = randomUUID();
const STRANGER = randomUUID();

async function finding(p: {
  id?: string;
  status: string;
  category: string;
  owner?: string;
  type?: string;
  evidence?: string;
}): Promise<string> {
  const id = p.id ?? randomUUID();
  await h.client!.query(
    `insert into entities (id, user_id, type, title, status, status_category, properties)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      id,
      p.owner ?? OWNER,
      p.type ?? "finding",
      `Finding ${id.slice(0, 8)}`,
      p.status,
      p.category,
      JSON.stringify({
        status: p.status,
        ...(p.evidence !== undefined ? { evidence: p.evidence } : {}),
      }),
    ]
  );
  return id;
}

async function row(id: string) {
  const { rows } = await h.client!.query<{
    status: string;
    properties: Record<string, unknown>;
  }>(`select status, properties from entities where id = $1`, [id]);
  return rows[0]!;
}

function merged(body: string, over: Partial<PullRequestEvent> = {}) {
  return {
    repo: "Synap-core/backend",
    number: 2001,
    url: "https://github.com/Synap-core/backend/pull/2001",
    title: "fix: the thing",
    base: "main",
    intoDefault: true,
    body,
    ...over,
  } as PullRequestEvent;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

beforeEach(async () => {
  h.moves = [];
  await h.client!.exec(`delete from entities`);
});

describe("uuidPrefixRange", () => {
  it("covers exactly the ids that start with the prefix", () => {
    expect(uuidPrefixRange("c79d7be2")).toEqual({
      low: "c79d7be2-0000-0000-0000-000000000000",
      high: "c79d7be2-ffff-ffff-ffff-ffffffffffff",
    });
    expect(uuidPrefixRange("c79d7be2-d47f")).toEqual({
      low: "c79d7be2-d47f-0000-0000-000000000000",
      high: "c79d7be2-d47f-ffff-ffff-ffffffffffff",
    });
    expect(uuidPrefixRange("not-hex!")).toBeNull();
  });
});

describe("applyFixesFinding", () => {
  it("moves an open and a fixing finding to fixed, with the PR in their evidence", async () => {
    const a = await finding({ status: "open", category: "open" });
    const b = await finding({
      status: "fixing",
      category: "active",
      evidence: "seen in session 1",
    });
    const out = await applyFixesFinding({
      userId: OWNER,
      event: merged(`Fixes it.\n\nFixes-finding: ${a.slice(0, 8)}, ${b}\n`),
      mergedAt: new Date("2026-12-15T12:00:00Z"),
    });
    expect(out.map((o) => [o.findingId, o.result, o.evidenceAppended])).toEqual(
      [
        [a, "fixed", true],
        [b, "fixed", true],
      ]
    );
    // The status door was asked as the POD, compare-and-set on what was read.
    expect(h.moves).toEqual([
      expect.objectContaining({
        entityId: a,
        to: "fixed",
        expectedFrom: "open",
        actor: { kind: "system", userId: OWNER },
      }),
      expect.objectContaining({
        entityId: b,
        to: "fixed",
        expectedFrom: "fixing",
      }),
    ]);
    const line = fixesFindingEvidenceLine(merged(""), "2026-12-15");
    expect((await row(a)).properties.evidence).toBe(line);
    expect((await row(b)).properties.evidence).toBe(
      `seen in session 1\n${line}`
    );
    expect((await row(b)).status).toBe("fixed");
  });

  it("a replay moves nothing and appends nothing twice", async () => {
    const a = await finding({ status: "open", category: "open" });
    const event = merged(`Fixes-finding: ${a}`);
    await applyFixesFinding({ userId: OWNER, event });
    const before = (await row(a)).properties.evidence;
    h.moves = [];
    const again = await applyFixesFinding({ userId: OWNER, event });
    expect(again).toEqual([
      expect.objectContaining({
        findingId: a,
        result: "already_settled",
        evidenceAppended: false,
      }),
    ]);
    expect(h.moves).toEqual([]);
    expect((await row(a)).properties.evidence).toBe(before);
  });

  it("never moves won't fix or verified; a verified one still gets the PR as evidence", async () => {
    const w = await finding({ status: "wont_fix", category: "lost" });
    const v = await finding({ status: "verified", category: "done" });
    const out = await applyFixesFinding({
      userId: OWNER,
      event: merged(`Fixes-finding: ${w} ${v}`),
    });
    expect(out.map((o) => [o.result, o.evidenceAppended])).toEqual([
      ["already_settled", false],
      ["already_settled", true],
    ]);
    expect(h.moves).toEqual([]);
    expect((await row(w)).status).toBe("wont_fix");
    expect((await row(w)).properties.evidence).toBeUndefined();
  });

  it("a merge into a feature branch moves nothing and writes nothing", async () => {
    const a = await finding({ status: "open", category: "open" });
    const out = await applyFixesFinding({
      userId: OWNER,
      event: merged(`Fixes-finding: ${a}`, {
        intoDefault: false,
        base: "feat/x",
      }),
    });
    expect(out).toEqual([
      expect.objectContaining({ named: a, result: "not_default_base" }),
    ]);
    expect(h.moves).toEqual([]);
    expect((await row(a)).status).toBe("open");
    expect((await row(a)).properties.evidence).toBeUndefined();
  });

  it("another person's pod-personal finding is not found, never moved", async () => {
    const theirs = await finding({
      status: "open",
      category: "open",
      owner: STRANGER,
    });
    const out = await applyFixesFinding({
      userId: OWNER,
      event: merged(`Fixes-finding: ${theirs}`),
    });
    expect(out).toEqual([{ named: theirs, result: "not_found" }]);
    expect((await row(theirs)).status).toBe("open");
  });

  it("a prefix two findings share moves neither; a non-finding id is not found", async () => {
    const a = await finding({
      id: "abcdef12-0000-4000-8000-000000000001",
      status: "open",
      category: "open",
    });
    const b = await finding({
      id: "abcdef12-0000-4000-8000-000000000002",
      status: "open",
      category: "open",
    });
    const task = await finding({
      status: "open",
      category: "open",
      type: "task",
    });
    const out = await applyFixesFinding({
      userId: OWNER,
      event: merged(`Fixes-finding: abcdef12, ${task}`),
    });
    expect(out.map((o) => [o.named, o.result])).toEqual([
      ["abcdef12", "ambiguous"],
      [task, "not_found"],
    ]);
    expect(h.moves).toEqual([]);
    expect((await row(a)).status).toBe("open");
    expect((await row(b)).status).toBe("open");
  });

  it("a body with no Fixes-finding line does nothing", async () => {
    await finding({ status: "open", category: "open" });
    expect(
      await applyFixesFinding({ userId: OWNER, event: merged("no line") })
    ).toEqual([]);
    expect(h.moves).toEqual([]);
  });
});
