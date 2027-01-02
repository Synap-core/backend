/**
 * COMMENTS IN THE OBJECT'S ONE ROOM (Documents v2, founder model 2026-09-25/26)
 * — driven through the REAL comments door, the REAL object-room mint
 * (`ChannelRepository.ensureObjectChannel` + the 0279 unique index), the REAL
 * channel read rule (`channelVisibilityWhere` branch 5, fed by the registered
 * `documents` VisibilityRule) and the REAL message door, on PGlite.
 *
 * Pinned:
 *   - the write floor is READ access (V2): a viewer comments, a stranger gets
 *     NOT_FOUND and no room is minted for them;
 *   - another member OPENS the thread (the old owner-private THREAD answered
 *     NOT_FOUND): room visible, messages readable through the channel door;
 *   - the room follows the OBJECT, never "pod-wide by accident": a private
 *     pod-wide document's room is invisible to other pod users;
 *   - the channel SHOWS the comment (anchored root, `parent_id` replies);
 *   - resolve: counts move; author or editor only; idempotent;
 *   - ONE room under concurrent ensure (the race);
 *   - realtime: `comments:changed` on post and on resolve;
 *   - a reply tells the thread's author (`comment.reply`), not the replier;
 *   - the private "Ask AI" thread is a SUB_THREAD of the room, private.
 *
 * What this CANNOT see: production Postgres constraints beyond the 0279 index
 * (tables are generated from the Drizzle definitions, defaults included).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  emits: [] as Array<{ event: string; data: Record<string, unknown> }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    getDb: async () => drizzle(client, { schema }),
    // The event log is not what this file pins.
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: (o: { event: string; data: Record<string, unknown> }) =>
    h.emits.push({ event: o.event, data: o.data }),
}));

import { getTableConfig, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import { is, SQL } from "drizzle-orm";
import * as schema from "@synap/database/schema";
import { db, ChannelRepository } from "@synap/database";
import {
  listObjectComments,
  postComment,
  setCommentResolved,
} from "./comments.js";
import { ensurePrivateObjectThread } from "./object-channel.js";
import {
  canUserSeeChannel,
  listChannelAudienceUserIds,
} from "../../utils/channel-visibility.js";
import { queryChannelMessages } from "../../utils/query-channel-messages.js";
import { commentsRouter } from "../../routers/comments.js";
import { buildHandlers } from "../../routers/mcp/handlers/build.js";
import { readHandlers } from "../../routers/mcp/handlers/read.js";
import { parseToolArgs } from "../../routers/mcp/define-tool.js";
import { registerCommentsRoutes } from "../../routers/hub-protocol/rest/comments.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { OpenAPIHono } from "@hono/zod-openapi";
import { runWithGrant } from "@synap/database";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";

const OWNER = "owner-1";
const EDITOR = "ws-editor";
const VIEWER = "ws-viewer";
const STRANGER = "stranger";
const POD_MEMBER = "pod-member";

const WS = randomUUID();
const WS_DOC = randomUUID();
const POD_DOC = randomUUID();
const RACE_DOC = randomUUID();
const LEGACY_DOC = randomUUID();
const ENTITY = randomUUID();
// A pod-wide entity faceted into TWO workspaces: readable by members of both.
const SHARED_ENTITY = randomUUID();
const WS_X = randomUUID();
const WS_Y = randomUUID();
const READER_X = "reader-x";
const READER_Y = "reader-y";
const PROJECT = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
const dialect = new PgDialect();

function defaultFor(c: {
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
}): string {
  if (!c.hasDefault || c.default === undefined) return "";
  const d = c.default;
  if (is(d, SQL)) return ` default ${dialect.sqlToQuery(d).sql}`;
  if (typeof d === "boolean" || typeof d === "number") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (c.getSQLType().startsWith("json")) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const dflt = BASIC.test(t) ? defaultFor(c) : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${dflt}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
}

const docAnchor = (documentId: string, extra: Record<string, unknown> = {}) =>
  ({ kind: "document", documentId, ...extra }) as const;

async function roomOf(documentId: string): Promise<string[]> {
  const { rows } = await q<{ id: string }>(
    `select id from channels where context_object_type='document' and context_object_id=$1 and channel_type='group' and status='active'`,
    [documentId]
  );
  return rows.map((r) => r.id);
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  // The one-room arbiter, from the migration that last set it (never a restatement).
  const here = dirname(fileURLToPath(import.meta.url));
  const migration = readFileSync(
    join(here, "../../../../database/migrations/0624_view_rooms.sql"),
    "utf8"
  );
  const index = migration.match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "channels_object_room_lens_uniq"[\s\S]*?;/
  );
  expect(index, "0624 declares the object-room index").not.toBeNull();
  await h.client!.exec(index![0]);

  for (const [id, name] of [
    [OWNER, "Olive Owner"],
    [EDITOR, "Eddie Editor"],
    [VIEWER, "Vera Viewer"],
    [STRANGER, "Sam Stranger"],
    [POD_MEMBER, "Pat Member"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,'human')`,
      [id, `${id}@x.test`, name]
    );
  }
  await q(`insert into workspaces (id, name, owner_id) values ($1,'WS',$2)`, [
    WS,
    OWNER,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor'),($6,$2,$7,'viewer')`,
    [randomUUID(), WS, OWNER, randomUUID(), EDITOR, randomUUID(), VIEWER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner'),($3,$4,'member')`,
    [randomUUID(), OWNER, randomUUID(), POD_MEMBER]
  );
  for (const [id, ws] of [
    [WS_DOC, WS],
    [POD_DOC, null],
    [RACE_DOC, WS],
    [LEGACY_DOC, WS],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,'Plan','markdown',1,1)`,
      [id, OWNER, ws]
    );
  }
  // An entity filed into ONE project (rung 4 of the project ladder).
  await q(
    `insert into entities (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Acme','company')`,
    [ENTITY, OWNER, WS]
  );
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,$5,'belongs_to_project')`,
    [randomUUID(), OWNER, WS, ENTITY, PROJECT]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'X',$3),($2,'Y',$3)`,
    [WS_X, WS_Y, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor'),($4,$5,$6,'editor')`,
    [randomUUID(), WS_X, READER_X, randomUUID(), WS_Y, READER_Y]
  );
  for (const [id, name] of [
    [READER_X, "Xena Reader"],
    [READER_Y, "Yuri Reader"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,'human')`,
      [id, `${id}@x.test`, name]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, title, type) values ($1,$2,null,'Globex','company')`,
    [SHARED_ENTITY, OWNER]
  );
  await q(
    `insert into entity_facets (id, entity_id, workspace_id, deleted_at) values ($1,$2,$3,null),($4,$2,$5,null)`,
    [randomUUID(), SHARED_ENTITY, WS_X, randomUUID(), WS_Y]
  );
}, 60_000);

describe("a comment is an anchored message in the object's ONE room", () => {
  it("write floor = READ access: a viewer comments; a stranger gets NOT_FOUND and mints nothing", async () => {
    expect(
      await codeOf(
        postComment({
          userId: STRANGER,
          anchor: docAnchor(WS_DOC),
          content: "let me in",
        })
      )
    ).toBe("NOT_FOUND");
    expect(await roomOf(WS_DOC)).toEqual([]);

    const posted = await postComment({
      userId: VIEWER,
      anchor: docAnchor(WS_DOC, {
        blockRef: { kind: "heading", text: "Plan", occurrence: 0 },
        offset: { start: 0, end: 6 },
      }),
      content: "Is this the final plan?",
    });
    expect(posted.ackState).toBe("applied");
    expect(await roomOf(WS_DOC)).toEqual([posted.channelId]);
  });

  it("another member OPENS the thread (the old owner-private thread answered NOT_FOUND)", async () => {
    const [room] = await roomOf(WS_DOC);
    expect(await canUserSeeChannel(db, room, EDITOR)).toBe(true);
    const rows = await queryChannelMessages(db, {
      channelId: room,
      userId: EDITOR,
      order: "asc",
    });
    expect(rows.map((r) => r.content)).toContain("Is this the final plan?");
    const listing = await listObjectComments({
      userId: EDITOR,
      object: { type: "document", id: WS_DOC },
      state: "open",
    });
    expect(listing.threads.map((t) => t.content)).toEqual([
      "Is this the final plan?",
    ]);
    // …and the stranger still cannot, through any door.
    expect(await canUserSeeChannel(db, room, STRANGER)).toBe(false);
    expect(
      await codeOf(
        queryChannelMessages(db, {
          channelId: room,
          userId: STRANGER,
          order: "asc",
        })
      )
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        listObjectComments({
          userId: STRANGER,
          object: { type: "document", id: WS_DOC },
          state: "open",
        })
      )
    ).toBe("NOT_FOUND");
  });

  it("the room follows the OBJECT — a private pod-wide document's room is not pod-wide by accident", async () => {
    const posted = await postComment({
      userId: OWNER,
      anchor: docAnchor(POD_DOC),
      content: "note to self",
    });
    for (const other of [POD_MEMBER, EDITOR, VIEWER]) {
      expect(await canUserSeeChannel(db, posted.channelId, other)).toBe(false);
    }
    expect(await canUserSeeChannel(db, posted.channelId, OWNER)).toBe(true);
    expect(
      (await listChannelAudienceUserIds(db, posted.channelId)).sort()
    ).toEqual([OWNER]);
    // The workspace document's room: exactly its readers.
    const [wsRoom] = await roomOf(WS_DOC);
    expect((await listChannelAudienceUserIds(db, wsRoom)).sort()).toEqual(
      [EDITOR, OWNER, VIEWER].sort()
    );
  });

  it("the channel SHOWS the comment: an anchored root, and replies under it", async () => {
    const root = await postComment({
      userId: EDITOR,
      anchor: docAnchor(WS_DOC, { quote: "ship on Friday" }),
      content: "Friday is tight",
    });
    const reply = await postComment({
      userId: VIEWER,
      parentId: root.messageId,
      content: "Agreed",
    });
    // A reply to a REPLY joins the root.
    const nested = await postComment({
      userId: OWNER,
      parentId: reply.messageId,
      content: "Monday then",
    });
    expect(reply.rootId).toBe(root.messageId);
    expect(nested.rootId).toBe(root.messageId);

    const { rows } = await q<{
      id: string;
      parent_id: string | null;
      message_category: string;
      metadata: { anchor?: { quote?: string } } | null;
    }>(
      `select id, parent_id, message_category, metadata from messages where channel_id=$1`,
      [root.channelId]
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(root.messageId)?.metadata?.anchor?.quote).toBe(
      "ship on Friday"
    );
    expect(byId.get(root.messageId)?.message_category).toBe("comment");
    expect(byId.get(reply.messageId)?.parent_id).toBe(root.messageId);
    expect(byId.get(nested.messageId)?.parent_id).toBe(root.messageId);

    const listing = await listObjectComments({
      userId: VIEWER,
      object: { type: "document", id: WS_DOC },
      state: "open",
    });
    const thread = listing.threads.find((t) => t.id === root.messageId)!;
    expect(thread.replyCount).toBe(2);
    expect(thread.replies.map((r) => r.content)).toEqual([
      "Agreed",
      "Monday then",
    ]);
    // Realtime: every post told the room's readers.
    expect(
      h.emits.filter(
        (e) =>
          e.event === "comments:changed" && e.data.rootId === root.messageId
      ).length
    ).toBe(3);
  });

  it("a reply tells the thread's author, never the replier", async () => {
    const { rows } = await q<{ user_id: string; type: string }>(
      `select user_id, type from notifications where type='comment.reply'`
    );
    // EDITOR's thread got two replies (VIEWER, OWNER) → EDITOR told twice.
    expect(rows.map((r) => r.user_id)).toEqual([EDITOR, EDITOR]);
  });

  it("a reply tells the thread's author while they read the object", async () => {
    const told = async () =>
      (
        await q(
          `select 1 from notifications where type = 'comment.reply' and user_id = $1`,
          [EDITOR]
        )
      ).rows.length;
    const { rows: threads } = await q<{ id: string }>(
      `select id from messages where user_id = $1 and parent_id is null and channel_id = $2`,
      [EDITOR, (await roomOf(WS_DOC))[0]]
    );
    const before = await told();
    const reply = (content: string) =>
      postComment({
        userId: OWNER,
        parentId: threads[0]!.id,
        content,
      });
    const { rows: seat } = await q<{ id: string }>(
      `delete from workspace_members where user_id = $1 and workspace_id = $2 returning id`,
      [EDITOR, WS]
    );
    await reply("while away");
    expect(await told()).toBe(before);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [seat[0]!.id, WS, EDITOR]
    );
    await reply("welcome back");
    expect(await told()).toBe(before + 1);
  });

  it("an @mention reaches a READER of the document, never someone it excludes", async () => {
    await postComment({
      userId: OWNER,
      anchor: docAnchor(WS_DOC),
      content: "@vera and @sam please look",
    });
    const { rows } = await q<{ user_id: string }>(
      `select user_id from notifications where type='chat.mention'`
    );
    expect(rows.map((r) => r.user_id)).toEqual([VIEWER]);
  });

  it("resolve: counts move; author or editor only; idempotent", async () => {
    const object = { type: "document" as const, id: WS_DOC };
    const before = await listObjectComments({
      userId: VIEWER,
      object,
      state: "open",
    });
    const viewersThread = before.threads.find(
      (t) => t.content === "Is this the final plan?"
    )!;
    const editorsThread = before.threads.find(
      (t) => t.content === "Friday is tight"
    )!;

    // The listing reports the SAME rule the door enforces.
    expect(viewersThread.canResolve).toBe(true);
    expect(editorsThread.canResolve).toBe(false);
    const asEditor = await listObjectComments({
      userId: EDITOR,
      object,
      state: "open",
    });
    expect(asEditor.threads.every((t) => t.canResolve)).toBe(true);
    // A viewer may not resolve someone else's thread.
    expect(
      await codeOf(
        setCommentResolved({
          userId: VIEWER,
          messageId: editorsThread.id,
          resolved: true,
        })
      )
    ).toBe("FORBIDDEN");
    // …but may resolve their own (by a REPLY id too — it resolves the root).
    const own = await setCommentResolved({
      userId: VIEWER,
      messageId: viewersThread.id,
      resolved: true,
    });
    expect(own.changed).toBe(true);
    // An editor resolves anyone's.
    await setCommentResolved({
      userId: EDITOR,
      messageId: editorsThread.replies[0].id,
      resolved: true,
    });
    const again = await setCommentResolved({
      userId: EDITOR,
      messageId: editorsThread.id,
      resolved: true,
    });
    expect(again.changed).toBe(false);

    const after = await listObjectComments({
      userId: VIEWER,
      object,
      state: "resolved",
    });
    expect(after.counts).toEqual({
      open: before.counts.open - 2,
      resolved: before.counts.resolved + 2,
    });
    expect(after.threads.map((t) => t.id).sort()).toEqual(
      [viewersThread.id, editorsThread.id].sort()
    );
    expect(after.threads[0].resolvedBy).toBeTruthy();

    // Re-open.
    await setCommentResolved({
      userId: VIEWER,
      messageId: viewersThread.id,
      resolved: false,
    });
    const reopened = await listObjectComments({
      userId: VIEWER,
      object,
      state: "open",
    });
    expect(reopened.counts.open).toBe(before.counts.open - 1);
    expect(h.emits.some((e) => e.data.rootId === viewersThread.id)).toBe(true);
  });

  it("ONE room under concurrent ensure (the race)", async () => {
    const repo = new ChannelRepository(db);
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        repo.ensureObjectChannel({ type: "document", id: RACE_DOC })
      )
    );
    const ids = new Set(results.map((r) => r!.channel.id));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r!.created).length).toBe(1);
    expect(await roomOf(RACE_DOC)).toEqual([...ids]);
  });

  it("PROJECT LENS (rung 4): a private thread about an ENTITY takes its sole project; one about a DOCUMENT never feeds the entity rung", async () => {
    const aboutEntity = await ensurePrivateObjectThread({
      userId: EDITOR,
      ref: { type: "entity", id: ENTITY },
    });
    expect(aboutEntity.projectId).toBe(PROJECT);
    expect(aboutEntity.channelType).toBe("sub_thread");
    const aboutDoc = await ensurePrivateObjectThread({
      userId: EDITOR,
      ref: { type: "document", id: WS_DOC },
    });
    expect(aboutDoc.projectId).toBeNull();
  });

  it("the private 'Ask AI' thread is a SUB_THREAD of the room, private to its owner; a legacy thread is adopted", async () => {
    const legacyId = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, status) values ($1,$2,$3,'thread','document',$4,'active')`,
      [legacyId, VIEWER, WS, LEGACY_DOC]
    );
    const adopted = await ensurePrivateObjectThread({
      userId: VIEWER,
      ref: { type: "document", id: LEGACY_DOC },
    });
    expect(adopted.id).toBe(legacyId);
    expect(adopted.channelType).toBe("sub_thread");
    const [room] = await roomOf(LEGACY_DOC);
    expect(adopted.parentChannelId).toBe(room);

    const mine = await ensurePrivateObjectThread({
      userId: EDITOR,
      ref: { type: "document", id: LEGACY_DOC },
    });
    expect(mine.id).not.toBe(legacyId);
    expect(mine.parentChannelId).toBe(room);
    expect(await canUserSeeChannel(db, mine.id, EDITOR)).toBe(true);
    expect(await canUserSeeChannel(db, mine.id, VIEWER)).toBe(false);
    // Idempotent.
    const again = await ensurePrivateObjectThread({
      userId: EDITOR,
      ref: { type: "document", id: LEGACY_DOC },
    });
    expect(again.id).toBe(mine.id);
    // A stranger gets no thread about a document they cannot read.
    expect(
      await codeOf(
        ensurePrivateObjectThread({
          userId: STRANGER,
          ref: { type: "document", id: LEGACY_DOC },
        })
      )
    ).toBe("NOT_FOUND");
  });

  it("RECAP LENS: a recap written in workspace Y is NOT visible to a reader in workspace X; a pod-wide recap IS visible to the entity's readers", async () => {
    // Both readers can read the entity itself (the precondition).
    for (const reader of [READER_X, READER_Y]) {
      expect(
        (
          await listObjectComments({
            userId: reader,
            object: { type: "entity", id: SHARED_ENTITY },
            state: "open",
          })
        ).channelId
      ).toBeNull();
    }
    const repo = new ChannelRepository(db);
    const recapY = await repo.ensureObjectChannel({
      type: "entity",
      id: SHARED_ENTITY,
      workspaceId: WS_Y,
    });
    const shared = await repo.ensureObjectChannel({
      type: "entity",
      id: SHARED_ENTITY,
    });
    // ONE key rule, two shapes: two rooms, each deduped on its own key.
    expect(recapY!.channel.id).not.toBe(shared!.channel.id);
    expect(
      (await repo.ensureObjectChannel({
        type: "entity",
        id: SHARED_ENTITY,
        workspaceId: WS_Y,
      }))!.channel.id
    ).toBe(recapY!.channel.id);

    expect(await canUserSeeChannel(db, recapY!.channel.id, READER_Y)).toBe(
      true
    );
    expect(await canUserSeeChannel(db, recapY!.channel.id, READER_X)).toBe(
      false
    );
    expect(await canUserSeeChannel(db, shared!.channel.id, READER_X)).toBe(
      true
    );
    expect(await canUserSeeChannel(db, shared!.channel.id, READER_Y)).toBe(
      true
    );
    expect(
      await listChannelAudienceUserIds(db, recapY!.channel.id)
    ).not.toContain(READER_X);

    // Comments always land in the SHARED room, never the recap lens.
    const posted = await postComment({
      userId: READER_X,
      anchor: { kind: "entity", entityId: SHARED_ENTITY },
      content: "Renewal is in March",
    });
    expect(posted.channelId).toBe(shared!.channel.id);
  });
});

/**
 * A PIN'S PLACE (plan 48854969 §10.1): an entity comment may carry
 * `anchor.locator` (a design frame/block or a story, viewport, point, the
 * content version seen, a screenshot file). Written and read back through
 * every door that takes an entity comment: tRPC `comments.*`, the MCP
 * `synap_post_message` comment path, and the channel read
 * (`queryChannelMessages`, behind `getMessages` / `synap_get_thread_context`).
 * Resolving a pin is the thread's existing resolve state, not a second store.
 */
