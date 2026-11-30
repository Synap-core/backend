/**
 * `realtime.roomTicket` — a signed-in SESSION's ticket to one document's live
 * room (0470, design 03ceae14 §2), on PGlite through the REAL router, the
 * REAL middlewares of `protectedProcedure`, the REAL issue
 * (`issueSessionRoomTicket`: cell check, the document floor through
 * `resolveDocumentRoomAccess`) and the REAL ticket store with migration
 * 0470's holder check applied. The claim is the store's own
 * (`claimRoomTicket`), the one the `/yjs` gate calls; the gate itself runs in
 * `packages/realtime/src/__tests__/yjs-room-auth.test.ts`.
 *
 * Rows, each ruling out a wrong outcome:
 *  - ONE ROOM: a ticket for document A claims A once; for B it is refused and
 *    A stays claimable (rules out "a ticket opens any room of its person");
 *  - REPLAY: a second claim of the same ticket is refused;
 *  - EXPIRY: the ticket lives 60 s; a claim after that is refused;
 *  - the row is a session's: `for_cell` set, no key (the holder check holds);
 *  - a READER (viewer of the space) asking edit gets read, and the claim says
 *    read (rules out "a session ticket is edit because a session may write");
 *    an editor asking read gets read;
 *  - a person who cannot read the document: NOT_FOUND, nothing minted;
 *  - the CELL: a `synap` bundle's pod-wide cell declaring `document.room`
 *    passes; refused (ROOM_TICKET_CELL_UNDECLARED, nothing minted) for a cell
 *    declaring nothing, a cell of a non-`synap` bundle, a cell with no bundle,
 *    a space's own cell of the same shape, a retired cell, a cell whose trust
 *    a later define dropped to `generated` (its stored writes kept), a key
 *    that is not a bundle cell's;
 *  - the CALLER: an acting agent (ROOM_TICKET_AGENT), a key (`keyType`), a Hub
 *    caller, a Synap app's device session (ROOM_TICKET_NOT_A_SESSION) are
 *    refused; nothing minted;
 *  - the budget: the 61st ask in a minute is TOO_MANY_REQUESTS.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  ROOM_TICKET_TTL_MS,
  claimRoomTicket,
} from "@synap/database/realtime-room-tickets";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { realtimeRouter } from "./realtime.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0470 = readFileSync(
  resolve(HERE, "../../../database/migrations/0470_session_room_tickets.sql"),
  "utf8"
);

const EDITOR = randomUUID(); // owner of the space
const READER = randomUUID(); // viewer of the space
const STRANGER = randomUUID(); // a pod member, not of this space
const BUSY = randomUUID(); // a pod member who spends the budget
const WS = randomUUID();
const WS_OTHER = randomUUID();
const DOC_A = randomUUID();
const DOC_B = randomUUID();

const CELL = "cell:synap-renderers:document";
const UNDECLARED = "cell:synap-renderers:board";
const RETIRED = "cell:synap-renderers:retired";
const DEMOTED = "cell:synap-renderers:demoted";
const SPACED = "cell:synap-renderers:spaced";
const COMMUNITY = "cell:other-pack:document";
const LOOSE = "cell:loose:document";
const ROOM = JSON.stringify([{ op: "document.room" }]);

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const ticketCount = async () =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from realtime_room_tickets`
    )
  ).rows[0]!.n;

function session(userId: string, over: Record<string, unknown> = {}) {
  return realtimeRouter.createCaller({
    authenticated: true,
    userId,
    user: { id: userId, email: `${userId}@x.test` },
    session: {
      id: randomUUID(),
      active: true,
      identity: { id: userId, traits: { email: `${userId}@x.test` } },
    },
    sessionKind: "kratos",
    workspaceId: null,
    ...over,
  } as never);
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    const e = err as { code?: string; cause?: { reasonCode?: string } };
    return e.cause?.reasonCode ?? e.code ?? String(err);
  }
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  // The real migration: its holder check refuses a row with no holder or two.
  await h.client!.exec(M0470);

  await q(
    `insert into users (id, email, user_type) values ($1,$2,'human'),($3,$4,'human'),($5,$6,'human'),($7,$8,'human')`,
    [
      EDITOR,
      `${EDITOR}@x.test`,
      READER,
      `${READER}@x.test`,
      STRANGER,
      `${STRANGER}@x.test`,
      BUSY,
      `${BUSY}@x.test`,
    ]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Docs',$2,'{}'::jsonb),($3,'Elsewhere',$4,'{}'::jsonb)`,
    [WS, EDITOR, WS_OTHER, STRANGER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'),
       (gen_random_uuid(), $1, $3, 'viewer'),
       (gen_random_uuid(), $4, $5, 'owner'),
       (gen_random_uuid(), $4, $6, 'editor')`,
    [WS, EDITOR, READER, WS_OTHER, STRANGER, BUSY]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
     values ($1,$3,$4,'A','markdown','','',0,'text/markdown','{}'::jsonb),
            ($2,$3,$4,'B','markdown','','',0,'text/markdown','{}'::jsonb)`,
    [DOC_A, DOC_B, EDITOR, WS]
  );
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
     values ('synap-renderers','1.0.0','x','19','synap',$1),
            ('other-pack','1.0.0','x','19','community',$1)`,
    [EDITOR]
  );
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, writes, trust_level)
     values ($1, null, 'Document', 'frame', 'x', true, $7::jsonb, 'installed'),
            ($2, null, 'Board', 'frame', 'x', true, null, 'installed'),
            ($3, null, 'Retired', 'frame', 'x', false, $7::jsonb, 'installed'),
            ($4, $8, 'Spaced', 'frame', 'x', true, $7::jsonb, 'installed'),
            ($5, null, 'Community', 'frame', 'x', true, $7::jsonb, 'installed'),
            ($6, null, 'Loose', 'frame', 'x', true, $7::jsonb, 'installed'),
            ($9, null, 'Demoted', 'frame', 'x', true, $7::jsonb, 'generated')`,
    [CELL, UNDECLARED, RETIRED, SPACED, COMMUNITY, LOOSE, ROOM, WS, DEMOTED]
  );
}, 120_000);

describe("realtime.roomTicket: a session's ticket to ONE document's room", () => {
  it("an editor's ticket names one room, once; another document is refused", async () => {
    const out = await session(EDITOR).roomTicket({
      documentId: DOC_A,
      forCell: CELL,
    });
    expect(out).toMatchObject({
      userId: EDITOR,
      documentId: DOC_A,
      room: DOC_A,
      access: "edit",
    });
    expect(out.ticket.startsWith("synap_rt_")).toBe(true);
    const db = h.db as never;
    // Another document: refused, and the ticket still opens its own.
    await expect(claimRoomTicket(db, out.ticket, DOC_B)).resolves.toBeNull();
    await expect(claimRoomTicket(db, out.ticket, DOC_A)).resolves.toEqual({
      userId: EDITOR,
      access: "edit",
      apiKeyId: null,
    });
    // Replayed: refused.
    await expect(claimRoomTicket(db, out.ticket, DOC_A)).resolves.toBeNull();
  });

  it("the row is a session's: its cell, no key", async () => {
    const before = await ticketCount();
    await session(EDITOR).roomTicket({ documentId: DOC_A, forCell: CELL });
    expect(await ticketCount()).toBe(before + 1);
    const { rows } = await q<{ api_key_id: string | null; for_cell: string }>(
      `select api_key_id, for_cell from realtime_room_tickets order by created_at desc limit 1`
    );
    expect(rows[0]).toEqual({ api_key_id: null, for_cell: CELL });
  });

  it("expires 60 s after it is made", async () => {
    const out = await session(EDITOR).roomTicket({
      documentId: DOC_A,
      forCell: CELL,
    });
    const ttl = new Date(out.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(ROOM_TICKET_TTL_MS - 5_000);
    expect(ttl).toBeLessThanOrEqual(ROOM_TICKET_TTL_MS);
    const later = new Date(Date.now() + ROOM_TICKET_TTL_MS + 1_000);
    await expect(
      claimRoomTicket(h.db as never, out.ticket, DOC_A, later)
    ).resolves.toBeNull();
  });

  it("a reader asking edit stays read; an editor may ask for less", async () => {
    const reader = await session(READER).roomTicket({
      documentId: DOC_A,
      forCell: CELL,
      access: "edit",
    });
    expect(reader.access).toBe("read");
    await expect(
      claimRoomTicket(h.db as never, reader.ticket, DOC_A)
    ).resolves.toMatchObject({ access: "read" });
    const capped = await session(EDITOR).roomTicket({
      documentId: DOC_A,
      forCell: CELL,
      access: "read",
    });
    expect(capped.access).toBe("read");
  });

  it("a person who cannot read the document: NOT_FOUND, nothing minted", async () => {
    const before = await ticketCount();
    expect(
      await refusal(
        session(STRANGER).roomTicket({ documentId: DOC_A, forCell: CELL })
      )
    ).toBe("NOT_FOUND");
    expect(
      await refusal(
        session(EDITOR).roomTicket({
          documentId: randomUUID(),
          forCell: CELL,
        })
      )
    ).toBe("NOT_FOUND");
    expect(await ticketCount()).toBe(before);
  });

  it("only a synap bundle's pod-wide cell declaring document.room", async () => {
    const before = await ticketCount();
    for (const forCell of [
      UNDECLARED,
      RETIRED,
      DEMOTED,
      SPACED,
      COMMUNITY,
      LOOSE,
      "cell:synap-renderers:missing",
      "synap-renderers:document",
    ]) {
      expect(
        await refusal(
          session(EDITOR).roomTicket({ documentId: DOC_A, forCell })
        ),
        forCell
      ).toBe("ROOM_TICKET_CELL_UNDECLARED");
    }
    expect(await ticketCount()).toBe(before);
  });

  it("refuses an agent, a key, a Hub caller and a device session", async () => {
    const before = await ticketCount();
    const ask = { documentId: DOC_A, forCell: CELL };
    expect(
      await refusal(
        session(EDITOR, { agentUserId: randomUUID() }).roomTicket(ask)
      )
    ).toBe("ROOM_TICKET_AGENT");
    expect(
      await refusal(session(EDITOR, { keyType: "user_pat" }).roomTicket(ask))
    ).toBe("ROOM_TICKET_NOT_A_SESSION");
    expect(
      await refusal(session(EDITOR, { isHubProtocol: true }).roomTicket(ask))
    ).toBe("ROOM_TICKET_NOT_A_SESSION");
    expect(
      await refusal(
        session(EDITOR, {
          sessionKind: "person_device",
          session: {
            active: true,
            identity: { id: EDITOR, traits: { email: "e@x.test" } },
            device: { id: randomUUID(), clientId: "synap", authTime: null },
          },
        }).roomTicket(ask)
      )
    ).toBe("ROOM_TICKET_NOT_A_SESSION");
    expect(await ticketCount()).toBe(before);
  });

  it("the 61st ask in a minute is refused", async () => {
    const ask = { documentId: DOC_A, forCell: CELL };
    // An agent's ask is refused in the body, after the budget counted it.
    const caller = session(BUSY, { agentUserId: randomUUID() });
    for (let i = 0; i < 60; i++) {
      expect(await refusal(caller.roomTicket(ask))).toBe("ROOM_TICKET_AGENT");
    }
    expect(await refusal(caller.roomTicket(ask))).toBe("TOO_MANY_REQUESTS");
  });
});
