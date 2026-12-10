/**
 * The entity UPDATE door refuses an agent's new inline body
 * (`properties.content`) when it holds a question DEFINITION that was never
 * filed (`:::synap-ask` + an `ask` props block): the same guard as create
 * (`ask-definition-guard.ts`), before the governance gate, so no proposal
 * carries it raw. At an approval replay the approval sentence is used.
 *
 * Driven through the real `entities.update` procedure; the row read is a stub
 * (the record exists, no kind), the gate a recorder that stops the call where
 * it is reached. Rows rule out: the agent's definition reaching the gate (the
 * defect), a person's words refused, a filed reference refused, the write
 * sentence used at approval.
 *
 * Cannot see: what is written once the gate grants (other tests own that).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const holder = vi.hoisted(() => ({
  perm: undefined as unknown as import("vitest").Mock,
}));

const ID = "eeeeeeee-1111-4111-8111-111111111111";
const USER = "user-1";
const AGENT = "aaaaaaaa-1111-4111-8111-111111111111";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const row = {
    id: "eeeeeeee-1111-4111-8111-111111111111",
    workspaceId: "ws-1",
    type: "note",
    documentId: null,
    profileId: null,
    properties: {},
    homeWorkspaceId: null,
  };
  const db = { query: { entities: { findFirst: async () => row } } };
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: (...a: unknown[]) => holder.perm(...a),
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

beforeEach(() => {
  holder.perm = vi.fn(async () => {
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
      message: unfiledAskDefinitionMessage("write", "body"),
    });
    // The fix names the door that changes an existing body.
    expect(thrown(err).message).toMatch(/synap_update_document/);
    expect(holder.perm).not.toHaveBeenCalled();
  });

  it("an approval replay of such a proposal is refused with the approval sentence", async () => {
    const err = await (
      await caller({ governanceProposalId: "prop-1" })
    )
      .update({ id: ID, properties: { content: DEFINITION }, agentUserId: AGENT })
      .catch((e: unknown) => e);
    expect(thrown(err).message).toBe(
      unfiledAskDefinitionMessage("approval", "body")
    );
    expect(holder.perm).not.toHaveBeenCalled();
  });

  it("a person's words, and an agent's filed reference, go on to the gate", async () => {
    const person = await (await caller())
      .update({ id: ID, properties: { content: DEFINITION } })
      .catch((e: unknown) => e);
    expect(atGate(person)).toBe(true);
    const reference = await (await caller())
      .update({
        id: ID,
        properties: { content: REFERENCE },
        agentUserId: AGENT,
        source: "ai",
      })
      .catch((e: unknown) => e);
    expect(atGate(reference)).toBe(true);
    expect(holder.perm).toHaveBeenCalledTimes(2);
  });
});
