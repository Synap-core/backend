/**
 * A session's report is recognised by who wrote it: the pod, for the session's
 * owner (`getOrCreateSessionDocument`). The REAL output doors and the REAL
 * report read and section write, on PGlite.
 *
 * Also held here: honest reports still open, the ones an older migration (0445)
 * moved from an agent to its person included.
 *
 * Stubbed: storage (in memory), side effects.
 */
import { createHash, randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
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
    download: async (key: string) => h.blobs.get(key) ?? "",
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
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
  createDocumentWithContent,
  db,
  eventRepository,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { artifactsRouter } from "../../routers/artifacts.js";
import { focusSessionsRouter } from "../../routers/focus-sessions.js";
import { registerArtifactsRoutes } from "../../routers/hub-protocol/rest/artifacts.js";
import { registerDocumentsRoutes } from "../../routers/hub-protocol/rest/documents.js";
import { registerFocusSessionsRoutes } from "../../routers/hub-protocol/rest/focus-sessions.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerArtifactExecutors } from "../../routers/proposals/executors/artifact.js";
import { recordSessionArtifact } from "../focus-sessions/record-session-artifact.js";
import {
  findSessionDocumentId,
  getOrCreateSessionDocument,
  loadOwnedSession,
  SESSION_DOCUMENT_LABEL,
} from "./session-document.js";
import {
  readSessionDocument,
  upsertSessionDocumentSection,
} from "./upsert-section.js";

const OWNER = randomUUID();
const AGENT = randomUUID(); // the owner's
const MAKERLESS = randomUUID(); // an agent nobody is noted to have made
const OTHER = randomUUID();
const SPACE = randomUUID();
const WORDS = "The owner's own words";
const LABEL = { expectedLabel: SESSION_DOCUMENT_LABEL };

const q = <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function session(userId: string, expectedOutputs: unknown[] = []) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status, expected_outputs) values ($1,$2,'Work','Work','active',$3::jsonb)`,
    [id, userId, JSON.stringify(expectedOutputs)]
  );
  return id;
}

/** A document of the owner's, stored in the shared space or in none. */
async function ownersDocument(workspaceId: string | null = null) {
  const { id } = await createDocumentWithContent(db, eventRepository, {
    ownerUserId: OWNER,
    workspaceId,
    title: "Plan",
    type: "markdown",
    content: WORDS,
    mimeType: "text/markdown",
    provenance: { createdByKind: "human", createdByUserId: OWNER },
  });
  return id;
}

const storedRow = (
  sessionId: string,
  refId: string,
  userId: string,
  createdAt = "2026-01-01"
) =>
  q(
    `insert into artifacts (id, user_id, kind, ref_id, title, session_id, props, state, placement, origin_kind, created_at)
     values ($1,$2,'document',$3,'Row',$4,$5::jsonb,'working','library','user',$6::timestamptz)`,
    [randomUUID(), userId, refId, sessionId, JSON.stringify(LABEL), createdAt]
  );

const report = (sessionId: string, userId: string) =>
  readSessionDocument({ sessionId, userId, roster: true });
const marked = (sessionId: string) =>
  q(
    `select id from artifacts where session_id = $1 and props->>'expectedLabel' = $2`,
    [sessionId, SESSION_DOCUMENT_LABEL]
  );

const as = (userId: string) =>
  ({
    userId,
    workspaceId: SPACE,
    workspaceRole: "editor",
    authenticated: true,
  }) as never;

async function hub(path: string, body?: unknown) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", OTHER);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerArtifactsRoutes(app);
  registerDocumentsRoutes(app);
  registerFocusSessionsRoutes(app);
  if (body === undefined) return app.request(path);
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type, by] of [
    [OWNER, "human", null],
    [OTHER, "human", null],
    [AGENT, "agent", OWNER],
    [MAKERLESS, "agent", null],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,$3,$4)`,
      [id, `${id}@example.test`, type, by]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [id, role] of [
    [OWNER, "owner"],
    [OTHER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, id, role]
    );
  registerArtifactExecutors();
}, 120_000);

