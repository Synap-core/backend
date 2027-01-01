/**
 * The ONE session read's rule: the STRICTEST of every session a write
 * belongs to, and an unread session asks first.
 *
 * Real: the reader and the request context the doors enter
 * (`runWithNamedSession`). Stubbed: the session row (`db.query.focusSessions`),
 * keyed by the id the reader's own `where` carries.
 *
 * Rows that rule out a wrong rule:
 *  - an unreadable session asks first (rules out "unread = no rule", the
 *    gate's old degrade);
 *  - an open session named beside a forced one asks first (rules out "the
 *    first / the named one decides");
 *  - the request's named session counts though the write names another
 *    (rules out "only the write's own session");
 *  - a trial anywhere refuses; an open session alone does not ask.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: new Map<string, { metadata: Record<string, unknown> } | "throw">(),
  reads: [] as string[],
}));

/** The session id a drizzle `eq(focusSessions.id, id)` carries. */
function idIn(sql: unknown, known: Map<string, unknown>): string | undefined {
  const seen = new Set<unknown>();
  const walk = (node: unknown): string | undefined => {
    if (!node || typeof node !== "object" || seen.has(node)) return undefined;
    seen.add(node);
    const value = (node as { value?: unknown }).value;
    if (typeof value === "string" && known.has(value)) return value;
    for (const child of (node as { queryChunks?: unknown[] }).queryChunks ??
      []) {
      const found = walk(child);
      if (found) return found;
    }
    return undefined;
  };
  return walk(sql);
}

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      query: {
        focusSessions: {
          findFirst: async (q: { where?: unknown }) => {
            const id = idIn(q.where, h.rows);
            if (!id) throw new Error("the reader asked for no known session");
            h.reads.push(id);
            const row = h.rows.get(id);
            if (row === "throw") throw new Error("db down");
            return row;
          },
        },
      },
    },
  };
});

const { readStrictestSessionRule } = await import("./session-governance.js");
const { runWithNamedSession } = await import("@synap/database");

const FORCED = "11111111-1111-4111-8111-111111111111";
const OPEN = "22222222-2222-4222-8222-222222222222";
const TRIAL = "33333333-3333-4333-8333-333333333333";
const UNREAD = "44444444-4444-4444-8444-444444444444";

const only = { includeRequest: false };

beforeEach(() => {
  h.reads.length = 0;
  h.rows.clear();
  h.rows.set(FORCED, {
    metadata: { governance: { forceProposeWrites: true } },
  });
  h.rows.set(OPEN, { metadata: {} });
  h.rows.set(TRIAL, { metadata: { trial: {} } });
  h.rows.set(UNREAD, "throw");
});

describe("readStrictestSessionRule", () => {
  it("an unreadable session asks first", async () => {
    expect(await readStrictestSessionRule([UNREAD], only)).toEqual({
      forceProposeWrites: true,
      trial: false,
    });
  });

  it("an open session alone does not ask", async () => {
    expect(await readStrictestSessionRule([OPEN], only)).toEqual({
      forceProposeWrites: false,
      trial: false,
    });
    expect(h.reads).toEqual([OPEN]);
  });

  it("an open session beside a forced one asks first, whichever comes first", async () => {
    expect(
      (await readStrictestSessionRule([OPEN, FORCED], only)).forceProposeWrites
    ).toBe(true);
    expect(
      (await readStrictestSessionRule([FORCED, OPEN], only)).forceProposeWrites
    ).toBe(true);
  });

  it("a trial anywhere refuses", async () => {
    expect((await readStrictestSessionRule([OPEN, TRIAL], only)).trial).toBe(
      true
    );
  });

  it("the request's named session counts though the write names another", async () => {
    const seen = await runWithNamedSession(FORCED, () =>
      readStrictestSessionRule([OPEN])
    );
    expect(seen.forceProposeWrites).toBe(true);
    expect(new Set(h.reads)).toEqual(new Set([OPEN, FORCED]));
  });

  it("a session the caller already read is not read again", async () => {
    const seen = await readStrictestSessionRule([FORCED], {
      ...only,
      known: new Map([[FORCED, { forceProposeWrites: true, trial: false }]]),
    });
    expect(seen.forceProposeWrites).toBe(true);
    expect(h.reads).toEqual([]);
  });
});