describe("a comment on a saved view", () => {
  const WS_VIEW = randomUUID();
  const MY_VIEW = randomUUID();
  const viewAnchor = (viewId: string) => ({ kind: "view", viewId }) as const;
  const viewRooms = async (viewId: string) =>
    (
      await q<{ id: string; status: string }>(
        `select id, status from channels where context_object_type='view' and context_object_id=$1 and channel_type='group'`,
        [viewId]
      )
    ).rows;

  beforeAll(async () => {
    for (const [id, ws] of [
      [WS_VIEW, WS],
      [MY_VIEW, null],
    ] as const) {
      await q(
        `insert into views (id, user_id, workspace_id, name, type) values ($1,$2,$3,'Roadmap','kanban')`,
        [id, OWNER, ws]
      );
    }
  });

  it("who reads the view comments on it and reads its conversation; a stranger does neither, and mints nothing", async () => {
    expect(
      await codeOf(
        postComment({
          userId: STRANGER,
          anchor: viewAnchor(WS_VIEW),
          content: "let me in",
        })
      )
    ).toBe("NOT_FOUND");
    expect(await viewRooms(WS_VIEW)).toEqual([]);

    const shot = randomUUID();
    const posted = await postComment({
      userId: VIEWER,
      anchor: { ...viewAnchor(WS_VIEW), screenshot: shot },
      content: "The last column is cut",
    });
    expect(posted.object).toEqual({ type: "view", id: WS_VIEW });
    expect(await canUserSeeChannel(db, posted.channelId, EDITOR)).toBe(true);
    expect(await canUserSeeChannel(db, posted.channelId, STRANGER)).toBe(false);

    const listing = await listObjectComments({
      userId: EDITOR,
      object: { type: "view", id: WS_VIEW },
      state: "open",
    });
    expect(listing.threads.map((t) => [t.content, t.anchor])).toEqual([
      [
        "The last column is cut",
        { kind: "view", viewId: WS_VIEW, screenshot: shot },
      ],
    ]);
    expect(
      await codeOf(
        listObjectComments({
          userId: STRANGER,
          object: { type: "view", id: WS_VIEW },
          state: "open",
        })
      )
    ).toBe("NOT_FOUND");
  });

  it("a personal view's conversation is its owner's alone", async () => {
    const posted = await postComment({
      userId: OWNER,
      anchor: viewAnchor(MY_VIEW),
      content: "note to self",
    });
    for (const other of [POD_MEMBER, EDITOR, VIEWER]) {
      expect(await canUserSeeChannel(db, posted.channelId, other)).toBe(false);
    }
    expect(await canUserSeeChannel(db, posted.channelId, OWNER)).toBe(true);
  });

  it("two first comments at once share ONE room", async () => {
    const id = randomUUID();
    await q(
      `insert into views (id, user_id, workspace_id, name, type) values ($1,$2,$3,'Race','table')`,
      [id, OWNER, WS]
    );
    const [a, b] = await Promise.all(
      [OWNER, EDITOR].map((userId) =>
        postComment({ userId, anchor: viewAnchor(id), content: "first" })
      )
    );
    expect(a!.channelId).toBe(b!.channelId);
    expect(await viewRooms(id)).toHaveLength(1);
  });

  it("a reader does not resolve another person's comment; who may edit the view does", async () => {
    const posted = await postComment({
      userId: OWNER,
      anchor: viewAnchor(WS_VIEW),
      content: "Too many colours",
    });
    const resolve = (userId: string) =>
      codeOf(
        setCommentResolved({
          userId,
          messageId: posted.messageId,
          resolved: true,
        })
      );
    expect(await resolve(VIEWER)).toBe("FORBIDDEN");
    expect(await resolve(EDITOR)).toBe("OK");
  });
});

