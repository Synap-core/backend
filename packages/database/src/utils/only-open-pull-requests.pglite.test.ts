/**
 * `onlyOpenPullRequestsWhere` (plan d679e92c C6), on PGlite: a session whose
 * ONLY outstanding outcomes are pull requests waits on a merge — the reaper
 * holds it instead of staling it, and never cancels it as abandoned.
 *
 * BEHAVIOURAL: each fixture list runs through the real rendered SQL against a
 * real Postgres and through a TypeScript reference built on THE deliverable
 * rule (`isDeliverableOutstanding`). Each row names what it rules out — the
 * inputs where plausible wrong spellings of "only open PRs" disagree:
 *   - empty list / everything done: "no non-PR outstanding" alone is vacuously
 *     true, so a missing EXISTS half would hold sessions that wait on nothing;
 *   - a second, non-PR outstanding slot: a missing NOT EXISTS half holds work
 *     that still has work;
 *   - a retired (`retiredAt: ""`), optional or done non-PR slot, or a
 *     decision the person answered (`isDecidedByAnswer`): they are not
 *     outstanding, so they must not cancel the hold;
 *   - a person-owned slot: outstanding (and owed), so not "only PRs";
 *   - a PR slot without a GitHub pull url: nothing to resume on.
 *
 * WHAT IT DOES NOT COVER: the `jsonb_typeof` non-array guard is checked once
 * (a JSON object), not every non-array shape.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql } from "drizzle-orm";
import { isDeliverableOutstanding } from "@synap-core/types/units";
import {
  onlyOpenPullRequestsWhere,
  outstandingSlotExistsIn,
  PULL_REQUEST_URL_PATTERN,
} from "./owed-slot-predicate.js";

const PR = {
  kind: "pull_request",
  label: "backend#603",
  ref: { url: "https://github.com/Synap-core/backend/pull/603" },
};
const WORK = { kind: "code", label: "the fix" };

/** A card filed on a check the AI failed twice, before decision 472bad3b. */
const OLD_CARD = {
  key: "check-tests",
  kind: "criterion",
  label: "Check: tests pass",
  criterionKey: "tests-pass",
  owner: "human",
  status: "pending",
};

type Slot = Record<string, unknown>;

const ROWS: ReadonlyArray<{ rulesOut: string; slots: Slot[] }> = [
  { rulesOut: "vacuous truth on an empty list", slots: [] },
  { rulesOut: "an open PR alone is not held", slots: [PR] },
  {
    rulesOut: "vacuous truth when the PR is done",
    slots: [{ ...PR, status: "done" }],
  },
  { rulesOut: "other open work ignored", slots: [PR, WORK] },
  {
    rulesOut: "a done slot read as open",
    slots: [PR, { ...WORK, status: "done" }],
  },
  {
    rulesOut: "an empty retirement stamp read as open",
    slots: [PR, { ...WORK, retiredAt: "" }],
  },
  {
    rulesOut: "an optional slot read as owed",
    slots: [PR, { ...WORK, optional: true }],
  },
  {
    rulesOut: "a decision the person answered read as open",
    slots: [
      PR,
      {
        kind: "decision",
        label: "Tasks model",
        decisionId: "d-1",
        answer: { text: "Graph node", askSnapshot: { mode: "choose" } },
      },
    ],
  },
  {
    rulesOut: "an open decision ask (decisionId, no answer) read as decided",
    slots: [PR, { kind: "decision", label: "Tasks model", decisionId: "d-1" }],
  },
  {
    rulesOut: "a person's slot read as not outstanding",
    slots: [PR, { ...WORK, owner: "human" }],
  },
  // Finding ce6d76f9: the old card kept a session with an open PR off the
  // merge hold; it went stale, then was cancelled.
  {
    rulesOut: "a failed check's old card read as open work",
    slots: [PR, OLD_CARD],
  },
  { rulesOut: "an old card alone held on a merge", slots: [OLD_CARD] },
  {
    rulesOut: "a grade addressed to the person read as an old card",
    slots: [PR, { ...OLD_CARD, outputKey: "the-fix" }],
  },
  {
    rulesOut: "a grade an agent asked read as an old card",
    slots: [PR, { ...OLD_CARD, askedBy: "agent-1" }],
  },
  {
    rulesOut: "a PR slot without a url held",
    slots: [{ kind: "pull_request", label: "pr" }],
  },
  {
    rulesOut: "any url taken for a pull request",
    slots: [{ ...PR, ref: { url: "https://github.com/Synap-core/backend" } }],
  },
  {
    rulesOut: "a non-pull_request kind with a PR url held",
    slots: [{ ...WORK, ref: PR.ref }],
  },
];

const PR_URL = new RegExp(PULL_REQUEST_URL_PATTERN);

/** The reference: THE deliverable rule, plus what a PR outcome is. */
function reference(slots: Slot[]): boolean {
  const open = slots.filter((s) => isDeliverableOutstanding(s as never));
  const isPr = (s: Slot) =>
    s.kind === "pull_request" &&
    typeof (s.ref as { url?: unknown } | undefined)?.url === "string" &&
    PR_URL.test((s.ref as { url: string }).url);
  return open.length > 0 && open.every(isPr);
}

let client: PGlite;
const dialect = new PgDialect();

async function ask(
  fragment: ReturnType<typeof onlyOpenPullRequestsWhere>
): Promise<boolean> {
  const q = dialect.sqlToQuery(fragment);
  const res = await client.query<{ v: boolean }>(
    `select ${q.sql} as v`,
    q.params as unknown[]
  );
  return res.rows[0]!.v;
}

const value = (v: unknown) => drizzleSql`${JSON.stringify(v)}::jsonb`;

beforeAll(async () => {
  client = new PGlite();
  await client.waitReady;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe("onlyOpenPullRequestsWhere", () => {
  it("non-vacuity: the table holds both answers", () => {
    const answers = ROWS.map((r) => reference(r.slots));
    expect(answers.filter(Boolean).length).toBeGreaterThanOrEqual(4);
    expect(answers.filter((a) => !a).length).toBeGreaterThanOrEqual(5);
  });

  it("answers the reference on every discriminating row", async () => {
    for (const { rulesOut, slots } of ROWS) {
      expect({
        rulesOut,
        held: await ask(onlyOpenPullRequestsWhere(value(slots))),
      }).toEqual({ rulesOut, held: reference(slots) });
    }
  });

  it("an old card beside an open PR is held, in the SQL itself, not only in parity", async () => {
    expect(await ask(onlyOpenPullRequestsWhere(value([PR, OLD_CARD])))).toBe(
      true
    );
    expect(
      await ask(
        onlyOpenPullRequestsWhere(value([PR, { ...OLD_CARD, askedBy: "a" }]))
      )
    ).toBe(false);
  });

  it("a non-array value holds nothing (and does not throw)", async () => {
    expect(await ask(onlyOpenPullRequestsWhere(value({ a: 1 })))).toBe(false);
  });
});

describe("outstandingSlotExistsIn", () => {
  it("is THE deliverable rule, whoever owns the slot", async () => {
    for (const { rulesOut, slots } of ROWS) {
      expect({
        rulesOut,
        any: await ask(outstandingSlotExistsIn(value(slots))),
      }).toEqual({
        rulesOut,
        any: slots.some((s) => isDeliverableOutstanding(s as never)),
      });
    }
  });
});
