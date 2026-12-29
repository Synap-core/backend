/**
 * The cases of migration 0600, for its two tests: on PGlite
 * (`migrations-0600.pglite.test.ts`) and on a real pod's database, with every
 * constraint its migrations made (`__tests__/migration-0600.live.test.ts`).
 */
import { randomUUID } from "node:crypto";

export type Query = (
  sql: string,
  params?: unknown[]
) => Promise<Array<Record<string, unknown>>>;

export interface Case {
  name: string;
  /** Leaves the space. */
  leaves: boolean;
  /** The channel it is linked to; null = its conversation was unlinked. */
  channel?: "chat" | "dm" | "server" | null;
  relation?: string;
  home?: "space" | "other" | null;
  /** Kept in the space itself. */
  inSpace?: true;
  properties?: Record<string, unknown>;
  /** Stored by the one door (its ledger stamp). */
  stamped?: false;
  /** Its message names it. */
  named?: true;
  /** Its message was deleted. */
  messageGone?: true;
  /** It was there long before it was linked. */
  older?: true;
  /** Also in this channel's context. */
  alsoIn?: "room" | "notes";
}

const from = (sourceProvider: string) => ({ sourceProvider });

export const CASES: Case[] = [
  { name: "saved by a connector", leaves: true },
  { name: "of a direct message on Discord", leaves: true, channel: "dm" },
  { name: "of a message deleted since", leaves: true, messageGone: true },
  { name: "of a conversation unlinked since", leaves: true, channel: null },
  {
    name: "of one unlinked since, in the person's own thread too",
    leaves: true,
    channel: null,
    alsoIn: "notes",
  },
  {
    name: "older than the ledger, named by its message",
    leaves: true,
    properties: {},
    stamped: false,
    named: true,
  },
  {
    name: "older than the ledger, its message deleted since",
    leaves: true,
    properties: {},
    stamped: false,
    messageGone: true,
  },
  { name: "in the person's own thread too", leaves: true, alsoIn: "notes" },
  {
    name: "older than homes: only its document names the space",
    leaves: true,
    home: null,
  },
  { name: "of a server room", leaves: false, channel: "server" },
  {
    name: "from Discord, unlinked: server or private, nobody can tell",
    leaves: false,
    channel: null,
    properties: from("discord"),
  },
  {
    name: "a generated picture brought in later",
    leaves: false,
    channel: null,
    properties: from("fal.ai"),
  },
  {
    name: "an ordinary upload",
    leaves: false,
    channel: null,
    properties: {},
    stamped: false,
  },
  { name: "given another home", leaves: false, home: "other" },
  { name: "moved into a space", leaves: false, inSpace: true, home: null },
  {
    name: "stored by an agent first, met again in a message",
    leaves: false,
    properties: {},
    named: true,
  },
  {
    name: "uploaded long before, linked to a message deleted since",
    leaves: false,
    properties: {},
    stamped: false,
    messageGone: true,
    older: true,
  },
  {
    name: "attached by a person, not arrived",
    leaves: false,
    relation: "used_as_context",
    properties: {},
    stamped: false,
    named: true,
  },
  { name: "in a room of the space too", leaves: false, alsoIn: "room" },
];

export interface Seeded {
  owner: string;
  space: string;
  other: string;
  /** File id to its case. */
  files: Map<string, Case>;
}

