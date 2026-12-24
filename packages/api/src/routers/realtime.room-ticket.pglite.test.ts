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
 *  - the row is a session's: `for_cell` and the asking Kratos session (id,
 *    expiry) set, no key (the holder check holds); a Kratos session with no
 *    id cannot be bound and is refused;
 *  - a READER (viewer of the space) asking edit gets read, and the claim says
 *    read (rules out "a session ticket is edit because a session may write");
 *    an editor asking read gets read;
 *  - a person who cannot read the document: NOT_FOUND, nothing minted;
 *  - the CELL, judged by the installed bundle's provenance: a `synap` bundle's
 *    pod-wide cell whose code is the one in the bundle's installed definition
 *    and which declares `document.room` there and on its row passes; refused
 *    (ROOM_TICKET_CELL_UNDECLARED, nothing minted) for a market package's
 *    cell under the bundle's slug (no such cell in the definition), a bundle
 *    cell a package re-installed with other code (row and definition differ),
 *    a cell only an OLDER installed version of the bundle carries, a cell
 *    whose definition does not declare the room (what every bundle is until
 *    L1), a cell declaring nothing, a cell of a non-`synap` bundle, a cell
 *    with no bundle, a space's own cell of the same shape, a retired cell, a
 *    cell whose trust a later define dropped to `generated`, a key that is
 *    not a bundle cell's;
 *  - a LOCAL PACK's cell (`local:<slug>:<key>`, founder 10 Dec 2026): a pod
 *    admin's session gets a ticket whose row names the LOCAL cell, never the
 *    installed one of the same name; anyone else is refused
 *    (ROOM_TICKET_LOCAL_CELL_NOT_ADMIN, nothing minted), even a member who
 *    reads the document;
 *  - the CALLER: an acting agent (ROOM_TICKET_AGENT), a key (`keyType`), a Hub
 *    caller, a Synap app's device session (ROOM_TICKET_NOT_A_SESSION) are
 *    refused; nothing minted;
 *  - the budget: the 61st ask in a minute is TOO_MANY_REQUESTS.
 *
 * `realtime.presenceTicket` (0488, decision 9e1e17fb), with migration 0488's
 * kind and holder checks applied:
 *  - a session's presence ticket: `synap_pt_`, its person, 60 s; the row is a
 *    presence row of THIS Kratos session (id, expiry), no document, cell or
 *    key, read only; `claimPresenceTicket` (the `/presence` gate's) admits it
 *    once and answers that session; it never claims as a room ticket;
 *  - the CALLER: an acting agent (PRESENCE_TICKET_AGENT), a key, a Hub
 *    caller, a session with no id, a device session
 *    (PRESENCE_TICKET_NOT_A_SESSION) are refused, nothing minted;
 *  - its own budget: the 61st ask in a minute is TOO_MANY_REQUESTS, and it
 *    does not spend the room ticket's.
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
  claimPresenceTicket,
  claimRoomTicket,
} from "@synap/database/realtime-room-tickets";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { realtimeRouter } from "./realtime.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0470 = readFileSync(
  resolve(HERE, "../../../database/migrations/0470_session_room_tickets.sql"),
  "utf8"
);
const M0488 = readFileSync(
  resolve(HERE, "../../../database/migrations/0488_presence_tickets.sql"),
  "utf8"
);

const EDITOR = randomUUID(); // owner of the space
const READER = randomUUID(); // viewer of the space
const STRANGER = randomUUID(); // a pod member, not of this space
const BUSY = randomUUID(); // a pod member who spends the budget
const BUSY_PRESENCE = randomUUID(); // spends the presence budget
const WS = randomUUID();
const WS_OTHER = randomUUID();
const DOC_A = randomUUID();
const DOC_B = randomUUID();

const CELL = "cell:synap-renderers:document";
const UNDECLARED = "cell:synap-renderers:board";
const RETIRED = "cell:synap-renderers:retired";
const DEMOTED = "cell:synap-renderers:demoted";
const SPACED = "cell:synap-renderers:spaced";
const MARKET = "cell:synap-renderers:market"; // a market package's cell
const HIJACKED = "cell:synap-renderers:hijacked"; // re-installed, other code
const OLD = "cell:synap-renderers:old"; // only in the N-1 definition
const UNDECLARED_IN_BUNDLE = "cell:synap-renderers:unwritten";
const COMMUNITY = "cell:other-pack:document";
const LOOSE = "cell:loose:document";
const ROOM = JSON.stringify([{ op: "document.room" }]);
const ROOM_WRITES = [{ op: "document.room" }];

