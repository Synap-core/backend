/**
 * A document an AI writes in a session is stored in the space of that session
 * and read by that space's rule (founder, 25 Dec 2026, decision 05edbb30). The
 * REAL hub create door and the REAL document read (`loadReadableDocument`) on
 * PGlite, as the owner, a participant, a colleague, a viewer and an outsider.
 *
 * Rules out: a colleague who cannot open it; an outsider who can; a guessed
 * session sharing it; an open space publishing work about a private record; a
 * refusal where the AI may not write; the session's report opening in its
 * session and "not found" at its link, or opening for anybody else.
 *
 * Stubbed: the governance gate (its own tests), storage, audit, side effects.
 */
import { createHash, randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
  gate: { granted: true } as Record<string, unknown>,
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
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => h.gate),
}));
vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    scopedProcedure: () => t.procedure,
  };
});
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
}));

import {
  and,
  db,
  entities,
  eq,
  grantOfScope,
  runWithActingAgent,
  runWithDerivedSession,
  runWithGrant,
  runWithNamedSession,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { documentsRouter } from "../../routers/hub-protocol/documents.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import { loadReadableDocument } from "../../utils/document-edit-access.js";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  planDocumentHomeLine,
  type PlanDocumentHome,
} from "@synap-core/types/proposals";
import { buildPlanCallers } from "../../utils/plan-callers.js";
import { captureGraphMemberVerdict } from "../capture-agent/capture-graph-governance.js";
import { captureInputKeyProblems } from "../capture-agent/capture-plan.js";
import { preflightPlanOperations } from "../capture-agent/capture-plan-preflight.js";
import { documentHomeFor } from "./document-home.js";
import {
  findSessionDocumentId,
  getOrCreateSessionDocument,
  loadReadableSession,
} from "../session-document/session-document.js";

const [OWNER, PARTICIPANT, COLLEAGUE, VIEWER, OUTSIDER, AGENT, THEIR_AGENT] =
  Array.from({ length: 7 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
const CLIENTS = randomUUID(); // members only
const MONEY = randomUUID(); // members only, the owner alone
const OPEN = randomUUID(); // everyone on the pod reads it
const READ_ONLY = randomUUID(); // the owner only reads there
const CLOSED = randomUUID(); // members only, the owner has no seat
const KIND = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function session(
  workspaceId: string | null,
  over: { subject?: string; with?: string } = {}
): Promise<string> {
  const id = randomUUID();
  const room = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type, status, context_object_type, context_object_id)
     values ($1,$2,$3,'Room','ai_thread','active','focus_session',$4)`,
    [room, OWNER, workspaceId, id]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, title, goal, status, channel_id, subject_entity_id)
     values ($1,$2,$3,'Work','Work','active',$4,$5)`,
    [id, OWNER, workspaceId, room, over.subject ?? null]
  );
  if (over.with)
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind) values ($1,$2,$3,'human')`,
      [randomUUID(), room, over.with]
    );
  return id;
}

async function record(workspaceId: string | null, home: string | null = null) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, properties, system_data)
     values ($1,$2,$3,$4,$5,'person','Tom','{}'::jsonb,'{}'::jsonb)`,
    [id, OWNER, workspaceId, home, KIND]
  );
  return id;
}

/** The AI writes a document through the hub door, in this session. */
async function write(
  sessionId: string | null,
  over: Record<string, unknown> = {},
  agentUserId: string | null = AGENT
) {
  const caller = documentsRouter.createCaller({
    userId: OWNER,
    scopes: [],
    sessionId,
    ...(agentUserId ? { agentUserId } : {}),
  } as never);
  const out = (await caller.createDocument({
    userId: OWNER,
    title: "Note",
    content: "Text",
    ...(agentUserId ? { agentUserId } : {}),
    ...over,
  } as never)) as { documentId: string; storedIn?: string };
  const [row] = await q<{ workspace_id: string | null }>(
    `select workspace_id from documents where id = $1`,
    [out.documentId]
  );
  return { ...out, space: row?.workspace_id };
}

