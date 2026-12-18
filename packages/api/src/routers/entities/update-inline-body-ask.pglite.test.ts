/**
 * The entity UPDATE door refuses an agent's new inline body
 * (`properties.content`) when it holds a question DEFINITION that was never
 * filed (`:::synap-ask` + an `ask` props block): the same guard as create
 * (`ask-definition-guard.ts`), before the governance gate, so no proposal
 * carries it raw. At an approval replay the approval sentence is used.
 *
 * Driven on PGlite (every schema table, `pglite-ddl.ts`) through the real
 * `entities.update` procedure, the real row read and write floor; the gate is
 * a recorder that stops the call where it is reached. Rows rule out: the
 * agent's definition reaching the gate (the defect), a person's words
 * refused, a filed reference refused, the write sentence used at approval,
 * and an agent refused for a body a PERSON wrote that it only sends back
 * unchanged (the whole `properties` object, with another change).
 *
 * Cannot see: what is written once the gate grants (other tests own that).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  perm: undefined as unknown as import("vitest").Mock,
  client: undefined as
    | undefined
    | {
        exec: (q: string) => Promise<unknown>;
        query: (q: string, p?: unknown[]) => Promise<unknown>;
      },
}));

const ID = "eeeeeeee-1111-4111-8111-111111111111";
/** A note whose inline body a PERSON already wrote with a definition. */
const PERSON_BODY_ID = "eeeeeeee-1111-4111-8111-222222222222";
const USER = "bbbbbbbb-1111-4111-8111-111111111111";
const AGENT = "aaaaaaaa-1111-4111-8111-111111111111";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    registerIdentitySignals: async () => undefined,
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: (...a: unknown[]) => h.perm(...a),
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { unfiledAskDefinitionMessage } from "@synap/database";

const DEFINITION = [
  "Plan.",
  "",
  ":::synap-ask",
  "```json",
  '{"ask":{"mode":"confirm","prompt":"Ship it?"}}',
  "```",
  "Ship it?",
  ":::",
].join("\n");
const REFERENCE = `:::synap-ask{sessionId="${AGENT}" slot="ship"}\nShip it?\n:::`;

/** The gate, reached: the call stops there. */
class AtGate extends Error {}

/** tRPC may wrap what a procedure threw: read it, or its cause. */
const thrown = (e: unknown): Error & { code?: string } =>
  e instanceof Error && !(e instanceof AtGate) && e.cause instanceof Error
    ? (e.cause as Error & { code?: string })
    : (e as Error & { code?: string });
const atGate = (e: unknown) => thrown(e) instanceof AtGate;

async function caller(extra: Record<string, unknown> = {}) {
  const { entitiesRouter } = await import("../entities.js");
  return entitiesRouter.createCaller({
    authenticated: true,
    userId: USER,
    workspaceId: null,
    ...extra,
  } as never);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into users (id, email, user_type) values ($1,'owner@example.test','human')`,
    [USER]
  );
  await h.client!.query(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@example.test','agent',$2)`,
    [AGENT, USER]
  );
  // A pod-wide note the person owns (the write floor admits its owner).
  await h.client!.query(
    `insert into entities (id, user_id, workspace_id, type, title, properties)
     values ($1,$2,null,'note','Plan','{}'::jsonb)`,
    [ID, USER]
  );
  await h.client!.query(
    `insert into entities (id, user_id, workspace_id, type, title, properties)
     values ($1,$2,null,'note','Plan',$3::jsonb)`,
    [PERSON_BODY_ID, USER, JSON.stringify({ content: DEFINITION })]
  );
});

beforeEach(() => {
  h.perm = vi.fn(async () => {
    throw new AtGate("reached the gate");
  });
});

describe("entities.update refuses an agent's unfiled question in its inline body", () => {
  it("an agent's `properties.content` holding a definition: refused 400 with the body sentence, before the gate", async () => {
    const err = await (
      await caller()
    )
      .update({
        id: ID,
        properties: { content: DEFINITION },
        agentUserId: AGENT,
        source: "ai",
      })
      .catch((e: unknown) => e);
    expect(atGate(err)).toBe(false);
    expect(thrown(err)).toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining(
        unfiledAskDefinitionMessage("write", "body")
      ),
    });
    // The fix names the door that changes an existing body.
    expect(thrown(err).message).toMatch(/synap_update_document/);
    expect(h.perm).not.toHaveBeenCalled();
  });

  it("an approval replay of such a proposal is refused with the approval sentence", async () => {
    const err = await (
      await caller({ governanceProposalId: "prop-1" })
    )
      .update({
        id: ID,
        properties: { content: DEFINITION },
        agentUserId: AGENT,
      })
      .catch((e: unknown) => e);
    expect(thrown(err).message).toContain(
      unfiledAskDefinitionMessage("approval", "body")
    );
    expect(h.perm).not.toHaveBeenCalled();
  });

  it("a person's words, and an agent's filed reference, go on to the gate", async () => {
    const person = await (
      await caller()
    )
      .update({ id: ID, properties: { content: DEFINITION } })
      .catch((e: unknown) => e);
    expect(atGate(person)).toBe(true);
    const reference = await (
      await caller()
    )
      .update({
        id: ID,
        properties: { content: REFERENCE },
        agentUserId: AGENT,
        source: "ai",
      })
      .catch((e: unknown) => e);
    expect(atGate(reference)).toBe(true);
    expect(h.perm).toHaveBeenCalledTimes(2);
  });

  it("an agent that sends a person's body back UNCHANGED (to change another key) goes on to the gate", async () => {
    const err = await (
      await caller()
    )
      .update({
        id: PERSON_BODY_ID,
        title: "Plan, revised",
        properties: { content: DEFINITION },
        agentUserId: AGENT,
        source: "ai",
      })
      .catch((e: unknown) => e);
    expect(atGate(err)).toBe(true);
    expect(h.perm).toHaveBeenCalledTimes(1);
  });
});
