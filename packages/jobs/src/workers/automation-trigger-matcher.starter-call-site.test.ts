/**
 * The trigger matcher's playbook-scoped read goes through
 * `composedIntoPlaybookWhere`: an event of a playbook's run widens the match to
 * the automations composed into that playbook, never to its `starter` rows
 * (`automation-trigger-matcher.starter-scope.pglite.test.ts` proves the
 * predicate on real SQL). This drives the REAL handler with an event carrying a
 * session and asserts the join-table read it issues is that predicate, so a
 * call site reverted to a bare `eq(playbookId)` goes red here.
 *
 * NOT COVERED: which rows the read returns (the PGlite test's job).
 */
import { describe, it, expect, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({ wheres: [] as unknown[] }));

const PLAYBOOK = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SESSION = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function chain(): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  p.from = () => p;
  p.where = (w: unknown) => {
    h.wheres.push(w);
    return p;
  };
  p.values = () => p;
  p.set = () => p;
  p.onConflictDoNothing = () => p;
  p.returning = () => Promise.resolve([]);
  p.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve([]).then(res, rej);
  return p;
}

vi.mock("@synap/events", () => ({ getBoss: () => ({ send: vi.fn() }) }));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    actorsOfSamePerson: async (_db: unknown, id: string) => [id],
    personsOfOwners: async () => new Map(),
    podWideAutomationAnswersTo: () => ({}),
    db: {
      // The run door opens the run, its claim and its job in one transaction.
      transaction: async function (
        fn: (tx: unknown) => Promise<unknown>
      ): Promise<unknown> {
        return fn(this);
      },
      query: {
        focusSessions: {
          findFirst: (args: { columns: Record<string, true> }) =>
            Promise.resolve(
              args.columns.playbookId ? { playbookId: PLAYBOOK } : null
            ),
        },
        links: { findMany: () => Promise.resolve([]) },
        relations: { findMany: () => Promise.resolve([]) },
        channels: { findFirst: () => Promise.resolve(undefined) },
        proposals: { findFirst: () => Promise.resolve(undefined) },
      },
      select: () => chain(),
      insert: () => chain(),
      update: () => chain(),
    },
    eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
    and: (...args: unknown[]) => ({ op: "and", args }),
    or: (...args: unknown[]) => ({ op: "or", args }),
    isNull: (col: unknown) => ({ op: "isNull", col }),
    inArray: (col: unknown, vals: unknown) => ({ op: "inArray", col, vals }),
    drizzleSql: (strings: TemplateStringsArray, ...vals: unknown[]) => ({
      op: "sql",
      text: strings.join("?"),
      vals,
    }),
    automations: { id: "id", workspaceId: "workspace_id", createdBy: "cb" },
    automationRuns: {},
    automationClaims: { id: "id" },
    playbookAutomations: {
      playbookId: "pa.playbook_id",
      automationId: "pa.automation_id",
      role: "pa.role",
    },
    skills: {},
    workspaceMembers: { workspaceId: "wm.workspace_id", userId: "wm.uid" },
    workspaces: { id: "ws_id", settings: "settings" },
    BELONGS_TO_PROJECT: "belongs_to_project",
  })
);

const { handleAutomationTriggerMatch, composedIntoPlaybookWhere } =
  await import("./automation-trigger-matcher.js");

describe("the matcher's playbook-scoped read", () => {
  it("self-check: the predicate names the starter role", () => {
    expect(JSON.stringify(composedIntoPlaybookWhere(PLAYBOOK))).toContain(
      '"starter"'
    );
  });

  it("an event of a playbook's run reads its join rows through composedIntoPlaybookWhere", async () => {
    await handleAutomationTriggerMatch({
      data: {
        eventType: "entity.update.completed",
        subjectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId: "user-1",
        workspaceId: "ws-1",
        sessionId: SESSION,
        data: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      } as Parameters<typeof handleAutomationTriggerMatch>[0]["data"],
    });
    // The read of this playbook's join rows was issued (non-vacuity)...
    const ofPlaybook = h.wheres.filter((w) =>
      JSON.stringify(w).includes(PLAYBOOK)
    );
    expect(ofPlaybook.length).toBeGreaterThan(0);
    // ...and it is exactly the predicate that leaves starters out.
    expect(ofPlaybook).toContainEqual(composedIntoPlaybookWhere(PLAYBOOK));
  });
});