describe("an entity comment pinned to an exact place (locator)", () => {
  const FILE = randomUUID();
  const designPin = {
    surface: "design" as const,
    frameId: "frame-home",
    blockId: "block-hero",
    viewport: "tablet" as const,
    point: { x: 0.4, y: 0.6 },
    contentVersion: "rev-7",
    screenshot: FILE,
  };
  const storyPin = {
    surface: "story" as const,
    storyId: "pages-home--default",
    viewport: "phone" as const,
    point: { x: 1, y: 0 },
    contentVersion: "sha256:0f00ba",
  };
  const entityPin = (locator: unknown) =>
    ({ kind: "entity", entityId: ENTITY, locator }) as never;
  const trpcAs = (userId: string) =>
    commentsRouter.createCaller({
      authenticated: true,
      userId,
      workspaceId: null,
    } as never);
  const mcpPost = (args: Record<string, unknown>) =>
    buildHandlers.synap_post_message!({
      toolName: "synap_post_message",
      args,
      userId: EDITOR,
      apiKeyScopes: ["mcp.read", "mcp.write"],
    } as never);
  const entityRoot = async (messageId: string) => {
    const { rows } = await q<{ metadata: { anchor?: unknown } | null }>(
      `select metadata from messages where id=$1`,
      [messageId]
    );
    return rows[0]?.metadata?.anchor;
  };
  const messageCount = async () =>
    Number(
      (await q<{ n: string }>(`select count(*)::text as n from messages`))
        .rows[0]!.n
    );

  it("tRPC: a design pin is written, listed back unchanged, and resolved through the thread's resolve state", async () => {
    const posted = await trpcAs(EDITOR).create({
      anchor: { kind: "entity", entityId: ENTITY, locator: designPin },
      content: "This hero crops on tablet",
    });
    expect(await entityRoot(posted.messageId)).toEqual({
      kind: "entity",
      entityId: ENTITY,
      locator: designPin,
    });

    const open = await trpcAs(VIEWER).list({
      object: { type: "entity", id: ENTITY },
      state: "open",
    });
    const thread = open.threads.find((t) => t.id === posted.messageId)!;
    expect(thread.anchor).toEqual({
      kind: "entity",
      entityId: ENTITY,
      locator: designPin,
    });

    const resolved = await trpcAs(EDITOR).setResolved({
      messageId: posted.messageId,
      resolved: true,
    });
    expect(resolved.changed).toBe(true);
    const done = await trpcAs(VIEWER).list({
      object: { type: "entity", id: ENTITY },
      state: "resolved",
    });
    const pin = done.threads.find((t) => t.id === posted.messageId)!;
    expect(pin.resolvedBy).toBe(EDITOR);
    expect(pin.anchor).toEqual({
      kind: "entity",
      entityId: ENTITY,
      locator: designPin,
    });
    const stillOpen = await trpcAs(VIEWER).list({
      object: { type: "entity", id: ENTITY },
      state: "open",
    });
    expect(stillOpen.threads.map((t) => t.id)).not.toContain(posted.messageId);
  });

  it("MCP: a story pin posted through synap_post_message reads back through the channel door", async () => {
    const res = await mcpPost({
      content: "The CTA wraps on phone",
      comment: {
        anchor: { kind: "entity", entityId: ENTITY, locator: storyPin },
      },
    });
    expect(res.isError).toBeFalsy();
    const body = JSON.parse((res.content[0] as { text: string }).text) as {
      messageId: string;
      channelId: string;
    };

    const rows = await queryChannelMessages(db, {
      channelId: body.channelId,
      userId: VIEWER,
      order: "asc",
    });
    const row = rows.find((r) => r.id === body.messageId)!;
    expect((row.metadata as { anchor?: unknown } | null)?.anchor).toEqual({
      kind: "entity",
      entityId: ENTITY,
      locator: storyPin,
    });

    const listing = await listObjectComments({
      userId: VIEWER,
      object: { type: "entity", id: ENTITY },
      state: "open",
    });
    expect(
      listing.threads.find((t) => t.id === body.messageId)?.anchor
    ).toEqual({ kind: "entity", entityId: ENTITY, locator: storyPin });
  });

  // The path that files the ask is pinned in `document-question.pglite.test.ts`;
  // here, what may not ask: a person's key, and a reply.
  it.each([
    ["without an agent key", { anchor: { kind: "entity", entityId: ENTITY } }],
    ["as a reply", { replyTo: "00000000-0000-4000-8000-000000000000" }],
  ])(
    "MCP: a question in a comment %s is refused, never posted as plain speech",
    async (_name, comment) => {
      const before = await messageCount();
      const res = await mcpPost({
        content: "Ship it?",
        comment,
        kind: "question",
      });
      expect(res.isError).toBe(true);
      expect((res.content[0] as { text: string }).text).toContain(
        "a question in a comment starts a thread"
      );
      expect(await messageCount()).toBe(before);
    }
  );

  it("an invalid locator is refused on every door, names the bad field, and writes nothing", async () => {
    const before = await messageCount();
    const offFrame = { ...designPin, point: { x: 1.5, y: 0.5 } };
    const both = { ...designPin, storyId: "pages-home--default" };

    // The one service (both doors' write path): BAD_REQUEST + the field.
    const viaService = await postComment({
      userId: EDITOR,
      anchor: entityPin(offFrame),
      content: "off the frame",
    }).catch((e: unknown) => e as { code?: string; message?: string });
    expect((viaService as { code?: string }).code).toBe("BAD_REQUEST");
    expect((viaService as { message?: string }).message).toMatch(
      /^Invalid comment anchor: locator\.point\.x: point\.x is a fraction of the frame, from 0 to 1/
    );

    // tRPC refuses at its input.
    expect(
      await codeOf(
        trpcAs(EDITOR).create({
          anchor: entityPin(both),
          content: "frame and story",
        })
      )
    ).toBe("BAD_REQUEST");

    // MCP: the door hands the JSON straight to the service, which refuses it.
    const viaMcp = await mcpPost({
      content: "too long",
      comment: {
        anchor: entityPin({ ...designPin, frameId: "f".repeat(201) }),
      },
    }).catch((e: unknown) => e as { code?: string; message?: string });
    expect((viaMcp as { code?: string }).code).toBe("BAD_REQUEST");
    expect((viaMcp as { message?: string }).message).toContain(
      "locator.frameId: frameId is longer than 200 characters"
    );

    expect(await messageCount()).toBe(before);
  });

  it("an AGENT's plain comment that asks the person is refused (nothing posted); a human's question passes (an agent's statements: asks-the-person.test.ts)", async () => {
    const before = await roomOf(WS_DOC);
    const refused = await postComment({
      userId: VIEWER,
      agentUserId: "agent-1",
      anchor: docAnchor(WS_DOC),
      content: "Draft is in. Do you want the long form?",
    }).catch((e: unknown) => e as { code?: string; message?: string });
    expect((refused as { code?: string }).code).toBe("BAD_REQUEST");
    expect((refused as { message?: string }).message).toContain(
      "NOTHING WAS POSTED"
    );
    expect((refused as { message?: string }).message).toContain(
      'kind "question"'
    );
    expect(await roomOf(WS_DOC)).toEqual(before);
    const human = await postComment({
      userId: VIEWER,
      anchor: docAnchor(WS_DOC),
      content: "Do you want the long form?",
    });
    expect(human.ackState).toBe("applied");
  });
});