const opens = (userId: string, documentId: string) =>
  loadReadableDocument(userId, documentId).then(
    () => true,
    (err: { code?: string }) => {
      if (err.code !== "NOT_FOUND") throw err;
      return false;
    }
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, PARTICIPANT, COLLEAGUE, VIEWER, OUTSIDER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, id === OWNER ? "owner" : "member"]
    );
  }
  for (const [id, by] of [
    [AGENT, OWNER],
    [THEIR_AGENT, PARTICIPANT],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [id, `${id}@example.test`, by]
    );
  for (const [id, name, owner, visibility] of [
    [CLIENTS, "Clients", OWNER, "members"],
    [MONEY, "Money", OWNER, "members"],
    [OPEN, "Strategy", OWNER, "pod_visible"],
    [READ_ONLY, "Archive", COLLEAGUE, "members"],
    [CLOSED, "Merger", COLLEAGUE, "members"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,$4::jsonb)`,
      [id, name, owner, JSON.stringify({ workspaceVisibility: visibility })]
    );
  for (const [ws, user, role] of [
    [CLIENTS, OWNER, "owner"],
    [CLIENTS, PARTICIPANT, "editor"],
    [CLIENTS, COLLEAGUE, "editor"],
    [CLIENTS, VIEWER, "viewer"],
    [MONEY, OWNER, "owner"],
    [OPEN, OWNER, "owner"],
    [READ_ONLY, COLLEAGUE, "owner"],
    [CLOSED, COLLEAGUE, "owner"],
    [READ_ONLY, OWNER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), ws, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope) values ($1,'person','Person','kind','system','pod')`,
    [KIND]
  );
}, 120_000);

beforeEach(() => {
  h.gate = { granted: true };
});