/** A bundle definition's cell, as `renderer_bundle_versions` stores it. */
const defCell = (key: string, declares = true) => ({
  key,
  code: `code:${key}`,
  ...(declares ? { writes: ROOM_WRITES } : {}),
});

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
  // 0488: a presence ticket's row (no document, no cell) and the holder
  // check that admits it.
  await h.client!.exec(M0488);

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
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    BUSY_PRESENCE,
    `${BUSY_PRESENCE}@x.test`,
  ]);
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
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by, content_hash)
     values ('synap-renderers','1.0.0','x','19','synap',$1,'h-synap-1'),
            ('other-pack','1.0.0','x','19','community',$1,'h-other-1')`,
    [EDITOR]
  );
  // The installed definitions (current, and the synap bundle's N-1).
  await q(
    `insert into renderer_bundle_versions (slug, version, content_hash, definition)
     values ('synap-renderers','1.0.0','h-synap-1',$1::jsonb),
            ('synap-renderers','0.9.0','h-synap-0',$2::jsonb),
            ('other-pack','1.0.0','h-other-1',$3::jsonb)`,
    [
      JSON.stringify({
        cells: [
          defCell("document"),
          defCell("board", false),
          defCell("retired"),
          defCell("demoted"),
          defCell("spaced"),
          defCell("hijacked"),
          defCell("unwritten", false),
        ],
      }),
      JSON.stringify({ cells: [defCell("old")] }),
      JSON.stringify({ cells: [defCell("document")] }),
    ]
  );
  // Each row's code is its definition cell's, except the market package's
  // (no such bundle cell) and the hijacked one (a package re-installed it).
  const rows: Array<[string, string | null, boolean, string | null, string]> = [
    [CELL, null, true, ROOM, "installed"],
    [UNDECLARED, null, true, null, "installed"],
    [RETIRED, null, false, ROOM, "installed"],
    [SPACED, WS, true, ROOM, "installed"],
    [DEMOTED, null, true, ROOM, "generated"],
    [MARKET, null, true, ROOM, "installed"],
    [HIJACKED, null, true, ROOM, "installed"],
    [OLD, null, true, ROOM, "installed"],
    [UNDECLARED_IN_BUNDLE, null, true, ROOM, "installed"],
    [COMMUNITY, null, true, ROOM, "installed"],
    [LOOSE, null, true, ROOM, "installed"],
  ];
  for (const [typeKey, workspaceId, active, writes, trust] of rows) {
    const key = typeKey.split(":")[2]!;
    const code =
      typeKey === HIJACKED || typeKey === MARKET
        ? "code:a market package's own"
        : `code:${key}`;
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, writes, trust_level)
       values ($1, $2, $3, 'frame', $4, $5, $6::jsonb, $7)`,
      [typeKey, workspaceId, key, code, active, writes, trust]
    );
  }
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
    await expect(claimRoomTicket(db, out.ticket, DOC_A)).resolves.toMatchObject(
      {
        userId: EDITOR,
        access: "edit",
        apiKeyId: null,
      }
    );
    // Replayed: refused.
    await expect(claimRoomTicket(db, out.ticket, DOC_A)).resolves.toBeNull();
  });

  it("the row is a session's: its cell and the asking Kratos session, no key", async () => {
    const before = await ticketCount();
    const kratosSessionId = randomUUID();
    const expiresAt = new Date(Date.now() + 86_400_000);
    const out = await session(EDITOR, {
      session: {
        id: kratosSessionId,
        active: true,
        expires_at: expiresAt.toISOString(),
        identity: { id: EDITOR, traits: { email: "e@x.test" } },
      },
    }).roomTicket({ documentId: DOC_A, forCell: CELL });
    expect(await ticketCount()).toBe(before + 1);
    // The claim the gate makes hands the socket its session to be bound to.
    await expect(
      claimRoomTicket(h.db as never, out.ticket, DOC_A)
    ).resolves.toEqual({
      userId: EDITOR,
      access: "edit",
      apiKeyId: null,
      kratosSessionId,
      sessionExpiresAt: expiresAt,
    });
    const { rows } = await q<{ api_key_id: string | null; for_cell: string }>(
      `select api_key_id, for_cell from realtime_room_tickets where kratos_session_id = $1`,
      [kratosSessionId]
    );
    expect(rows).toEqual([{ api_key_id: null, for_cell: CELL }]);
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
      MARKET,
      HIJACKED,
      OLD,
      UNDECLARED_IN_BUNDLE,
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

  it("a local pack's cell: a pod admin's ticket names the local cell; anyone else is refused", async () => {
    const LOCAL = "local:synap-renderers:document";
    const podAdminSpace = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings, system_slug) values ($1,'Pod admin',$2,'{}'::jsonb,'pod-admin')`,
      [podAdminSpace, EDITOR]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), podAdminSpace, EDITOR]
    );
    // A member who reads the document but is not a pod admin: refused, nothing minted.
    const before = await ticketCount();
    expect(
      await refusal(
        session(READER).roomTicket({ documentId: DOC_A, forCell: LOCAL })
      )
    ).toBe("ROOM_TICKET_LOCAL_CELL_NOT_ADMIN");
    expect(await ticketCount()).toBe(before);
    // The pod admin: a ticket, and its row names the LOCAL cell.
    const kratosSessionId = randomUUID();
    const out = await session(EDITOR, {
      session: {
        id: kratosSessionId,
        active: true,
        identity: { id: EDITOR, traits: { email: "e@x.test" } },
      },
    }).roomTicket({ documentId: DOC_A, forCell: LOCAL });
    expect(out).toMatchObject({ documentId: DOC_A, access: "edit" });
    const { rows } = await q<{ for_cell: string }>(
      `select for_cell from realtime_room_tickets where kratos_session_id = $1`,
      [kratosSessionId]
    );
    expect(rows).toEqual([{ for_cell: LOCAL }]);
    // A malformed local key is no local cell: the bundle rule refuses it.
    expect(
      await refusal(
        session(EDITOR).roomTicket({
          documentId: DOC_A,
          forCell: "local:nokey",
        })
      )
    ).toBe("ROOM_TICKET_CELL_UNDECLARED");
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
    // A Kratos session with no id: its socket could not be bound.
    expect(
      await refusal(
        session(EDITOR, {
          session: {
            active: true,
            identity: { id: EDITOR, traits: { email: "e@x.test" } },
          },
        }).roomTicket(ask)
      )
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

describe("realtime.presenceTicket: a session's ticket to its OWN /presence room", () => {
  it("is a presence row of this Kratos session: no document, cell or key, read only", async () => {
    const before = await ticketCount();
    const kratosSessionId = randomUUID();
    const expiresAt = new Date(Date.now() + 86_400_000);
    const out = await session(EDITOR, {
      session: {
        id: kratosSessionId,
        active: true,
        expires_at: expiresAt.toISOString(),
        identity: { id: EDITOR, traits: { email: "e@x.test" } },
      },
    }).presenceTicket();
    expect(out.userId).toBe(EDITOR);
    expect(out.ticket.startsWith("synap_pt_")).toBe(true);
    const ttl = new Date(out.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(ROOM_TICKET_TTL_MS - 5_000);
    expect(ttl).toBeLessThanOrEqual(ROOM_TICKET_TTL_MS);
    expect(await ticketCount()).toBe(before + 1);
    const { rows } = await q(
      `select kind, document_id, access, api_key_id, for_cell, user_id
         from realtime_room_tickets where kratos_session_id = $1`,
      [kratosSessionId]
    );
    expect(rows).toEqual([
      {
        kind: "presence",
        document_id: null,
        access: "read",
        api_key_id: null,
        for_cell: null,
        user_id: EDITOR,
      },
    ]);
    const db = h.db as never;
    // Never a room ticket, whatever document is named.
    await expect(claimRoomTicket(db, out.ticket, DOC_A)).resolves.toBeNull();
    // The /presence gate's claim: once, bound to the session that asked.
    await expect(claimPresenceTicket(db, out.ticket)).resolves.toEqual({
      userId: EDITOR,
      kratosSessionId,
      sessionExpiresAt: expiresAt,
    });
    await expect(claimPresenceTicket(db, out.ticket)).resolves.toBeNull();
  });

  it("presenceTicket refuses an agent, a key, a Hub caller and a device session", async () => {
    const before = await ticketCount();
    expect(
      await refusal(
        session(EDITOR, { agentUserId: randomUUID() }).presenceTicket()
      )
    ).toBe("PRESENCE_TICKET_AGENT");
    expect(
      await refusal(session(EDITOR, { keyType: "user_pat" }).presenceTicket())
    ).toBe("PRESENCE_TICKET_NOT_A_SESSION");
    expect(
      await refusal(session(EDITOR, { isHubProtocol: true }).presenceTicket())
    ).toBe("PRESENCE_TICKET_NOT_A_SESSION");
    // A Kratos session with no id: its socket could not be bound.
    expect(
      await refusal(
        session(EDITOR, {
          session: {
            active: true,
            identity: { id: EDITOR, traits: { email: "e@x.test" } },
          },
        }).presenceTicket()
      )
    ).toBe("PRESENCE_TICKET_NOT_A_SESSION");
    expect(
      await refusal(
        session(EDITOR, {
          sessionKind: "person_device",
          session: {
            id: randomUUID(),
            active: true,
            identity: { id: EDITOR, traits: { email: "e@x.test" } },
            device: { id: randomUUID(), clientId: "synap", authTime: null },
          },
        }).presenceTicket()
      )
    ).toBe("PRESENCE_TICKET_NOT_A_SESSION");
    expect(await ticketCount()).toBe(before);
  });

  it("has its own budget: the 61st ask in a minute is refused, the room ticket's untouched", async () => {
    const caller = session(BUSY_PRESENCE, { agentUserId: randomUUID() });
    for (let i = 0; i < 60; i++) {
      expect(await refusal(caller.presenceTicket())).toBe(
        "PRESENCE_TICKET_AGENT"
      );
    }
    expect(await refusal(caller.presenceTicket())).toBe("TOO_MANY_REQUESTS");
    // The room ticket door still counts this person from zero.
    expect(
      await refusal(caller.roomTicket({ documentId: DOC_A, forCell: CELL }))
    ).toBe("ROOM_TICKET_AGENT");
  });
});
