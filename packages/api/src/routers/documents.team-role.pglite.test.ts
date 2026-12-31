/**
 * A person's TEAM ROLE answers at the human document and view doors (0597,
 * design step 4), through the REAL `documents` router and the
 * REAL view floor (`assertViewAccess`), on PGlite with every @synap/database
 * table and the real 0597 migration (its five default rows). Stubbed: storage
 * (an in-memory blob map), the audit log, the event delivery, the read-only
 * guard.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a "Field worker" (editor base; records, and `document.read` /
 *    `view.read`) is refused `documents.create` and `documents.update` in the
 *    role's words, and a view write: the role names documents and views, so
 *    what it does not list is refused (NEGATIVE CONTROL: drop the check from
 *    `assertWorkspaceWrite` / `loadEditableDocument` / `assertViewAccess` and
 *    these go red);
 *  - a role that names records only ("Jobs only") still creates and edits a
 *    document and writes a view: what it does not name follows its base;
 *  - a plain editor (a default row) writes as before.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";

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
  return { ...actual, db, getDb: async () => db };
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
    delete: async (key: string) => {
      h.blobs.delete(key);
    },
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined),
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => null,
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { documentsRouter } from "./documents.js";
import { assertViewAccess, VIEW_ASKS_ON_PROJECT } from "./views.js";
import { roleRefusal } from "../utils/team-role-write-check.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);
const M0597 = readFileSync(
  resolve(HERE, "../../../database/migrations/0597_team_roles.sql"),
  "utf8"
);

const OWNER = randomUUID();
const FIELD = randomUUID();
const JOBS_ONLY = randomUUID();
const EDITOR = randomUUID();
const WS = randomUUID();
const DOC = randomUUID();
const VIEW = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const as = (userId: string) =>
  documentsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS,
  } as never);

const refusal = (key: string) => roleRefusal("Field worker", key);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await h.client!.exec(M0597);
  const role = async (name: string, permissions: string[]) =>
    (
      await q<{ id: string }>(
        `insert into grant_roles (name, permissions, for_people, base, came_from)
         values ($1, $2::text[], true, 'editor', 'person') returning id`,
        [name, permissions]
      )
    )[0]!.id;
  const fieldWorker = await role("Field worker", [
    "entity.engagement.read",
    "entity.engagement.update",
    "document.read",
    "view.read",
  ]);
  const jobsOnly = await role("Jobs only", [
    "entity.job.read",
    "entity.job.update",
  ]);
  for (const id of [OWNER, FIELD, JOBS_ONLY, EDITOR])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Jobs',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  for (const [userId, seat, teamRole] of [
    [OWNER, "owner", null],
    [FIELD, "editor", fieldWorker],
    [JOBS_ONLY, "editor", jobsOnly],
    [EDITOR, "editor", null],
  ] as const)
    await q(
      `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1,$2,$3,$4)`,
      [WS, userId, seat, teamRole]
    );
  const key = `${OWNER}/document/${DOC}.md`;
  h.blobs.set(key, "# Seeded\n");
  await q(
    `insert into documents (id, title, type, mime_type, workspace_id, user_id, storage_key, current_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,'Seeded','markdown','text/markdown',$2,$3,$4,1,1,0,'{}'::jsonb,now(),now())`,
    [DOC, WS, OWNER, key]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at)
     values ($1,$2,1,'# Seeded',0,'user',$3,now())`,
    [randomUUID(), DOC, OWNER]
  );
  await q(
    `insert into views (id, user_id, workspace_id, name, type, metadata) values ($1,$2,$3,'Board','table','{}'::jsonb)`,
    [VIEW, OWNER, WS]
  );
}, 120_000);

const docCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from documents`))[0]!.n;

describe("a role that names documents and views is enforced at the human doors", () => {
  it("documents.create is refused for a role with document.read and no document.create", async () => {
    const before = await docCount();
    await expect(
      as(FIELD).create({ title: "Site notes", content: "x" } as never)
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: refusal("document.create"),
    });
    expect(await docCount()).toBe(before);
  });

  it("documents.update is refused in the role's words, and the document is left as it was", async () => {
    await expect(
      as(FIELD).update({ documentId: DOC, title: "Renamed" } as never)
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: refusal("document.update"),
    });
    const [row] = await q<{ title: string }>(
      `select title from documents where id = $1`,
      [DOC]
    );
    expect(row!.title).toBe("Seeded");
  });

  it("documents.restore asks what the delete asks: a role without document.delete brings nothing back", async () => {
    // A document of their own, deleted: theirs to decide on, so only the
    // role refuses it.
    const gone = randomUUID();
    await q(
      `insert into documents (id, title, type, mime_type, workspace_id, user_id, current_version, content_revision, size, metadata, created_at, updated_at, deleted_at)
       values ($1,'Gone','markdown','text/markdown',$2,$3,1,1,0,'{}'::jsonb,now(),now(),now())`,
      [gone, WS, FIELD]
    );
    await expect(
      as(FIELD).restore({ documentId: gone } as never)
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: refusal("document.delete"),
    });
    const [row] = await q<{ deleted: boolean }>(
      `select deleted_at is not null as deleted from documents where id = $1`,
      [gone]
    );
    expect(row!.deleted).toBe(true);
  });

  it("a view write is refused for a role with view.read and no view.update", async () => {
    const view = { id: VIEW, workspaceId: WS, userId: OWNER };
    await expect(assertViewAccess(view, FIELD, "write")).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: refusal("view.update"),
    });
    await expect(assertViewAccess(view, FIELD, "delete")).rejects.toMatchObject(
      { message: refusal("view.delete") }
    );
    // Reading is the read rules'.
    await expect(
      assertViewAccess(view, FIELD, "read")
    ).resolves.toBeUndefined();
  });
});

describe("a view made in a project where their role asks first", () => {
  it("is not changed by them, in words; drawn on as before; the space's other views are theirs to change", async () => {
    const [person, project, inside, shown] = Array.from({ length: 4 }, () =>
      randomUUID()
    ) as [string, string, string, string];
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      person,
      `${person}@x.test`,
    ]);
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'editor')`,
      [WS, person]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Site')`,
      [project, OWNER, WS]
    );
    await q(
      `insert into project_members (project_id, user_id, role, team_role_id)
       values ($1,$2,'viewer',(select id from grant_roles where system_key = 'member'))`,
      [project, person]
    );
    for (const [id, exposed] of [
      [inside, null],
      [shown, new Date().toISOString()],
    ])
      await q(
        `insert into views (id, user_id, workspace_id, project_id, name, type, metadata, exposed_at)
         values ($1,$2,$3,$4,'Plan','table','{}'::jsonb,$5)`,
        [id, OWNER, WS, project, exposed]
      );
    const change = (
      id: string,
      who: string,
      how: "write" | "write-content" = "write"
    ) => assertViewAccess({ id, workspaceId: WS, userId: OWNER }, who, how);
    await expect(change(inside, person)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: VIEW_ASKS_ON_PROJECT,
    });
    await expect(
      change(inside, person, "write-content")
    ).resolves.toBeUndefined();
    await expect(change(inside, EDITOR)).resolves.toBeUndefined();
    await expect(change(shown, person)).resolves.toBeUndefined();
    await expect(change(VIEW, person)).resolves.toBeUndefined();
  });
});

describe("control: what a role does not name follows its base", () => {
  it("a role that names records only creates and edits a document, and writes a view", async () => {
    await expect(
      as(JOBS_ONLY).create({ title: "Jobs notes", content: "x" } as never)
    ).resolves.toBeDefined();
    await expect(
      as(JOBS_ONLY).update({ documentId: DOC, title: "By jobs" } as never)
    ).resolves.toBeDefined();
    await expect(
      assertViewAccess(
        { id: VIEW, workspaceId: WS, userId: OWNER },
        JOBS_ONLY,
        "write"
      )
    ).resolves.toBeUndefined();
  });

  it("a plain editor (a default row) creates a document as before", async () => {
    await expect(
      as(EDITOR).create({ title: "Editor notes", content: "x" } as never)
    ).resolves.toBeDefined();
  });
});