describe("a document an AI writes in a session", () => {
  it("is stored in the session's space: its people open it, nobody else, and the reply says so", async () => {
    const doc = await write(await session(CLIENTS, { with: PARTICIPANT }));
    expect(doc.space).toBe(CLIENTS);
    expect(doc.storedIn).toBe(
      "Stored in Clients: everyone in that space can read it."
    );
    for (const who of [OWNER, PARTICIPANT, COLLEAGUE, VIEWER])
      expect(await opens(who, doc.documentId)).toBe(true);
    expect(await opens(OUTSIDER, doc.documentId)).toBe(false);
  });

  it("null keeps it for the person alone; a named space wins", async () => {
    const id = await session(CLIENTS);
    const alone = await write(id, { workspaceId: null });
    expect(alone.space).toBeNull();
    expect(await opens(COLLEAGUE, alone.documentId)).toBe(false);
    expect((await write(id, { workspaceId: MONEY })).space).toBe(MONEY);
  });

  it("the session's space comes before the caller's focus, which serves when there is none", async () => {
    const focus = { focusWorkspaceId: MONEY };
    expect((await write(await session(CLIENTS), focus)).space).toBe(CLIENTS);
    expect((await write(await session(null), focus)).space).toBe(MONEY);
    const none = await write(await session(null));
    expect(none.space).toBeNull();
    expect(none.storedIn).toMatch(/^Kept for you alone: .*in no space/);
  });

  it("a guessed session never shares it; a named one and a run's own do", async () => {
    const id = await session(CLIENTS);
    const guessed = await runWithDerivedSession(id, () => write(id));
    expect(guessed.space).toBeNull();
    const receipt = await runWithDerivedSession(id, () => write(id), {
      projectId: null,
    });
    expect(receipt.space).toBeNull();
    expect((await runWithNamedSession(id, () => write(id))).space).toBe(
      CLIENTS
    );
    const run = await runWithDerivedSession(
      id,
      () => write(id),
      undefined,
      true
    );
    expect(run.space).toBe(CLIENTS);
  });

  it("somebody else's session gives nothing", async () => {
    const id = await session(CLIENTS);
    await q(`update focus_sessions set user_id = $1 where id = $2`, [
      COLLEAGUE,
      id,
    ]);
    expect((await write(id)).space).toBeNull();
  });

  it("where the person may not write: stored as before, no error, and said", async () => {
    const doc = await write(await session(READ_ONLY));
    expect(doc.space).toBeNull();
    expect(doc.storedIn).toMatch(
      /^Kept for you alone: you may not write in Archive/
    );
  });

  it("in an open space the reply says everyone on the pod, and so it is", async () => {
    const doc = await write(await session(OPEN));
    expect(doc.space).toBe(OPEN);
    expect(doc.storedIn).toMatch(/Strategy: everyone on this pod can read it/);
    expect(await opens(OUTSIDER, doc.documentId)).toBe(true);
  });

  it("in an open space, about a record fewer people read: never open", async () => {
    const inMoney = await write(
      await session(OPEN, { subject: await record(MONEY) })
    );
    expect(inMoney.space).toBe(MONEY);
    expect(inMoney.storedIn).toMatch(/^Stored in Money: .*Not in Strategy/);

    for (const home of [null, OPEN]) {
      const doc = await write(
        await session(OPEN, { subject: await record(null, home) })
      );
      expect(doc.space).toBeNull();
      expect(doc.storedIn).toMatch(
        /^Kept for you alone: it is about Tom, and everyone on this pod reads Strategy\. To share it/
      );
      expect(await opens(OUTSIDER, doc.documentId)).toBe(false);
    }
    expect(
      (await write(await session(OPEN, { subject: await record(OPEN) }))).space
    ).toBe(OPEN);
  });

  it("in a members-only space, about a record of a smaller one: it goes there, and the reply says so", async () => {
    const doc = await write(
      await session(CLIENTS, { subject: await record(MONEY) })
    );
    expect(doc.space).toBe(MONEY);
    expect(doc.storedIn).toBe(
      "Stored in Money: everyone in that space can read it. Not in Clients: it is about Tom, and not everyone in Clients may read that."
    );
    expect(await opens(COLLEAGUE, doc.documentId)).toBe(false);
  });

  it("in a members-only space, about its own record, a larger space's, or one no space holds: the space of the work", async () => {
    for (const subject of [
      await record(CLIENTS),
      await record(null, CLIENTS),
      await record(OPEN),
      await record(null),
    ])
      expect((await write(await session(CLIENTS, { subject }))).space).toBe(
        CLIENTS
      );
    // The work is in the smaller of the two.
    expect(
      (await write(await session(MONEY, { subject: await record(CLIENTS) })))
        .space
    ).toBe(MONEY);
  });

  it("names only what the person may see: the record they read, never the closed space that keeps it", async () => {
    const id = await record(CLOSED);
    const subject = { subject: id };
    // Not theirs, and read through nothing: neither name is said.
    await q(`update entities set user_id = $1 where id = $2`, [COLLEAGUE, id]);
    for (const work of [CLIENTS, OPEN]) {
      const doc = await write(await session(work, subject));
      expect(doc.space).toBeNull();
      expect(doc.storedIn).toMatch(
        /^Kept for you alone: you may not write in a space you cannot open/
      );
      expect(doc.storedIn).not.toMatch(/Merger|Tom/);
    }
    // Kept there, read by everyone on the pod or by its owner alone.
    const wide = await record(null, CLOSED);
    await q(`update entities set user_id = $1 where id = $2`, [
      COLLEAGUE,
      wide,
    ]);
    const doc = await write(await session(OPEN, { subject: wide }));
    expect(doc.storedIn).not.toMatch(/Merger/);
  });

  it("a record read through a role, kept in a closed space: that space is not named", async () => {
    const id = await record(null, CLOSED);
    await q(`update entities set user_id = $1 where id = $2`, [COLLEAGUE, id]);
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), id, KIND, COLLEAGUE, CLIENTS]
    );
    // The person does read it.
    expect(
      await db
        .select({ title: entities.title })
        .from(entities)
        .where(and(eq(entities.id, id), entityReadVisibleWhere(OWNER)))
    ).toEqual([{ title: "Tom" }]);
    const doc = await write(await session(CLIENTS, { subject: id }));
    expect(doc.space).toBeNull();
    expect(doc.storedIn).toMatch(
      /^Kept for you alone: you may not write in a space you cannot open/
    );
    expect(doc.storedIn).not.toMatch(/Merger/);
  });

  it("names a record only to who may read it", async () => {
    const id = await record(null);
    await q(`update entities set user_id = $1 where id = $2`, [COLLEAGUE, id]);
    const doc = await write(await session(OPEN, { subject: id }));
    expect(doc.space).toBeNull();
    expect(doc.storedIn).toMatch(
      /^Kept for you alone: it is about a record you cannot open, and everyone on this pod reads Strategy/
    );
  });

  it("a key limited to one space is told no other space's name, nor a record it may not read", async () => {
    const key = (workspaceIds: string[]) =>
      grantOfScope({
        permissions: ["document.create", "document.read", "entity.read"],
        workspaceIds,
      });
    const as = (spaces: string[], sessionId: string) =>
      runWithGrant(key(spaces), () =>
        documentHomeFor({
          userId: OWNER,
          agentUserId: AGENT,
          named: undefined,
          sessionId,
          focus: null,
        })
      );
    const id = await session(CLIENTS, { subject: await record(MONEY) });
    const limited = await as([CLIENTS], id);
    expect(limited.workspaceId).toBeNull();
    expect(limited.said).toMatch(/a space you cannot open/);
    expect(limited.said).not.toMatch(/Money|Tom/);
    // It may write in the smaller space, and reads neither the work's nor its name.
    const other = await as([MONEY], id);
    expect(other.workspaceId).toBe(MONEY);
    expect(other.said).toMatch(/^Stored in Money: .*it is about Tom/);
    expect(other.said).not.toMatch(/Clients/);
    const wide = await as(
      [OPEN],
      await session(OPEN, { subject: await record(null) })
    );
    expect(wide.said).toMatch(/it is about a record you cannot open/);
  });

  it("waiting for a yes: the reply says where it goes and why it waits", async () => {
    h.gate = { proposalId: randomUUID(), proposalType: "create" };
    const out = await write(await session(CLIENTS));
    expect(out.storedIn).toMatch(
      /^Once approved, stored in Clients: .*It waits for a yes/
    );
  });

  it("a person's own document is as before", async () => {
    const own = await write(await session(CLIENTS), {}, null);
    expect(own.space).toBeNull();
    expect(own.storedIn).toBeUndefined();
  });
});

