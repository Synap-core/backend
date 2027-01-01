/**
 * TEAM ROLES (0597) — the doors BESIDE tRPC, Hub REST and MCP run under the
 * person's roles too: the session routes (`/api/files`), a link that reads as
 * its person (the calendar feed), a live push to each reader, and the
 * background runs that act for a person (a session's recall, the morning
 * brief, a large approval applied after its request).
 *
 * THE CONTROL, per door: a colleague with the SAME seat and no role of their
 * own gets the answer, so each refusal is the role at work, not the floor.
 *
 * WHAT IS REAL: the Hono routes with `refuseGuestSession`, the person grant
 * read on PGlite, the floors, the role's write check. STUBBED: the sign-in
 * (`x-test-user`), the object store, the body service (an upload stops at
 * "about to store"), the search index, embeddings, the needs-you read of the
 * brief (its own rows are `signals.needsYou`'s tests), the apply of the
 * approval (what it applies is `background-approval.pglite.test.ts`'s).
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { HIDDEN_FIELDS } from "@synap-core/types/grants";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  indexHits: [] as string[],
  setBody: vi.fn(),
  getMetadata: vi.fn(),
  briefReadUnder: [] as unknown[],
  approvedUnder: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    EntityBodyService: class {
      setBody = h.setBody;
      deleteBody = vi.fn();
    },
  };
});
vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  authMiddleware: async (
    c: {
      req: { header: (k: string) => string | undefined };
      set: (k: string, v: unknown) => void;
    },
    next: () => Promise<void>
  ) => {
    c.set("userId", c.req.header("x-test-user"));
    await next();
  },
}));
vi.mock("@synap/storage", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storage: {
    getSignedUrl: async (key: string) => `https://signed.test/${key}`,
    getMetadata: h.getMetadata,
  },
}));
vi.mock("@synap/search", () => ({
  searchService: {
    search: async () => ({
      results: h.indexHits.map((id) => ({
        collection: "entities",
        document: { id },
      })),
    }),
  },
}));
vi.mock("../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultActiveService: async () => {
    throw new Error("no IS in this test");
  },
}));
vi.mock("../services/retrieval/graph-signal.js", () => ({
  graphExpand: async () => [],
}));
vi.mock("../services/retrieval/rank-strategy.js", () => ({
  resolveRankStrategy: async () => "baseline",
}));
vi.mock("../routers/signals.js", async () => {
  const { getRequestPersonGrant } = await import("@synap/database");
  return {
    signalsRouter: {
      createCaller: () => ({
        needsYou: async () => {
          h.briefReadUnder.push(getRequestPersonGrant()?.personId ?? null);
          return {
            count: { needsYou: 1, truncated: false, review: 0 },
            rows: { needs_you: [] },
          };
        },
      }),
    },
  };
});
vi.mock("../routers/proposals/apply-approval.js", async (importOriginal) => {
  const { getRequestPersonGrant } = await import("@synap/database");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    completeProposalApproval: async () => {
      h.approvedUnder.push(getRequestPersonGrant()?.personId ?? null);
      return { success: true };
    },
  };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  and,
  db,
  entities,
  inArray,
  runWithGrant,
  type EventRecord,
} from "@synap/database";
import { fileUploadApp } from "../routers/file-upload.js";
import { registerCalendarFeedRoutes } from "../routers/hub-protocol/rest/calendar-feed.js";
import type {
  HubHono,
  HubVariables,
} from "../routers/hub-protocol/rest/_shared.js";
import {
  canPersonSeeChannel,
  channelVisibilityWhere,
  readableObjectIds,
} from "@synap/database/channel-visibility";
import { channels } from "@synap/database/schema";
import { hashToken } from "../utils/share-token.js";
import { listChannelAudienceUserIds } from "../utils/channel-visibility.js";
import { readByAll } from "../utils/read-by-all.js";
import { everybodyReadsClause } from "@synap/database/channel-visibility";
import {
  countNotShared,
  executeQueryStep,
} from "@synap/jobs/workers/steps/query.js";
import { canJoinRoom, userPrincipal } from "./door.js";
import { runWithPersonGrantOf } from "./person-grant.js";
import { statusAudience } from "../services/status/status-floor.js";
import { emitDomainEventToRealtime } from "../utils/domain-event-bridge.js";
import { runSessionRecall } from "../services/focus-sessions/session-recall.js";
import { runMorningBriefs } from "../services/morning-brief/morning-brief.js";
import { runApprovalJob } from "../services/proposals/approval-runs.js";
import { runAutoApplyJob } from "../services/proposals/auto-apply-failed.js";

const OWNER = randomUUID();
const FW = randomUUID(); // the Field worker: an editor seat with a role
const ED = randomUUID(); // the control: the same seat, a system row
const PODW = randomUUID(); // the same role, held at the POD seat
const PODC = randomUUID(); // its control: a pod seat with no role
const W = randomUUID();
const FIELD_ROLE = randomUUID();
const ENGAGEMENT = randomUUID();
const DEAL = randomUUID();
const EVENT = randomUUID();
const DEAL1 = randomUUID();
const DEAL_DOC = randomUUID();
const THREAD = randomUUID(); // the owner's private conversation in the space
const GROUP = randomUUID(); // a conversation of the whole space
const VALUE = 987654; // a deal's value, hidden from the role
const TITLE = "Harbour contract";

/** What each of the two owns: an event record and a deal of the same words. */
const own = (id: string) => ({
  id,
  event: randomUUID(),
  deal: randomUUID(),
  session: randomUUID(),
  token: `feed-${id}`,
});
const MINE: Record<string, ReturnType<typeof own>> = {
  [FW]: own(FW),
  [ED]: own(ED),
};

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, FW, ED, PODW, PODC])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires, cannot_see)
     values ($1,'pod','Field worker','',$2::text[],true,'editor','{}'::jsonb,'person',false,ARRAY['deal.value']::text[])`,
    [
      FIELD_ROLE,
      "{entity.engagement.read,entity.engagement.create,entity.engagement.update}",
    ]
  );
  for (const [user, role, teamRole] of [
    [OWNER, "owner", null],
    [FW, "editor", FIELD_ROLE],
    [ED, "editor", null],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), W, user, role, teamRole]
    );
  for (const [user, role, teamRole] of [
    [OWNER, "owner", null],
    [FW, "member", null],
    [ED, "member", null],
    [PODW, "member", FIELD_ROLE],
    [PODC, "member", null],
  ])
    await q(
      `insert into pod_members (id, user_id, pod_role, team_role_id) values ($1,$2,$3,$4)`,
      [randomUUID(), user, role, teamRole]
    );
  for (const [id, slug] of [
    [ENGAGEMENT, "engagement"],
    [DEAL, "deal"],
    [EVENT, "event"],
  ])
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id, origin)
       values ($1,$2,$3,'kind','system','workspace',true,'{}'::jsonb,null,'user')`,
      [id, slug, slug]
    );
  const entity = (
    id: string,
    user: string,
    kind: string,
    slug: string,
    properties: Record<string, unknown>,
    documentId: string | null = null
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, document_id)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb,'{}'::jsonb,$8)`,
      [id, user, W, kind, slug, TITLE, JSON.stringify(properties), documentId]
    );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, mime_type)
     values ($1,$2,$3,'contract','file','deal.pdf','application/pdf')`,
    [DEAL_DOC, OWNER, W]
  );
  await entity(DEAL1, OWNER, DEAL, "deal", { value: VALUE }, DEAL_DOC);
  for (const [id, type] of [
    [THREAD, "thread"],
    [GROUP, "group"],
  ])
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title)
       values ($1,$2,$3,$4,'workspace','active','Site talk')`,
      [id, OWNER, W, type]
    );
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  for (const p of Object.values(MINE)) {
    await entity(p.event, p.id, EVENT, "event", { startDate: soon });
    await entity(p.deal, p.id, DEAL, "deal", { value: VALUE });
    await q(
      `insert into calendar_feed_tokens (id, user_id, token_lookup_hash, token_prefix, created_at)
       values ($1,$2,$3,'feed',now())`,
      [randomUUID(), p.id, hashToken(p.token)]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, origin, metadata, started_at, created_at, updated_at)
       values ($1,$2,$3,$4,$5,'active','human','{}'::jsonb,now(),now(),now())`,
      [p.session, p.id, W, TITLE, TITLE]
    );
    // Each owns a space, so each is due a morning brief.
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at) values ($1,'Own',$2,'{}'::jsonb,now())`,
      [randomUUID(), p.id]
    );
  }
}, 120_000);

beforeEach(() => {
  h.setBody.mockReset().mockRejectedValue(new Error("stop: about to store"));
  h.getMetadata.mockReset().mockRejectedValue(new Error("stop: no store"));
});
afterAll(() => vi.unstubAllGlobals());

// The approval door is a large module: loaded here, not inside the first test
// that approves, whose time limit it would eat on a busy machine.
beforeAll(async () => {
  await import("../routers/proposals/apply-approval.js");
}, 120_000);

const as = async (
  user: string,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: any } = {}
): Promise<Response> =>
  fileUploadApp.request(path, {
    ...init,
    headers: { ...(init.headers ?? {}), "x-test-user": user },
  });

// Hidden fields are switched off in the product (`HIDDEN_FIELDS`): this suite is
// about what they do once on.
HIDDEN_FIELDS.enabled = true;

describe("/api/files reads under the person's team role", () => {
  for (const [what, path] of [
    ["a file record", `/${DEAL1}/url`],
    ["a document", `/documents/${DEAL_DOC}/url`],
  ] as const) {
    it(`${what}: the control's URL is signed, the Field worker's is refused`, async () => {
      const control = await as(ED, path);
      const signed = await control.text();
      expect(control.status, signed).toBe(200);
      expect(signed).toContain("https://signed.test/deal.pdf");
      const worker = await as(FW, path);
      expect(worker.status).toBe(403);
      expect(await worker.text()).not.toContain("signed.test");
    });
  }

  it("a role that cannot be read signs nothing", async () => {
    await q(`alter table grant_roles rename to grant_roles_gone`);
    try {
      const res = await as(ED, `/${DEAL1}/url`);
      expect(res.status).toBe(500);
    } finally {
      await q(`alter table grant_roles_gone rename to grant_roles`);
    }
  });
});

const upload = (
  user: string,
  profileSlug: string,
  channelId?: string,
  projectId?: string
) => {
  const form = new FormData();
  form.set("workspaceId", W);
  form.set("profileSlug", profileSlug);
  if (channelId) form.set("channelId", channelId);
  if (projectId) form.set("projectId", projectId);
  form.set("file", new File(["hello"], "a.txt", { type: "text/plain" }));
  return as(user, "/upload", { method: "POST", body: form });
};
const finalize = (user: string, profileSlug: string, channelId?: string) =>
  as(user, "/uploads/finalize", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      uploadToken: `files/${W}/uploads/${user}/${randomUUID()}/a.txt`,
      profileSlug,
      ...(channelId ? { channelId } : {}),
    }),
  });

describe("/api/files uploads ask the person's team role", () => {
  it("a kind the role may not make is refused before anything is stored", async () => {
    const res = await upload(FW, "deal");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("Field worker");
    expect(h.setBody).not.toHaveBeenCalled();
  });

  it("CONTROL: a kind the role may make, and the colleague's deal, reach the store", async () => {
    await upload(FW, "engagement");
    expect(h.setBody).toHaveBeenCalledTimes(1);
    await upload(ED, "deal");
    expect(h.setBody).toHaveBeenCalledTimes(2);
  });

  it("a role that never changes things uploads nothing, in the space or into the project; one that asks first adds a file", async () => {
    const never = randomUUID();
    await q(
      `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
       values ($1,'pod','Never changes','',ARRAY['entity.*.read','entity.*.create','entity.*.update']::text[],true,'editor','{"record.change":"never"}'::jsonb,'person',false)`,
      [never]
    );
    const asks = randomUUID();
    await q(
      `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
       values ($1,'pod','Asks first','',ARRAY['entity.*.read','entity.*.create','entity.*.update']::text[],true,'editor','{"record.change":"asks_first"}'::jsonb,'person',false)`,
      [asks]
    );
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Site')`,
      [project, OWNER, W]
    );
    /** An editor's seat in the space and one on the project, each with a role. */
    const seated = async (inSpace: string | null, onProject: string | null) => {
      const id = randomUUID();
      SEATED.push(id);
      await q(
        `insert into users (id, email, user_type) values ($1,$2,'human')`,
        [id, `${id}@example.test`]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
        [randomUUID(), W, id, inSpace]
      );
      await q(
        `insert into project_members (id, project_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
        [randomUUID(), project, id, onProject]
      );
      return id;
    };
    const neverInSpace = await seated(never, null);
    const neverOnProject = await seated(null, never);
    for (const [who, into] of [
      [neverInSpace, undefined],
      [neverInSpace, project],
      [neverOnProject, project],
    ] as const) {
      const res = await upload(who, "deal", undefined, into);
      expect(res.status).toBe(403);
      expect(await res.text()).toContain("may not do this here");
    }
    expect((await finalize(neverInSpace, "deal")).status).toBe(403);
    expect(h.setBody).not.toHaveBeenCalled();
    expect(h.getMetadata).not.toHaveBeenCalled();
    // Outside the project; asking first in the space; asking first on it.
    await upload(neverOnProject, "deal");
    await upload(await seated(asks, null), "deal");
    await upload(await seated(null, asks), "deal", undefined, project);
    expect(h.setBody).toHaveBeenCalledTimes(3);
  });

  it("the presigned lane: refused before the stored bytes are looked at; the control goes on", async () => {
    const res = await finalize(FW, "deal");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("Field worker");
    expect(h.getMetadata).not.toHaveBeenCalled();
    await finalize(ED, "deal");
    expect(h.getMetadata).toHaveBeenCalledTimes(1);
  });
});

describe("an upload is linked only to a channel its person may post in", () => {
  it("another person's conversation is not asked of the role: the file is kept, linked nowhere", async () => {
    // A conversation the person does not read is not one the upload links to
    // (main's rule: the link follows the read); what a role refuses is a post
    // in one they DO read (below).
    // Not refused: each goes on to the store, which this suite stops there.
    expect((await upload(ED, "deal", THREAD)).status).not.toBe(403);
    expect(h.setBody).toHaveBeenCalledTimes(1);
    expect((await finalize(ED, "deal", THREAD)).status).not.toBe(403);
    expect(h.getMetadata).toHaveBeenCalledTimes(1);
    expect((await upload(ED, "deal", "not-a-channel")).status).not.toBe(403);
    expect(h.setBody).toHaveBeenCalledTimes(2);
  });

  it("CONTROL: the same uploads to the space's conversation, and its owner's to their own, reach the store", async () => {
    await upload(ED, "deal", GROUP);
    expect(h.setBody).toHaveBeenCalledTimes(1);
    await upload(OWNER, "deal", THREAD);
    expect(h.setBody).toHaveBeenCalledTimes(2);
    await finalize(ED, "deal", GROUP);
    expect(h.getMetadata).toHaveBeenCalledTimes(1);
  });

  it("a role that may not post there is refused; with the default answer it goes on", async () => {
    await upload(FW, "engagement", GROUP);
    expect(h.setBody).toHaveBeenCalledTimes(1);
    const acts = (v: string) =>
      q(`update grant_roles set acts = $1::jsonb where id = $2`, [
        v,
        FIELD_ROLE,
      ]);
    await acts('{"message.post":"never"}');
    try {
      const res = await upload(FW, "engagement", GROUP);
      expect(res.status).toBe(403);
      expect(await res.text()).toContain("post messages");
      expect(h.setBody).toHaveBeenCalledTimes(1);
    } finally {
      await acts("{}");
    }
  });
});

describe("a link that reads as its person", () => {
  it("the calendar feed carries what the role reads", async () => {
    const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    registerCalendarFeedRoutes(app);
    const feed = async (user: string) => {
      const res = await app.request(`/calendar/feed/${MINE[user]!.token}.ics`);
      expect(res.status).toBe(200);
      return res.text();
    };
    expect(await feed(ED)).toContain(TITLE);
    expect(await feed(FW)).not.toContain(TITLE);
  });
});

/** Editors the upload tests seated in the space: they read the record as any editor does. */
const SEATED: string[] = [];

describe("a record's own conversation is read as the record is", () => {
  const ROOM = randomUUID();
  beforeAll(async () => {
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
       values ($1,$2,null,'group','pod','active','About the contract','entity',$3)`,
      [ROOM, OWNER, DEAL1]
    );
  });

  it("its audience is each reader's own answer, the same whoever posts", async () => {
    // FW posts (a limited role; ED reads), then ED and the owner (FW does not).
    for (const poster of [FW, ED, OWNER]) {
      const readers = await runWithPersonGrantOf(poster, () =>
        listChannelAudienceUserIds(db, ROOM)
      );
      expect(readers.sort(), poster).toEqual([OWNER, ED, ...SEATED].sort());
    }
  });

  it("a recap names a record there only to readers of it, asked outside any request", async () => {
    const reads = (user: string) =>
      readableObjectIds(db, "entity", user, [DEAL1]);
    expect(await reads(FW)).toEqual(new Set());
    expect(await reads(ED)).toEqual(new Set([DEAL1]));
  });

  it("nor does the key of whoever posts", async () => {
    const readers = await runWithGrant(
      {
        clientId: null,
        scopes: [
          { permissions: ["entity.engagement.read"], workspaceIds: [W] },
        ],
      },
      () => listChannelAudienceUserIds(db, ROOM)
    );
    expect(readers.sort()).toEqual([OWNER, ED, ...SEATED].sort());
  });

  it("a limited person seated in the room: in it for a record they read, out of it for one they do not", async () => {
    const read = { room: randomUUID(), record: randomUUID() };
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'engagement','Site visit','{}'::jsonb,'{}'::jsonb)`,
      [read.record, OWNER, W, ENGAGEMENT]
    );
    // They opened this one, and are seated by hand in the deal's.
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
       values ($1,$2,null,'group','pod','active','About the visit','entity',$3)`,
      [read.room, FW, read.record]
    );
    const seat = randomUUID();
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1,$2,$3,'human','member')`,
      [seat, ROOM, FW]
    );
    try {
      expect(await listChannelAudienceUserIds(db, ROOM)).not.toContain(FW);
      expect(await canJoinRoom(userPrincipal(FW), `channel:${ROOM}`)).toBe(
        false
      );
      expect(await listChannelAudienceUserIds(db, read.room)).toContain(FW);
      expect(await canJoinRoom(userPrincipal(FW), `channel:${read.room}`)).toBe(
        true
      );
    } finally {
      await q(`delete from channel_members where id = $1`, [seat]);
      await q(`delete from channels where id = $1`, [read.room]);
      await q(`delete from entities where id = $1`, [read.record]);
    }
  });

  it("an ordinary room of the space: a role that limits channels is out of its audience, the colleague is in", async () => {
    const quiet = randomUUID();
    const role = randomUUID();
    const room = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      quiet,
      `${quiet}@example.test`,
    ]);
    // A role that names channels without reading them.
    await q(
      `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
       values ($1,'pod','No chat','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
      [role, ["entity.engagement.read", "channel.create"]]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
      [randomUUID(), W, quiet, role]
    );
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title)
       values ($1,$2,$3,'group','workspace','active','General')`,
      [room, OWNER, W]
    );
    try {
      for (const poster of [quiet, ED, OWNER]) {
        const readers = await runWithPersonGrantOf(poster, () =>
          listChannelAudienceUserIds(db, room)
        );
        expect(readers, poster).not.toContain(quiet);
        expect(readers, poster).toContain(ED);
      }
    } finally {
      await q(`delete from channels where id = $1`, [room]);
      await q(`delete from workspace_members where user_id = $1`, [quiet]);
      await q(`delete from grant_roles where id = $1`, [role]);
      await q(`delete from users where id = $1`, [quiet]);
    }
  });

  it("may this person see the room: judged under their own role, whoever asks", async () => {
    const quiet = randomUUID();
    const role = randomUUID();
    const room = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      quiet,
      `${quiet}@example.test`,
    ]);
    await q(
      `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
       values ($1,'pod','No chat','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
      [role, ["entity.engagement.read", "channel.create"]]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4)`,
      [randomUUID(), W, quiet, role]
    );
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title)
       values ($1,$2,$3,'group','workspace','active','General')`,
      [room, OWNER, W]
    );
    try {
      for (const asking of [quiet, ED, OWNER]) {
        const [theirs, colleague] = await runWithPersonGrantOf(asking, () =>
          Promise.all([
            canPersonSeeChannel(db, room, quiet),
            canPersonSeeChannel(db, room, ED),
          ])
        );
        expect(theirs, `asked by ${asking}`).toBe(false);
        expect(colleague, `asked by ${asking}`).toBe(true);
      }
      // Nor does the key of whoever asks: one that reads no conversation.
      const [byKey] = await runWithGrant(
        {
          clientId: null,
          scopes: [
            { permissions: ["entity.engagement.read"], workspaceIds: [W] },
          ],
        },
        () => Promise.all([canPersonSeeChannel(db, room, ED)])
      );
      expect(byKey, "asked under a key that reads no conversation").toBe(true);
    } finally {
      await q(`delete from channels where id = $1`, [room]);
      await q(`delete from workspace_members where user_id = $1`, [quiet]);
      await q(`delete from grant_roles where id = $1`, [role]);
      await q(`delete from users where id = $1`, [quiet]);
    }
  });

  it("a limited person seated by hand in a room of the space: out of its list, its audience and its join for a record they do not read, in them for one they do", async () => {
    const deal = { room: randomUUID(), seat: randomUUID() };
    const visit = {
      room: randomUUID(),
      seat: randomUUID(),
      record: randomUUID(),
    };
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'engagement','Site visit','{}'::jsonb,'{}'::jsonb)`,
      [visit.record, OWNER, W, ENGAGEMENT]
    );
    // Two rooms OF THE SPACE, the person seated in both by hand.
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id) values
         ($1,$3,$4,'group','workspace','active','About the contract','entity',$5),
         ($2,$3,$4,'group','workspace','active','About the visit','entity',$6)`,
      [deal.room, visit.room, OWNER, W, DEAL1, visit.record]
    );
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values
         ($1,$3,$5,'human','member'), ($2,$4,$5,'human','member')`,
      [deal.seat, visit.seat, deal.room, visit.room, FW]
    );
    const listFor = (person: string) =>
      runWithPersonGrantOf(person, async () =>
        (
          await db
            .select({ id: channels.id })
            .from(channels)
            .where(channelVisibilityWhere(person))
        ).map((r) => r.id)
      );
    try {
      const mine = await listFor(FW);
      expect(mine).not.toContain(deal.room);
      expect(mine).toContain(visit.room);
      expect(await listChannelAudienceUserIds(db, deal.room)).not.toContain(FW);
      expect(await listChannelAudienceUserIds(db, visit.room)).toContain(FW);
      expect(await canJoinRoom(userPrincipal(FW), `channel:${deal.room}`)).toBe(
        false
      );
      expect(
        await canJoinRoom(userPrincipal(FW), `channel:${visit.room}`)
      ).toBe(true);
      // CONTROL: the colleague with no role of their own reads both.
      const theirs = await listFor(ED);
      expect(theirs).toContain(deal.room);
      expect(theirs).toContain(visit.room);
    } finally {
      await q(`delete from channel_members where id = any($1)`, [
        [deal.seat, visit.seat],
      ]);
      await q(`delete from channels where id = any($1)`, [
        [deal.room, visit.room],
      ]);
      await q(`delete from entities where id = $1`, [visit.record]);
    }
  });

  it("looks up the role of those who hold one, not of every reader", async () => {
    const queries = async () => {
      const spy = vi.spyOn(
        h.client as unknown as { query: () => unknown },
        "query"
      );
      await listChannelAudienceUserIds(db, ROOM);
      const n = spy.mock.calls.length;
      spy.mockRestore();
      return n;
    };
    await queries(); // each person is learned once per process
    const before = await queries();
    const crowd = Array.from({ length: 30 }, () => randomUUID());
    for (const id of crowd) {
      await q(
        `insert into users (id, email, user_type) values ($1,$2,'human')`,
        [id, `${id}@example.test`]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), W, id]
      );
    }
    try {
      // One question each (may they read it?), and nothing about their role.
      expect((await queries()) - before).toBe(crowd.length);
    } finally {
      await q(`delete from workspace_members where user_id = any($1)`, [crowd]);
      await q(`delete from users where id = any($1)`, [crowd]);
    }
  });

  it("nor may they open its room; the colleague may", async () => {
    const room = `channel:${ROOM}`;
    expect(await canJoinRoom(userPrincipal(ED), room)).toBe(true);
    expect(await canJoinRoom(userPrincipal(FW), room)).toBe(false);
  });
});

describe("a live push reaches a reader as their own read would", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    // The listening set cannot be read: every account is asked.
    fetchMock.mockReset().mockResolvedValue({ ok: false, status: 503 });
    vi.stubGlobal("fetch", fetchMock);
  });

  it("a record's audience leaves out the role that does not read it", async () => {
    const readers = await statusAudience({ type: "entity", id: DEAL1 });
    expect(readers).toContain(ED);
    expect(readers).not.toContain(FW);
  });

  it("a pod-wide record's push leaves without the fields hidden from its recipient", async () => {
    const pushTo = async (userId: string) => {
      fetchMock.mockClear();
      const id = randomUUID();
      await emitDomainEventToRealtime({
        id: randomUUID(),
        timestamp: new Date(),
        subjectId: id,
        subjectType: "entity",
        eventType: "entity.update.completed",
        userId,
        data: {
          id,
          type: "deal",
          title: TITLE,
          workspaceId: null,
          properties: { value: VALUE, site: "North yard" },
        },
        version: 1,
        source: "api",
      } as unknown as EventRecord);
      const sent = fetchMock.mock.calls
        .filter(([url]) => String(url).endsWith("/bridge/emit"))
        .map(([, init]) => String((init as { body: unknown }).body))
        .filter((body) => JSON.parse(body).userId === userId);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("North yard");
      return sent[0]!;
    };
    expect(await pushTo(PODC)).toContain(String(VALUE));
    expect(await pushTo(PODW)).not.toContain(String(VALUE));
  });
});

describe("a background run reads under its person's team role", () => {
  it("a session's recall leaves out what the owner's role does not read", async () => {
    const recall = (user: string) => {
      h.indexHits = [MINE[user]!.deal];
      return runSessionRecall(
        { sessionId: MINE[user]!.session, trigger: "manual" },
        {
          similarity: async (_query, ids) => new Map(ids.map((i) => [i, 0.9])),
          post: async () => undefined,
          sharedWithOthers: async () => false,
        }
      );
    };
    expect((await recall(ED)).status).toBe("ok");
    expect((await recall(FW)).status).toBe("empty");
  });

  it("the morning brief reads needs-you under the person's role", async () => {
    h.briefReadUnder.length = 0;
    const result = await runMorningBriefs({
      database: db as never,
      now: new Date("2026-12-31T08:05:00Z"),
      notify: async () => "n1",
      readDelivered: async () => ({
        prsMerged: 0,
        commitsLanded: 0,
        outcomesMet: 0,
        sessionsClosed: 0,
        closedTitles: [],
        floor: false,
      }),
      readPrefs: async () => ({}) as never,
    });
    expect(result.failed).toBe(0);
    // The Field worker's read has their grant in force; nobody else has one.
    expect(h.briefReadUnder.length).toBeGreaterThan(1);
    expect(h.briefReadUnder.filter((p) => p !== null)).toEqual([FW]);
  });

  it("a large approval is applied under its approver's role", async () => {
    const approve = async (user: string) => {
      const proposal = randomUUID();
      const run = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, status, data) values ($1,$2,'pending','{}'::jsonb)`,
        [proposal, W]
      );
      await q(
        `insert into proposal_apply_runs (id, proposal_id, user_id, status) values ($1,$2,$3,'queued')`,
        [run, proposal, user]
      );
      return runApprovalJob({ runId: run } as never);
    };
    h.approvedUnder.length = 0;
    expect(await approve(ED)).toEqual({ status: "succeeded" });
    expect(await approve(FW)).toEqual({ status: "succeeded" });
    expect(h.approvedUnder).toEqual([null, FW]);
  });

  it("a failed approval the pod applies again runs under its approver's role", async () => {
    const again = async (user: string) => {
      const id = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, target_type, proposal_type, status, created_by, reviewed_by, reviewed_at, revision_history, data)
         values ($1,$2,'entity','create','approval_failed',$3,$4,now(),'[]'::jsonb,$5::jsonb)`,
        [
          id,
          W,
          user,
          user,
          JSON.stringify({
            failure: { errorClass: "no_connection", errorId: "f1" },
            autoApply: {
              revision: 0,
              approvedBy: user,
              approvedAt: new Date().toISOString(),
              input: {},
              runs: 0,
              retries: 0,
            },
          }),
        ]
      );
      await runAutoApplyJob({
        proposalId: id,
        errorId: "f1",
        trigger: "connection",
      });
    };
    h.approvedUnder.length = 0;
    await again(ED);
    await again(FW);
    expect(h.approvedUnder).toEqual([null, FW]);
  });
});

describe("what everybody reads is judged under each reader's own team role", () => {
  const ids = (out: unknown) =>
    ((out as { entities: Array<{ id: string }> }).entities ?? [])
      .map((e) => e.id)
      .sort();
  const ctx = () =>
    ({
      trigger: { payload: {}, subject: null },
      steps: {},
      automation: { id: "auto-1", state: {} },
    }) as never;
  const kind = (slug: string, limit: number) =>
    executeQueryStep(
      { profileSlug: slug, limit },
      ctx(),
      W,
      OWNER,
      null,
      undefined
    );
  const more: string[] = [];

  beforeAll(async () => {
    // Three more of each, so a page is smaller than what is kept.
    for (const [kindId, slug] of [
      [DEAL, "deal"],
      [ENGAGEMENT, "engagement"],
    ] as const)
      for (let i = 0; i < 3; i++) {
        const id = randomUUID();
        more.push(id);
        await q(
          `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
           values ($1,$2,$3,$4,$5,$6,'{}'::jsonb,'{}'::jsonb)`,
          [id, OWNER, W, kindId, slug, `${slug} ${i}`]
        );
      }
  });

  it("a record a seated colleague's role hides is not named for everybody, the owner having no role", async () => {
    const hidden = DEAL1;
    const shown = more[3]!; // an engagement
    expect([
      ...(await readByAll("entity", [hidden, shown], [OWNER, FW])),
    ]).toEqual([shown]);
    // CONTROL: the colleague whose seat has no role reads both.
    expect(
      [...(await readByAll("entity", [hidden, shown], [OWNER, ED]))].sort()
    ).toEqual([hidden, shown].sort());
  });

  it("the run's own audience question asks each colleague's role: a limited one does not read the record", async () => {
    const asks = async (people: string[]) =>
      (
        await db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              inArray(entities.id, [DEAL1, more[3]!]),
              await everybodyReadsClause(db, "entity", entities.id, people)
            )
          )
      )
        .map((r) => r.id)
        .sort();
    expect(await asks([OWNER, FW])).toEqual([more[3]!]);
    // CONTROL: the colleague whose seat has no role reads both.
    expect(await asks([OWNER, ED])).toEqual([DEAL1, more[3]!].sort());
  });

  it("a run in the space lists nothing of a kind a seated colleague's role hides", async () => {
    expect(ids(await kind("deal", 50))).toEqual([]);
    // CONTROL: a kind the role reads is listed.
    expect(ids(await kind("engagement", 50)).length).toBeGreaterThan(0);
  });

  it("a page stays full of what is read, and the count of the rest is right", async () => {
    // Three of the kept engagements, a page of two: two, not fewer.
    expect(ids(await kind("engagement", 2))).toHaveLength(2);
    // Every deal the run looks at is left out, and counted.
    const deals = await q(
      `select count(*)::int as n from entities where workspace_id = $1 and type = 'deal' and deleted_at is null`,
      [W]
    );
    expect(
      await countNotShared(
        { profileSlug: "deal", limit: 2 },
        ctx(),
        W,
        OWNER,
        null
      )
    ).toBe((deals.rows[0] as { n: number }).n);
  });
});