/** One person, two spaces, five channels, and one file per case. */
export async function seedConversationFiles(q: Query): Promise<Seeded> {
  const owner = randomUUID();
  const space = randomUUID();
  const other = randomUUID();
  const channels = {
    chat: randomUUID(),
    dm: randomUUID(),
    server: randomUUID(),
    room: randomUUID(),
    notes: randomUUID(),
  };
  await q(
    `INSERT INTO users (id, email, name, user_type) VALUES ($1, $2, 'Ana', 'human')`,
    [owner, `${owner}@x.test`]
  );
  for (const [id, name] of [
    [space, "Clients 0600"],
    [other, "Other 0600"],
  ])
    await q(`INSERT INTO workspaces (id, name, owner_id) VALUES ($1, $2, $3)`, [
      id,
      name,
      owner,
    ]);
  for (const [id, type, source, metadata] of [
    [channels.chat, "external", "telegram", {}],
    [channels.server, "external", "discord", { external: { guildId: "g" } }],
    [channels.dm, "external", "discord", { external: { kind: "dm" } }],
    [channels.room, "group", null, {}],
    [channels.notes, "thread", null, {}],
  ] as const)
    await q(
      `INSERT INTO channels (id, user_id, workspace_id, channel_type, external_source, external_id, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        id,
        owner,
        space,
        type,
        source,
        source ? `0600-${id}` : null,
        JSON.stringify(metadata),
      ]
    );
  const files = new Map<string, Case>();
  for (const c of CASES) {
    const [file, document, message] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    files.set(file, c);
    await q(
      `INSERT INTO documents (id, user_id, workspace_id, title, type, metadata) VALUES ($1, $2, $3, $4, 'file', $5::jsonb)`,
      [
        document,
        owner,
        space,
        c.name,
        JSON.stringify(
          c.stamped === false ? {} : { heldMedia: { sha256: "ab" } }
        ),
      ]
    );
    const home = c.home === null ? null : c.home === "other" ? other : space;
    await q(
      `INSERT INTO entities (id, user_id, type, title, document_id, workspace_id, home_workspace_id, properties, system_data, created_at)
       VALUES ($1, $2, 'file', $3, $4, $5, $6, $7::jsonb, '{"kept":true}'::jsonb, now() - ($8::text)::interval)`,
      [
        file,
        owner,
        c.name,
        document,
        c.inSpace ? space : null,
        home,
        JSON.stringify(c.properties ?? from("telegram")),
        c.older ? "9 days" : "0 days",
      ]
    );
    const channel = c.channel === null ? null : channels[c.channel ?? "chat"];
    if (channel && !c.messageGone)
      await q(
        `INSERT INTO messages (id, channel_id, user_id, role, content, hash, metadata) VALUES ($1, $2, $3, 'user', 'hi', $4, $5::jsonb)`,
        [
          message,
          channel,
          owner,
          `0600-${message}`,
          JSON.stringify(c.named ? { attachments: [{ entityId: file }] } : {}),
        ]
      );
    const links: Array<[string, string, string | null]> = [];
    if (channel)
      links.push([
        channel,
        c.relation ?? "referenced",
        c.messageGone ? null : message,
      ]);
    if (c.alsoIn) links.push([channels[c.alsoIn], "used_as_context", null]);
    for (const [to, relation, source] of links)
      await q(
        `INSERT INTO channel_context_items (id, channel_id, object_type, object_id, relationship_type, source_message_id, user_id, created_at) VALUES ($1, $2, 'entity', $3, $4, $5, $6, now())`,
        [randomUUID(), to, file, relation, source, owner]
      );
    await q(
      `INSERT INTO events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id) VALUES ($1, now(), 'entities.create.completed', $2, 'entity', $3::jsonb, $4, $5)`,
      [
        randomUUID(),
        file,
        JSON.stringify({ title: c.name, workspaceId: space }),
        owner,
        space,
      ]
    );
  }
  return { owner, space, other, files };
}

/** What the migration must leave of each file, and what it is now. */
export async function filesNow(q: Query, s: Seeded) {
  const now: Record<string, unknown> = {};
  const expected: Record<string, unknown> = {};
  for (const [id, c] of s.files) {
    const [row] = await q(
      `SELECT e.title, e.workspace_id::text AS space, e.home_workspace_id::text AS home, d.workspace_id::text AS document,
              e.system_data ->> 'kept' AS kept,
              e.system_data #>> '{leftSpace,home}' AS left_home,
              e.system_data #>> '{leftSpace,documentSpace}' AS left_document,
              coalesce(v.workspace_id, v.data ->> 'workspaceId') AS event
         FROM entities e JOIN documents d ON d.id = e.document_id
         JOIN events v ON v.subject_id = e.id::text AND v.subject_type = 'entity'
        WHERE e.id = $1`,
      [id]
    );
    const home =
      c.home === null ? null : c.home === "other" ? s.other : s.space;
    now[c.name] = row;
    expected[c.name] = {
      title: c.name,
      kept: "true",
      space: c.inSpace ? s.space : null,
      ...(c.leaves
        ? {
            home: null,
            document: null,
            event: null,
            left_home: home,
            left_document: s.space,
          }
        : {
            home,
            document: s.space,
            event: s.space,
            left_home: null,
            left_document: null,
          }),
    };
  }
  return { now, expected };
}

/** How many of the cases leave. */
export const LEAVING = CASES.filter((c) => c.leaves).length;

/** Its person puts one back, the way every door does it: its home. */
export async function putBack(q: Query, s: Seeded): Promise<string> {
  const [id] = [...s.files].find(([, c]) => c.leaves)!;
  await q(`UPDATE entities SET home_workspace_id = $2 WHERE id = $1`, [
    id,
    s.space,
  ]);
  return id;
}

export const homeOf = async (q: Query, id: string) =>
  (
    await q(
      `SELECT home_workspace_id::text AS home FROM entities WHERE id = $1`,
      [id]
    )
  )[0]!.home;

/** The one word the owner is told, and how many times. */
export const toldTo = (q: Query, owner: string) =>
  q(
    `SELECT type, body FROM notifications WHERE user_id = $1 AND group_key = 'conversation-files-closed'`,
    [owner]
  );