describe("a session's own report", () => {
  it("another document marked beside it does not open", async () => {
    const id = await session(null, { with: PARTICIPANT });
    await getOrCreateSessionDocument(await loadReadableSession(id, OWNER));
    const other = await write(null);
    for (const [by, at] of [
      [PARTICIPANT, "2026-01-01"],
      [OWNER, "2100-01-01"],
    ])
      await q(
        `insert into artifacts (id, user_id, kind, ref_id, title, session_id, props, state, placement, origin_kind, created_at)
         values ($1,$2,'document',$3,'Row',$4,'{"expectedLabel":"session-document"}'::jsonb,'working','library','user',$5::timestamptz)`,
        [randomUUID(), by, other.documentId, id, at]
      );
    expect(await opens(PARTICIPANT, other.documentId)).toBe(false);
    expect(await opens(PARTICIPANT, (await findSessionDocumentId(id))!)).toBe(
      true
    );
  });

  for (const [where, workspaceId] of [
    ["in no space", null],
    ["in the space", CLIENTS],
  ] as const) {
    it(`${where}: its link opens for exactly those who read the session`, async () => {
      const id = await session(workspaceId, { with: PARTICIPANT });
      await getOrCreateSessionDocument(await loadReadableSession(id, OWNER));
      const report = (await findSessionDocumentId(id))!;
      expect(report).toBeTruthy();
      for (const who of [OWNER, PARTICIPANT, COLLEAGUE, VIEWER, OUTSIDER]) {
        const readsSession = await loadReadableSession(id, who, {
          roster: true,
        }).then(
          () => true,
          () => false
        );
        expect(readsSession, who).toBe([OWNER, PARTICIPANT].includes(who));
        expect(await opens(who, report), who).toBe(readsSession);
      }
    });
  }

  it("in no space: the participant's own AI does not open it, as it does not open the session", async () => {
    const id = await session(null, { with: PARTICIPANT });
    await getOrCreateSessionDocument(await loadReadableSession(id, OWNER));
    const report = (await findSessionDocumentId(id))!;
    expect(
      await runWithActingAgent(THEIR_AGENT, () => opens(PARTICIPANT, report))
    ).toBe(false);
  });
});

