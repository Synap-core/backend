/**
 * What a turn's stream says of a request it filed, and to whom: the room for
 * an ordinary one, its person alone for a personal one.
 *
 * `streamedProposal` on PGlite and the real `emitChatEvent` (the bridge POST
 * is read). Not covered: the model turn around them.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

vi.mock("@synap/database", async (importOriginal) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});
const webhooks = vi.hoisted(() => [] as unknown[]);
vi.mock("../../utils/webhook-delivery.js", () => ({
  dispatchWebhooksForEvent: (_e: string, _d: unknown, audience: unknown) =>
    webhooks.push(audience),
}));

import * as database from "@synap/database";
import { proposals } from "@synap/database/schema";
import { EventNames } from "@synap-core/types/events";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { emitChatEvent } from "../../utils/chat-realtime-broadcast.js";
import { streamedProposal } from "./streamed-proposal.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    };
  }
).pglite;

const [ANA, BEN, SESSION] = [randomUUID(), randomUUID(), randomUUID()];
const WORDS = "Send “see you at six” to Zed";

async function filed(targetType: string, data: object = {}, person = ANA) {
  const id = randomUUID();
  await client.query(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id)
     values ($1,$2,'target','x.send',($3::jsonb || '{"actsWithAccountOf":null}'::jsonb),'pending',$4,$4,$5)`,
    [id, targetType, JSON.stringify(data), person, SESSION]
  );
  return { proposalId: id, toolName: "send_message", description: WORDS };
}

beforeAll(async () => {
  await client.exec(pgliteTableDdl(proposals));
});
afterEach(() => vi.unstubAllGlobals());

describe("a request filed in a turn", () => {
  it("ordinary: told to the room, with its session", async () => {
    const p = await filed("entity");
    expect(await streamedProposal(p, BEN)).toEqual({
      proposal: { ...p, sessionId: SESSION },
      inRoom: true,
    });
  });

  it("personal: told to its person, never to the room", async () => {
    const p = await filed("messaging");
    expect(await streamedProposal(p, ANA)).toEqual({
      proposal: { ...p, sessionId: SESSION },
      inRoom: false,
    });
  });

  it("on another's account: the sender is told no word of it", async () => {
    const p = await filed("capability", { actsWithAccountOf: ANA }, BEN);
    const { proposal, inRoom } = await streamedProposal(p, BEN);
    expect(inRoom).toBe(false);
    expect(proposal).toEqual({
      proposalId: p.proposalId,
      toolName: "",
      description: "waiting",
    });
  });

  it("an event for one person goes to their sockets and subscriptions only", async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      posted.push(JSON.parse(init.body));
      return new Response();
    });
    const channelId = randomUUID();
    webhooks.length = 0;
    const data = { threadId: channelId, proposalId: "p" };
    const event = EventNames.AI_PROPOSAL;
    emitChatEvent({ event, data, userId: ANA, channelId, onlyUser: true });
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted).toEqual([{ event, data, userId: ANA }]);
    expect(webhooks).toEqual([{ kind: "user", userId: ANA }]);
    // An ordinary one still reaches the channel.
    emitChatEvent({ event, data, userId: ANA, channelId });
    await vi.waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toMatchObject({ channelId, userId: ANA });
  });
});
