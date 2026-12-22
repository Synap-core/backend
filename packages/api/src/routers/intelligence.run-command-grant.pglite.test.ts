/**
 * `intelligence.runCommand` reads the entities its prompt names AS THE CALLER:
 * the person's floor AND the request's grant. Since an app's key runs a
 * command (Hub `POST /commands/:id/run`), a key whose grant does not read an
 * entity must never get its title into the prompt it sends.
 *
 * Real: `runCommand`, the access layer (`scopedDb` with the grant read hook
 * registered, `runWithGrant` as the key-auth doors enter it), the template
 * parse and substitution, the thread and run inserts, on PGlite. Stubbed:
 * `db`/`getDb` → PGlite; the audit log; the read-only guard; the channels
 * router's `sendMessage`, which captures the prompt runCommand sends.
 *
 * Rows rule out:
 *  - a key holding `chat.stream` and `command.read` but not `entity.read`
 *    reading the selected entity's title (`@{context:entity}`) or a pinned
 *    one (`@{entity:ID:NAME}`): neither title reaches the prompt; the pinned
 *    ref keeps its authored name, as a missing entity does;
 *  - the fix over-narrowing: a person, and a key with `entity.read` there,
 *    still get both titles.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ content: string }>,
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
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("./channels.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    channelsRouter: {
      createCaller: () => ({
        sendMessage: async (input: { content: string }) => {
          h.sent.push({ content: input.content });
          return { success: true };
        },
      }),
    },
  };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
// Registers the grant read provider the floors call (as the API does at
// load): otherwise a scoped grant reads deny-all, not narrowed.
import "../access/grant-read.js";
import { runWithGrant, type KeyGrant } from "@synap/database";
import { intelligenceRouter } from "./intelligence.js";

const ALICE = randomUUID();
const WA = randomUUID();
const K = randomUUID();
const SELECTED = randomUUID();
const PINNED = randomUUID();
const ORCHESTRATOR = randomUUID();
const SELECTED_TITLE = "Secret acquisition plan";
const PINNED_TITLE = "Board minutes";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const keyWith = (permissions: string[]): KeyGrant => ({
  scopes: [
    { permissions, workspaceIds: [WA], projectIds: null, entityIds: null },
  ],
  clientId: "app-1",
});

async function runAs(grant: KeyGrant | null): Promise<string> {
  const run = () =>
    intelligenceRouter
      .createCaller({
        authenticated: true,
        userId: ALICE,
        workspaceId: WA,
      } as never)
      .runCommand({
        commandId: K,
        selectionContext: { type: "entities", entityIds: [SELECTED] },
      });
  await (grant ? runWithGrant(grant, run) : run());
  expect(h.sent).toHaveLength(1);
  return h.sent[0]!.content;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Alice','alice@example.test','human')`,
    [ALICE]
  );
  await q(`insert into workspaces (id, name, owner_id) values ($1,'A',$2)`, [
    WA,
    ALICE,
  ]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [WA, ALICE]
  );
  await q(
    `insert into agents (id, name, agent_slug, active) values ($1,'Synap AI','orchestrator',true)`,
    [ORCHESTRATOR]
  );
  for (const [id, title] of [
    [SELECTED, SELECTED_TITLE],
    [PINNED, PINNED_TITLE],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1,$2,$3,'note',$4,'{}'::jsonb,'{}'::jsonb)`,
      [id, ALICE, WA, title]
    );
  }
  await q(
    `insert into intelligence_commands (id, workspace_id, created_by, title, prompt_template, shared_scope)
     values ($1,$2,$3,'Brief',$4,'workspace')`,
    [
      K,
      WA,
      ALICE,
      `Brief me on @{context:entity} and @{entity:${PINNED}:Pinned note}.`,
    ]
  );
});

beforeEach(() => {
  h.sent.length = 0;
});

describe("intelligence.runCommand reads the entities its prompt names as the caller", () => {
  it("a key without entity.read in the space: no title reaches the prompt", async () => {
    const prompt = await runAs(keyWith(["chat.stream", "command.read"]));
    expect(prompt).not.toContain(SELECTED_TITLE);
    expect(prompt).not.toContain(PINNED_TITLE);
    // The pinned ref keeps its authored name, as for a missing entity.
    expect(prompt).toContain("Pinned note");
  });

  it("a key with entity.read there still gets both titles", async () => {
    const prompt = await runAs(
      keyWith(["chat.stream", "command.read", "entity.read"])
    );
    expect(prompt).toContain(SELECTED_TITLE);
    expect(prompt).toContain(PINNED_TITLE);
  });

  it("the person (no grant) still gets both titles", async () => {
    const prompt = await runAs(null);
    expect(prompt).toContain(SELECTED_TITLE);
    expect(prompt).toContain(PINNED_TITLE);
  });
});