describe("a document inside a plan", () => {
  const step = (over: Record<string, unknown>) =>
    ({
      op: "create_document",
      ref: "memo",
      title: "Memo",
      content: "Text",
      ...over,
    }) as CompositeProposalOperation;
  const file = async (
    over: Record<string, unknown>,
    placement: { workspaceId?: string | null; agentUserId?: string | null } = {}
  ) => {
    const { problems, operations, documentHomes } =
      await preflightPlanOperations(db, [step(over)], OWNER, {
        workspaceId: null,
        agentUserId: AGENT,
        ...placement,
      });
    expect(problems).toEqual([]);
    const op = operations[0] as Extract<
      CompositeProposalOperation,
      { op: "create_document" }
    >;
    return { home: op.home, said: documentHomes?.[0]?.said };
  };
  /** The yes, with what the card showed. */
  const apply = async (
    sessionId: string,
    home: PlanDocumentHome | undefined,
    userId = OWNER
  ) => {
    const { documentCaller } = buildPlanCallers({
      database: db,
      userId,
      sessionOwnerUserId: OWNER,
      workspaceId: null,
      entityCaller: { update: async () => undefined },
      proposal: { id: null, sessionId: null, agentUserId: AGENT },
    });
    const { id } = await documentCaller.create({
      title: "Memo",
      content: "Text",
      entityId: null,
      sessionId,
      expectedLabel: null,
      home: home ?? null,
    });
    const [row] = await q<{ workspace_id: string | null }>(
      `select workspace_id from documents where id = $1`,
      [id]
    );
    return { id, space: row!.workspace_id };
  };

  it("of a named session goes to that work's space: the card says it, the yes does it", async () => {
    const sessionId = await session(CLIENTS);
    const { home, said } = await file({ sessionId });
    expect(home).toEqual({
      workspaceId: CLIENTS,
      space: "Clients",
      openToPod: false,
    });
    expect(planDocumentHomeLine(home)).toBe(
      "Clients: everyone in that space can read it"
    );
    expect(said).toMatch(/^Stored in Clients/);
    const { id, space } = await apply(sessionId, home);
    expect(space).toBe(CLIENTS);
    expect(await opens(COLLEAGUE, id)).toBe(true);
    expect(await opens(OUTSIDER, id)).toBe(false);
  });

  it("follows the same rule: a smaller space, an open one, nobody else", async () => {
    const about = await session(OPEN, { subject: await record(MONEY) });
    expect((await file({ sessionId: about })).home?.workspaceId).toBe(MONEY);
    const open = await file({ sessionId: await session(OPEN) });
    expect(planDocumentHomeLine(open.home)).toBe(
      "Strategy: everyone on this pod can read it"
    );
    const alone = await file({ sessionId: await session(READ_ONLY) });
    expect(alone.home).toEqual({ workspaceId: null });
    expect(planDocumentHomeLine(alone.home)).toBe("Kept for you alone");
  });

  it("a session named in the step is not a guess", async () => {
    const sessionId = await session(CLIENTS);
    const { home } = await runWithDerivedSession(sessionId, () =>
      file({ sessionId })
    );
    expect(home?.workspaceId).toBe(CLIENTS);
  });

  it("as before: a person's plan, a plan in a space, a record's body, no session", async () => {
    const sessionId = await session(CLIENTS);
    expect((await file({ sessionId }, { agentUserId: null })).home).toBe(
      undefined
    );
    expect((await file({ sessionId }, { workspaceId: MONEY })).home).toBe(
      undefined
    );
    expect(
      (await file({ sessionId, entityId: await record(CLIENTS) })).home
    ).toBe(undefined);
    expect((await file({})).home).toBe(undefined);
  });

  it("only the pod says where: a place a caller sends is refused, or overwritten when the plan is revised", async () => {
    const sent = { home: { workspaceId: MONEY, space: "Money" } };
    expect(
      captureInputKeyProblems({
        entities: [],
        relations: [],
        plan: {
          documents: [{ ref: "memo", title: "M", content: "T", ...sent }],
        },
      })
    ).toEqual([expect.stringMatching(/`home` is set by the pod/)]);
    expect((await file(sent)).home).toBe(undefined);
    expect(
      (await file({ ...sent, sessionId: await session(CLIENTS) })).home
        ?.workspaceId
    ).toBe(CLIENTS);
  });

  it("is judged by the rules of the space it goes to", async () => {
    const rule = (scope: string, workspaceId: string | null, verdict: string) =>
      q(
        `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, created_by, created_at)
         values ($1,'agent',$2,$3,$4,'action','document.create',$5,$6,now())`,
        [randomUUID(), AGENT, scope, workspaceId, verdict, OWNER]
      );
    await rule("pod", null, "auto");
    await rule("workspace", CLIENTS, "propose");
    const verdict = async (workspaceId: string | null) =>
      (
        await captureGraphMemberVerdict({
          agentUserId: AGENT,
          userId: OWNER,
          workspaceId: null,
          operations: [step({ home: { workspaceId } })],
        })
      ).proposes;
    try {
      expect(await verdict(null)).toBe(false);
      expect(await verdict(MONEY)).toBe(false);
      expect(await verdict(CLIENTS)).toBe(true);
    } finally {
      await q(`delete from governance_rules`);
    }
  });

  it("no longer allowed to write there when the yes comes: kept for the person, never wider", async () => {
    const { id, space } = await apply(await session(CLIENTS), {
      workspaceId: READ_ONLY,
      space: "Archive",
      openToPod: false,
    });
    expect(space).toBeNull();
    expect(await opens(COLLEAGUE, id)).toBe(false);
  });

  it("the space was opened to the pod before the yes: kept for the person; shown as open, it goes there", async () => {
    const sessionId = await session(CLIENTS);
    const { home } = await file({ sessionId });
    const visibility = (v: string) =>
      q(`update workspaces set settings = $1::jsonb where id = $2`, [
        JSON.stringify({ workspaceVisibility: v }),
        CLIENTS,
      ]);
    try {
      for (const wider of ["pod_visible", "pod_joinable"]) {
        await visibility(wider);
        const { id, space } = await apply(sessionId, home);
        expect(space).toBeNull();
        expect(await opens(OUTSIDER, id)).toBe(false);
      }
    } finally {
      await visibility("members");
    }
    const open = await file({ sessionId: await session(OPEN) });
    expect((await apply(sessionId, open.home)).space).toBe(OPEN);
  });
});