describe("the doors that record an output", () => {
  const row = async (sessionId: string) => ({
    kind: "document" as const,
    refId: await ownersDocument(),
    title: "Row",
    sessionId,
    props: LABEL,
  });

  it("the ledger: refused, nothing recorded", async () => {
    const id = await session(OTHER);
    await expect(
      artifactsRouter.createCaller(as(OTHER)).create(await row(id))
    ).rejects.toThrow(/reserved/);
    expect(await marked(id)).toEqual([]);
    expect((await report(id, OTHER)).content).toBeNull();
  });

  it("the Hub's ledger: refused, nothing recorded", async () => {
    const id = await session(OTHER);
    const res = await hub("/artifacts", {
      ...(await row(id)),
      userId: OTHER,
      workspaceId: SPACE,
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/reserved/);
    expect(await marked(id)).toEqual([]);
  });

  it("an approved request: refused, nothing recorded", async () => {
    const id = await session(OTHER);
    await expect(
      proposalExecRegistry.resolveExact("artifact/create")!.execute({
        proposal: {
          id: randomUUID(),
          workspaceId: SPACE,
          createdBy: OTHER,
          data: { ...(await row(id)), workspaceId: SPACE },
        },
        payload: {},
        userId: OTHER,
        input: { proposalId: randomUUID() },
        ctx: {},
        deps: {},
      } as never)
    ).rejects.toThrow(/reserved/);
    expect(await marked(id)).toEqual([]);
  });

  it("attaching an output, however the label is spelled: refused", async () => {
    const id = await session(OTHER);
    const refId = await ownersDocument(SPACE);
    for (const expectedLabel of [
      SESSION_DOCUMENT_LABEL,
      " Session-Document ",
    ]) {
      await expect(
        focusSessionsRouter.createCaller(as(OTHER)).attachOutput({
          sessionId: id,
          kind: "document",
          refId,
          expectedLabel,
        })
      ).rejects.toThrow(/reserved/);
      const res = await hub(`/focus-sessions/${id}/outputs`, {
        kind: "document",
        refId,
        expectedLabel,
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toMatch(/reserved/);
    }
    expect(await marked(id)).toEqual([]);
  });

  it("any other writer, by label or by a slot declared with it: a plain output", async () => {
    const id = await session(OTHER, [
      { key: "slot-1", kind: "document", label: SESSION_DOCUMENT_LABEL },
    ]);
    const refId = await ownersDocument(SPACE);
    for (const claim of [{ expectedKey: "slot-1" }, LABEL])
      expect(
        await recordSessionArtifact({
          sessionId: id,
          workspaceId: null,
          userId: OTHER,
          kind: "document",
          refId,
          title: "Row",
          ...claim,
        })
      ).toBeTruthy();
    expect(await marked(id)).toEqual([]);
    expect((await report(id, OTHER)).content).toBeNull();
  });
});

describe("reading a session's report", () => {
  it("a row about somebody else's document is not the report", async () => {
    const id = await session(OTHER);
    const refId = await ownersDocument();
    await storedRow(id, refId, OTHER);
    expect(await report(id, OTHER)).toMatchObject({
      documentId: null,
      content: null,
    });
    // The section door starts from the same answer: it makes a new report.
    const made = await getOrCreateSessionDocument(
      await loadOwnedSession(id, OTHER)
    );
    expect(made.created).toBe(true);
    expect(made.documentId).not.toBe(refId);
  });

  it("the person's door shows no report for such a row", async () => {
    const id = await session(OTHER);
    await storedRow(id, await ownersDocument(), OTHER);
    const read = await focusSessionsRouter
      .createCaller(as(OTHER))
      .document({ sessionId: id });
    expect(read).toMatchObject({ documentId: null, content: null });
  });

  it("the Hub's door shows no report for such a row", async () => {
    const id = await session(OTHER);
    await storedRow(id, await ownersDocument(), OTHER);
    const res = await hub(`/focus-sessions/${id}/document`);
    const text = await res.text();
    expect(res.status, text).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ documentId: null, content: null });
  });

  it("a section write leaves such a row's document as it was", async () => {
    const id = await session(OTHER);
    const refId = await ownersDocument();
    await storedRow(id, refId, OTHER);
    await expect(
      upsertSessionDocumentSection({
        sessionId: id,
        userId: OTHER,
        sectionId: "summary",
        title: "Summary",
        body: "Words",
        baseVersion: 1,
      } as Parameters<typeof upsertSessionDocumentSection>[0])
    ).rejects.toThrow(/has no document yet/);
    const [doc] = await q(
      `select content_revision, storage_key from documents where id = $1`,
      [refId]
    );
    expect(h.blobs.get(doc!.storage_key)).toBe(WORDS);
  });

  it("an agent's session does not show a document of the person who made the agent", async () => {
    const id = await session(AGENT);
    const refId = await ownersDocument();
    for (const by of [AGENT, OWNER]) await storedRow(id, refId, by);
    await q(`update artifacts set actor_id = $1 where session_id = $2`, [
      AGENT,
      id,
    ]);
    expect(await report(id, AGENT)).toMatchObject({
      documentId: null,
      content: null,
    });
  });

  it("a row somebody else wrote is not the report", async () => {
    const id = await session(OWNER);
    await storedRow(id, await ownersDocument(), OTHER);
    expect(await findSessionDocumentId(id)).toBeNull();
  });

  it("a row whose owner or document cannot be read is not the report", async () => {
    const id = await session(OWNER);
    await storedRow(id, randomUUID(), OWNER);
    await storedRow(id, "not-an-id", OWNER);
    await storedRow(id, await ownersDocument(), randomUUID());
    expect(await findSessionDocumentId(id)).toBeNull();
  });
});

describe("honest reports still open", () => {
  it("the one the pod makes, and the first of two", async () => {
    const id = await session(OWNER);
    const made = await getOrCreateSessionDocument(
      await loadOwnedSession(id, OWNER)
    );
    expect(made.created).toBe(true);
    expect((await report(id, OWNER)).documentId).toBe(made.documentId);
    await storedRow(id, await ownersDocument(), OWNER, "2100-01-01");
    expect((await report(id, OWNER)).documentId).toBe(made.documentId);
    expect(
      await getOrCreateSessionDocument(await loadOwnedSession(id, OWNER))
    ).toEqual({ documentId: made.documentId, created: false });
  });

  /** What 0445 did to a row of an agent's: the agent noted, then a person's. */
  const moveRowTo = (person: string, documentId: string) =>
    q(
      `update artifacts set actor_id = coalesce(actor_id, user_id), user_id = $1 where ref_id = $2`,
      [person, documentId]
    );

  it("of an agent's session, whoever its row was moved to", async () => {
    for (const [agent, movedTo] of [
      [AGENT, null],
      [AGENT, OWNER], // who made it
      [AGENT, OTHER], // whom its key is linked to
      [MAKERLESS, OTHER], // nobody made it
    ] as const) {
      const id = await session(agent);
      const { documentId } = await getOrCreateSessionDocument(
        await loadOwnedSession(id, agent)
      );
      if (movedTo) await moveRowTo(movedTo, documentId);
      expect((await report(id, agent)).documentId).toBe(documentId);
    }
  });
});