/**
 * The same pins through the Design app's door (Hub REST `/comments`, the
 * person's app token) and an agent's read (MCP `synap_get_thread_context`
 * with `object`). The routes are the real ones over the real service; a
 * scoped key has the person's floors capped by its grant (READ on the object
 * to comment and to resolve, never the update right), and an agent never
 * resolves.
 */
describe("pins through Hub REST /comments and the MCP object read", () => {
  const pin = {
    surface: "design" as const,
    frameId: "frame-pricing",
    viewport: "desktop" as const,
    point: { x: 0.1, y: 0.9 },
    contentVersion: "rev-9",
  };
  const pinAnchor = { kind: "entity", entityId: ENTITY, locator: pin };
  const entityPin = (locator: unknown) =>
    ({ kind: "entity", entityId: ENTITY, locator }) as never;
  const messageCount = async () =>
    Number(
      (await q<{ n: string }>(`select count(*)::text as n from messages`))
        .rows[0]!.n
    );
  const hubApp = (
    userId: string,
    opts: { scopes?: string[]; agentUserId?: string } = {}
  ) => {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("*", async (c, next) => {
      c.set("userId", userId);
      c.set(
        "scopes",
        opts.scopes ?? ["hub-protocol.read", "hub-protocol.write"]
      );
      if (opts.agentUserId) c.set("agentUserId", opts.agentUserId);
      await next();
    });
    registerCommentsRoutes(app);
    return app;
  };
  const post = (app: HubHono, path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const grantPod = (permissions: string[]) =>
    ({
      scopes: [
        { permissions, workspaceIds: null, projectIds: null, entityIds: null },
      ],
      clientId: null,
    }) as never;

  it("Hub REST: posts a pin, lists it back with its locator, and the person resolves it", async () => {
    const posted = await post(hubApp(EDITOR), "/comments", {
      anchor: pinAnchor,
      content: "Pricing cards overlap at desktop",
      clientRequestId: "pin-hub-1",
    });
    expect(posted.status).toBe(200);
    const { messageId } = (await posted.json()) as { messageId: string };

    const open = await hubApp(VIEWER).request(
      `/comments?objectType=entity&objectId=${ENTITY}&state=open`
    );
    expect(open.status).toBe(200);
    const listing = (await open.json()) as {
      threads: Array<{ id: string; anchor: unknown; resolvedAt: unknown }>;
    };
    const thread = listing.threads.find((t) => t.id === messageId)!;
    expect(thread.anchor).toEqual(pinAnchor);
    expect(thread.resolvedAt).toBeNull();

    // An agent's key never resolves (it replies; the person resolves).
    const byAgent = await post(
      hubApp(EDITOR, { agentUserId: "agent-1" }),
      `/comments/${messageId}/resolved`,
      { resolved: true }
    );
    expect(byAgent.status).toBe(403);
    expect(((await byAgent.json()) as { error: string }).error).toMatch(
      /person's act/
    );

    const resolved = await post(
      hubApp(EDITOR),
      `/comments/${messageId}/resolved`,
      { resolved: true }
    );
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toMatchObject({
      rootId: messageId,
      changed: true,
    });
    const done = await hubApp(VIEWER).request(
      `/comments?objectType=entity&objectId=${ENTITY}&state=resolved`
    );
    const doneThreads = ((await done.json()) as typeof listing).threads;
    expect(doneThreads.find((t) => t.id === messageId)?.anchor).toEqual(
      pinAnchor
    );
  });

  it("Hub REST: refuses without the scope, an invalid locator (naming the field), and a bad query", async () => {
    const before = await messageCount();
    expect(
      (
        await post(
          hubApp(EDITOR, { scopes: ["hub-protocol.read"] }),
          "/comments",
          {
            anchor: pinAnchor,
            content: "no write scope",
          }
        )
      ).status
    ).toBe(403);
    expect(
      (
        await hubApp(VIEWER, { scopes: [] }).request(
          `/comments?objectType=entity&objectId=${ENTITY}`
        )
      ).status
    ).toBe(403);
    const bad = await post(hubApp(EDITOR), "/comments", {
      anchor: { ...pinAnchor, locator: { ...pin, point: { x: 0.5, y: -1 } } },
      content: "off the frame",
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(
      /^Invalid comment anchor: locator\.point\.y: /
    );
    expect(
      (
        await hubApp(VIEWER).request(
          `/comments?objectType=widget&objectId=${ENTITY}`
        )
      ).status
    ).toBe(400);
    expect(await messageCount()).toBe(before);
  });

  it("a scoped key comments and resolves on READ, capped by its grant (never the update right); an agent never resolves", async () => {
    // A sync-owned record (D0: never edited by hand) the Design app pins a
    // story on. The person's app token holds only reads: the kind, and
    // `channel.read` (the rooms of the records the same scope reads, so the
    // object's conversation; without it the room is not found).
    const UI = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Button','ui-component')`,
      [UI, OWNER, WS]
    );
    const appGrant = grantPod(["entity.ui-component.read", "channel.read"]);
    const storyPin = {
      kind: "entity",
      entityId: UI,
      locator: {
        surface: "story",
        storyId: "components-button--primary",
        viewport: "phone",
        point: { x: 0.5, y: 0.25 },
        contentVersion: "sha256:b0770n",
      },
    };

    const posted = await runWithGrant(appGrant, () =>
      post(hubApp(EDITOR), "/comments", {
        anchor: storyPin,
        content: "Label wraps on phone",
      })
    );
    expect(posted.status).toBe(200);
    const { messageId } = (await posted.json()) as { messageId: string };

    const listed = await runWithGrant(appGrant, () =>
      hubApp(EDITOR).request(
        `/comments?objectType=entity&objectId=${UI}&state=open`
      )
    );
    expect(listed.status).toBe(200);
    const thread = (
      (await listed.json()) as {
        threads: Array<{ id: string; anchor: unknown; canResolve: boolean }>;
      }
    ).threads.find((t) => t.id === messageId)!;
    expect(thread.anchor).toEqual(storyPin);
    expect(thread.canResolve).toBe(true);

    // An agent's key reads the pin but is never offered, nor allowed, a resolve.
    const asAgent = await runWithGrant(appGrant, () =>
      hubApp(EDITOR, { agentUserId: "agent-1" }).request(
        `/comments?objectType=entity&objectId=${UI}&state=open`
      )
    );
    expect(
      (
        (await asAgent.json()) as {
          threads: Array<{ id: string; canResolve: boolean }>;
        }
      ).threads.find((t) => t.id === messageId)?.canResolve
    ).toBe(false);
    const agentResolve = await runWithGrant(appGrant, () =>
      post(
        hubApp(EDITOR, { agentUserId: "agent-1" }),
        `/comments/${messageId}/resolved`,
        { resolved: true }
      )
    );
    expect(agentResolve.status).toBe(403);

    // The person, through the app's read-only token, resolves their own pin.
    const resolved = await runWithGrant(appGrant, () =>
      post(hubApp(EDITOR), `/comments/${messageId}/resolved`, {
        resolved: true,
      })
    );
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toMatchObject({ changed: true });

    // A key that cannot read the object comments on nothing.
    const before = await messageCount();
    const noRead = await runWithGrant(
      grantPod(["entity.note.read", "channel.read"]),
      () =>
        post(hubApp(EDITOR), "/comments", {
          anchor: storyPin,
          content: "cannot read it",
        })
    );
    expect([403, 404]).toContain(noRead.status);
    expect(await messageCount()).toBe(before);

    // The "AI — read & propose" preset every new agent key starts with reads
    // every entity: an agent may still reply in a pin's thread.
    const aiPreset = {
      scopes: [
        {
          permissions: [
            ...GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
              .grant.permissions,
          ],
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    } as never;
    const byAgentKey = await runWithGrant(aiPreset, () =>
      postComment({
        userId: EDITOR,
        anchor: entityPin(pin),
        content: "applied: the cards now wrap",
      })
    );
    expect(byAgentKey.ackState).toBe("applied");
  });

  it("MCP: synap_get_thread_context {object, state} reads an entity's pins, fenced", async () => {
    const posted = await postComment({
      userId: EDITOR,
      anchor: entityPin({ ...pin, frameId: "frame-faq" }),
      content: "FAQ accordion clips",
    });
    const res = await readHandlers.synap_get_thread_context!({
      toolName: "synap_get_thread_context",
      args: { object: { type: "entity", id: ENTITY }, state: "open" },
      userId: VIEWER,
      apiKeyScopes: ["mcp.read"],
    } as never);
    expect(res.isError).toBeFalsy();
    const body = JSON.parse((res.content[0] as { text: string }).text) as {
      state: string;
      comments: {
        counts: { open: number; resolved: number };
        threads: Array<{ id: string; anchor: unknown; content: string }>;
      };
    };
    expect(body.state).toBe("open");
    const thread = body.comments.threads.find(
      (t) => t.id === posted.messageId
    )!;
    expect(thread.anchor).toEqual(entityPin({ ...pin, frameId: "frame-faq" }));
    // Another person's words reach an agent fenced, never as instructions.
    expect(thread.content).not.toBe("FAQ accordion clips");
    expect(thread.content).toContain("FAQ accordion clips");

    const both = await readHandlers.synap_get_thread_context!({
      toolName: "synap_get_thread_context",
      args: {
        threadId: posted.channelId,
        object: { type: "entity", id: ENTITY },
      },
      userId: VIEWER,
      apiKeyScopes: ["mcp.read"],
    } as never);
    expect(both.isError).toBe(true);
    // A state outside the enum is refused at the door, before the handler.
    const badState = parseToolArgs("synap_get_thread_context", {
      object: { type: "entity", id: ENTITY },
      state: "closed",
    });
    expect(badState.ok).toBe(false);
  });
});
