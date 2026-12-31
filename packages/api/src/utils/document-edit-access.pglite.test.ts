/**
 * DOCUMENT EDIT RIGHTS follow the document's own floor (founder decision D-gov,
 * 2026-09-25) — driven through the REAL `loadEditableDocument` /
 * `loadReadableDocument`, the real access-layer `documents` VisibilityRule
 * (`scopedDb`) and the real `assertWorkspaceWrite`, on PGlite.
 *
 * Pinned:
 *   - workspace document: an editor member may edit; a viewer member may READ
 *     but not edit; a non-member gets NOT_FOUND (cannot probe ids);
 *   - pod-wide document: only its owner edits;
 *   - project document (its ENTITY carries a `belongs_to_project` edge; the
 *     document is that entity's body via `entities.document_id`): an editor+
 *     project member may edit even without workspace membership; a viewer
 *     project member may read, not edit; `visible_to` (client portal) exposure
 *     to a GUEST project member grants read, never edit;
 *   - a document FOLLOWS ITS ENTITY: the body of a pod-shared entity (pod-wide
 *     entity + live pod-wide facet) is readable AND editable by a pod member;
 *     a standalone pod-wide document stays owner-only; a non-pod-member, or a
 *     document whose entity's facet was detached, gets nothing.
 *
 * FIXTURE CORRECTED (Sites W2 S2). Until then the project/portal fixtures
 * inserted exposure edges whose `source_entity_id` was a DOCUMENT id. No
 * production writer ever produces that shape (every `linkEntityToProject` and
 * `exposeToAnchor` edge sources from an ENTITY), so this file pinned an
 * unreachable path as correct, while the real shape — a document that is the
 * body of an exposed entity — matched nothing in the read floor or the edit
 * gate. The assertions are unchanged; the fixtures now use the real shape
 * (edges from entities EP / EC whose `document_id` is PROJECT_DOC /
 * PORTAL_DOC), and the portal client holds the `guest` role.
 *
 * What this CANNOT see: production Postgres (tables are generated from the
 * Drizzle definitions without FKs/NOT NULL/enums).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  canEditDocument,
  loadEditableDocument,
  loadReadableDocument,
  resolveDocumentRoomAccess,
} from "./document-edit-access.js";
import {
  UNCHOSEN_VIEWERS,
  UNCHOSEN_VIEWER_CHOICES,
  type UnchosenViewers,
} from "@synap-core/types/grants";
import { holdsProjectRole } from "./project-board.js";

const OWNER = "owner-1";
const EDITOR = "ws-editor";
const VIEWER = "ws-viewer";
const STRANGER = "stranger";
const PROJ_EDITOR = "proj-editor";
const PROJ_VIEWER = "proj-viewer";
const CLIENT = "portal-client";
const POD_MEMBER = "pod-member";

const WS = randomUUID();
const PROJECT = randomUUID();
const CLIENT_ANCHOR = randomUUID();
const WS_DOC = randomUUID();
const POD_DOC = randomUUID();
const PROJECT_DOC = randomUUID();
const PORTAL_DOC = randomUUID();
const SHARED_BODY_DOC = randomUUID();
const DETACHED_BODY_DOC = randomUUID();
const SHARED_ENTITY = randomUUID();
const DETACHED_ENTITY = randomUUID();
// The entities whose BODIES are the project / portal documents.
const PROJECT_ENTITY = randomUUID();
const PORTAL_ENTITY = randomUUID();
// A legacy canvas: its document carries NO workspace (views.create before
// ea3a1d62), its view does. And a pod-wide canvas (view without workspace).
const CANVAS_DOC = randomUUID();
const POD_CANVAS_DOC = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor'),($4,$2,$5,'viewer')`,
    [randomUUID(), WS, EDITOR, randomUUID(), VIEWER]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'editor'),($4,$2,$5,'viewer'),($6,$7,$8,'guest')`,
    [
      randomUUID(),
      PROJECT,
      PROJ_EDITOR,
      randomUUID(),
      PROJ_VIEWER,
      randomUUID(),
      CLIENT_ANCHOR,
      CLIENT,
    ]
  );
  for (const [id, ws] of [
    [WS_DOC, WS],
    [POD_DOC, null],
    [PROJECT_DOC, null],
    [PORTAL_DOC, null],
    [SHARED_BODY_DOC, null],
    [DETACHED_BODY_DOC, null],
    [CANVAS_DOC, null],
    [POD_CANVAS_DOC, null],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,'Doc','markdown',1,1)`,
      [id, OWNER, ws]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id) values ($1,$2,null,'Project note',$3),($4,$2,null,'Portal note',$5)`,
    [PROJECT_ENTITY, OWNER, PROJECT_DOC, PORTAL_ENTITY, PORTAL_DOC]
  );
  await q(
    // `state` is written out here; the shared DDL would default it to 'active'
    // as well, so a row without it is live too.
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state) values ($1,$2,$3,$4,'belongs_to_project','active'),($5,$2,$6,$7,'visible_to','active')`,
    [
      randomUUID(),
      OWNER,
      PROJECT_ENTITY,
      PROJECT,
      randomUUID(),
      PORTAL_ENTITY,
      CLIENT_ANCHOR,
    ]
  );
  await q(
    `insert into views (id, workspace_id, user_id, type, name, document_id) values ($1,$2,$3,'whiteboard','Board',$4),($5,null,$3,'whiteboard','My board',$6)`,
    [randomUUID(), WS, OWNER, CANVAS_DOC, randomUUID(), POD_CANVAS_DOC]
  );
  // Pod membership: the owner and one member (EDITOR / STRANGER are not).
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner'),($3,$4,'member')`,
    [randomUUID(), OWNER, randomUUID(), POD_MEMBER]
  );
  // Two pod-wide entities whose bodies are documents; one carries a LIVE
  // pod-wide facet (pod-shared), the other's facet was detached.
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id) values ($1,$2,null,'Shared note',$3),($4,$2,null,'Unshared note',$5)`,
    [SHARED_ENTITY, OWNER, SHARED_BODY_DOC, DETACHED_ENTITY, DETACHED_BODY_DOC]
  );
  // Decision B (2026-09-27): a pod-wide facet shares only with a pod member in
  // a space its ROLE is granted to — so the facets wear a shared role granted
  // to SHARE_WS, of which POD_MEMBER is a member (row-level proof of the
  // not-granted case lives in access/shared-role-visibility.pglite.test.ts).
  const SHARED_ROLE = randomUUID();
  const SHARE_WS = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope) values ($1,'client','Client','role','shared')`,
    [SHARED_ROLE]
  );
  await q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
    [SHARED_ROLE, SHARE_WS]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'viewer')`,
    [randomUUID(), SHARE_WS, POD_MEMBER]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, workspace_id, deleted_at) values ($1,$2,$5,null,null),($3,$4,$5,null,now())`,
    [randomUUID(), SHARED_ENTITY, randomUUID(), DETACHED_ENTITY, SHARED_ROLE]
  );
}, 60_000);

describe("document edit rights follow the document's floor", () => {
  it("workspace document: editor edits, viewer reads only, stranger cannot see it", async () => {
    expect(await codeOf(loadEditableDocument(EDITOR, WS_DOC))).toBe("OK");
    expect(await codeOf(loadReadableDocument(VIEWER, WS_DOC))).toBe("OK");
    expect(await codeOf(loadEditableDocument(VIEWER, WS_DOC))).toBe(
      "FORBIDDEN"
    );
    expect(await codeOf(loadEditableDocument(STRANGER, WS_DOC))).toBe(
      "NOT_FOUND"
    );
  });

  it("pod-wide document: only the owner edits", async () => {
    expect(await codeOf(loadEditableDocument(OWNER, POD_DOC))).toBe("OK");
    expect(await codeOf(loadEditableDocument(EDITOR, POD_DOC))).toBe(
      "NOT_FOUND"
    );
  });

  it("project document: an editor project member edits; a viewer project member reads only", async () => {
    expect(await codeOf(loadEditableDocument(PROJ_EDITOR, PROJECT_DOC))).toBe(
      "OK"
    );
    expect(await codeOf(loadReadableDocument(PROJ_VIEWER, PROJECT_DOC))).toBe(
      "OK"
    );
    expect(await codeOf(loadEditableDocument(PROJ_VIEWER, PROJECT_DOC))).toBe(
      "FORBIDDEN"
    );
  });

  it("visible_to (client portal) exposure grants read, never edit", async () => {
    expect(await codeOf(loadReadableDocument(CLIENT, PORTAL_DOC))).toBe("OK");
    expect(await codeOf(loadEditableDocument(CLIENT, PORTAL_DOC))).toBe(
      "FORBIDDEN"
    );
  });

  it("a document follows its pod-shared entity: a pod member reads AND edits its body", async () => {
    expect(
      await codeOf(loadReadableDocument(POD_MEMBER, SHARED_BODY_DOC))
    ).toBe("OK");
    expect(
      await codeOf(loadEditableDocument(POD_MEMBER, SHARED_BODY_DOC))
    ).toBe("OK");
  });

  it("a standalone pod-level document stays owner-only for pod members", async () => {
    expect(await codeOf(loadEditableDocument(POD_MEMBER, POD_DOC))).toBe(
      "NOT_FOUND"
    );
    expect(await codeOf(loadEditableDocument(OWNER, POD_DOC))).toBe("OK");
  });

  it("a detached facet shares nothing, and a non-pod-member gets nothing", async () => {
    expect(
      await codeOf(loadEditableDocument(POD_MEMBER, DETACHED_BODY_DOC))
    ).toBe("NOT_FOUND");
    expect(await codeOf(loadEditableDocument(STRANGER, SHARED_BODY_DOC))).toBe(
      "NOT_FOUND"
    );
  });
});

/**
 * `canEditDocument` — the reader's `canEdit` (documents.get). It must be the
 * SAME gate as the writes, and a failed membership read must be an ERROR,
 * never a quiet "cannot edit" (EMPTY ≠ FAILED).
 */
describe("canEditDocument = the edit gate as a boolean", () => {
  // The row as a reader who can see it (the owner is not a workspace member).
  const READER: Record<string, string> = {
    [WS_DOC]: EDITOR,
    [PROJECT_DOC]: PROJ_EDITOR,
    [PORTAL_DOC]: CLIENT,
    [SHARED_BODY_DOC]: POD_MEMBER,
    [POD_DOC]: OWNER,
  };
  const row = (id: string) => loadReadableDocument(READER[id]!, id);

  it("agrees with loadEditableDocument on every floor", async () => {
    const allowed = async (u: string, id: string) =>
      (await canEditDocument(u, await row(id))).allowed;
    expect(await allowed(EDITOR, WS_DOC)).toBe(true);
    expect(await allowed(VIEWER, WS_DOC)).toBe(false);
    expect(await allowed(PROJ_EDITOR, PROJECT_DOC)).toBe(true);
    expect(await allowed(PROJ_VIEWER, PROJECT_DOC)).toBe(false);
    expect(await allowed(CLIENT, PORTAL_DOC)).toBe(false);
    expect(await allowed(POD_MEMBER, SHARED_BODY_DOC)).toBe(true);
    expect(await allowed(OWNER, POD_DOC)).toBe(true);
    expect(await allowed(POD_MEMBER, POD_DOC)).toBe(false);
  });

  it("says WHY with a machine code, null when allowed", async () => {
    const verdict = async (u: string, id: string) =>
      canEditDocument(u, await row(id));
    expect(await verdict(EDITOR, WS_DOC)).toEqual({
      allowed: true,
      reason: null,
    });
    // a workspace viewer
    expect((await verdict(VIEWER, WS_DOC)).reason).toBe("view_only");
    // a project viewer / a portal guest: a membership that does not write
    expect((await verdict(PROJ_VIEWER, PROJECT_DOC)).reason).toBe("view_only");
    expect((await verdict(CLIENT, PORTAL_DOC)).reason).toBe("view_only");
    // a workspace document reached with no membership at all
    expect((await verdict(STRANGER, WS_DOC)).reason).toBe("not_member");
    // someone else's personal pod-wide document
    expect((await verdict(POD_MEMBER, POD_DOC)).reason).toBe("not_owner");
  });

  it("pod_shared_read: a pod-shared body, pod role without write", async () => {
    await q(`update pod_members set pod_role = 'guest' where user_id = $1`, [
      POD_MEMBER,
    ]);
    try {
      expect(
        (await canEditDocument(POD_MEMBER, await row(SHARED_BODY_DOC))).reason
      ).toBe("pod_shared_read");
    } finally {
      await q(`update pod_members set pod_role = 'member' where user_id = $1`, [
        POD_MEMBER,
      ]);
    }
  });

  it("a failed membership read is an error, not canEdit: false", async () => {
    const doc = await row(WS_DOC);
    await h.client!.exec(
      `alter table workspace_members rename to workspace_members_gone`
    );
    try {
      await expect(canEditDocument(VIEWER, doc)).rejects.toBeTruthy();
    } finally {
      await h.client!.exec(
        `alter table workspace_members_gone rename to workspace_members`
      );
    }
    expect((await canEditDocument(VIEWER, doc)).allowed).toBe(false);
  });
});

/**
 * A document OWNED BY A VIEW takes its view's floor — through the same three
 * doors (`loadReadableDocument` = documents.get, `canEditDocument`, the room),
 * so they cannot disagree. The fixture is the legacy shape: the document has
 * NO workspace, the view has one.
 */
describe("a view-owned document takes its view's floor", () => {
  it("a workspace member of the view is admitted (editor edits, viewer reads)", async () => {
    expect(await codeOf(loadReadableDocument(EDITOR, CANVAS_DOC))).toBe("OK");
    expect(await codeOf(loadEditableDocument(EDITOR, CANVAS_DOC))).toBe("OK");
    expect(await resolveDocumentRoomAccess(EDITOR, CANVAS_DOC)).toBe("edit");
    expect(await codeOf(loadReadableDocument(VIEWER, CANVAS_DOC))).toBe("OK");
    expect(await resolveDocumentRoomAccess(VIEWER, CANVAS_DOC)).toBe("read");
    const verdict = await canEditDocument(
      VIEWER,
      await loadReadableDocument(VIEWER, CANVAS_DOC)
    );
    expect(verdict).toEqual({ allowed: false, reason: "view_only" });
  });

  it("a non-member of the view's workspace is refused", async () => {
    expect(await codeOf(loadReadableDocument(STRANGER, CANVAS_DOC))).toBe(
      "NOT_FOUND"
    );
    expect(await resolveDocumentRoomAccess(STRANGER, CANVAS_DOC)).toBe("none");
    expect(await resolveDocumentRoomAccess(POD_MEMBER, CANVAS_DOC)).toBe(
      "none"
    );
  });

  it("a pod-wide view stays its owner's", async () => {
    expect(await resolveDocumentRoomAccess(OWNER, POD_CANVAS_DOC)).toBe("edit");
    expect(await resolveDocumentRoomAccess(EDITOR, POD_CANVAS_DOC)).toBe(
      "none"
    );
  });
});

/**
 * `resolveDocumentRoomAccess` — the realtime (Yjs) room floor. The realtime
 * server consumes exactly this function, so these rows ARE the room gate:
 * edit for an editor, read-only for a reader, nothing for anyone the read
 * floor hides — including a member of some OTHER workspace opening a pod-wide
 * document (the old gate's "any workspace membership" fallback).
 */
describe("resolveDocumentRoomAccess = the Yjs room floor", () => {
  it("edit / read / none follow the document's own floor", async () => {
    expect(await resolveDocumentRoomAccess(EDITOR, WS_DOC)).toBe("edit");
    expect(await resolveDocumentRoomAccess(VIEWER, WS_DOC)).toBe("read");
    expect(await resolveDocumentRoomAccess(STRANGER, WS_DOC)).toBe("none");
    expect(await resolveDocumentRoomAccess(PROJ_VIEWER, PROJECT_DOC)).toBe(
      "read"
    );
    // A portal GUEST reads released versions only; the live room carries the
    // working draft, so a guest is not admitted to it.
    expect(await resolveDocumentRoomAccess(CLIENT, PORTAL_DOC)).toBe("none");
    expect(await resolveDocumentRoomAccess(POD_MEMBER, SHARED_BODY_DOC)).toBe(
      "edit"
    );
    expect(await resolveDocumentRoomAccess(OWNER, POD_DOC)).toBe("edit");
  });

  it("a no-workspace document does NOT admit a member of another workspace", async () => {
    // EDITOR is an editor member of WS; POD_DOC is the owner's personal doc.
    expect(await resolveDocumentRoomAccess(EDITOR, POD_DOC)).toBe("none");
    expect(await resolveDocumentRoomAccess(VIEWER, POD_DOC)).toBe("none");
  });

  it("an unknown document is none", async () => {
    expect(await resolveDocumentRoomAccess(OWNER, randomUUID())).toBe("none");
  });
});

/** Runs `check` under each answer the switch for unchosen viewers can give. */
async function underEachAnswer(
  check: (until: UnchosenViewers) => Promise<void>
): Promise<void> {
  const now = UNCHOSEN_VIEWERS.until;
  try {
    for (const until of UNCHOSEN_VIEWER_CHOICES) {
      UNCHOSEN_VIEWERS.until = until;
      await check(until);
    }
  } finally {
    UNCHOSEN_VIEWERS.until = now;
  }
}

describe("a project gives no more than the seat held in its space", () => {
  const SPACE = randomUUID();
  const SITE = randomUUID();
  const DESK = randomUUID(); // another space, whose document the project shows
  const DESK_DOC = randomUUID();
  const LOOSE_DOC = randomUUID(); // kept in no space, filed in the project
  const BOARD_DOC = randomUUID();
  // In the space: only views, or changes things. In the project: as named.
  const VIEWS_AND_EDITS = "space-viewer-project-editor";
  const EDITS_ONLY_THERE = "no-space-seat-project-editor";
  const VIEWS_AND_OWNS = "space-viewer-project-owner";
  const WRITES_AND_OWNS = "space-editor-project-owner";
  const OWNS_ONLY_THERE = "no-space-seat-project-owner";
  const VIEWS_THE_DESK = "desk-viewer-project-editor";
  const OWNS_VIEWS_DESK = "desk-viewer-project-owner";
  // A Member there: their change to a record asks first, it is not refused.
  const MEMBER_THERE = "member-project-editor";
  // Given on the project before team roles; no such seat is given any more.
  const ADMINS = "no-space-seat-project-admin";
  const VIEWS_AND_ADMINS = "space-viewer-project-admin";

  // A viewer seat nobody chose the role of: the switch says what it may do.
  const OLD_SEAT = "unpointed-viewer-project-editor";

  // The default rows a seat points to once its role is chosen.
  const MEMBER_ROLE = randomUUID();
  const VIEWER_ROLE = randomUUID();
  const pointer = (who: string) =>
    who === OLD_SEAT ? null : who === MEMBER_THERE ? MEMBER_ROLE : VIEWER_ROLE;

  beforeAll(async () => {
    await q(
      `insert into grant_roles (id, name, permissions, for_people, base, acts, system_key) values ($1,'Member',ARRAY['*.read']::text[],true,'viewer','{}'::jsonb,'member'),($2,'Viewer',ARRAY['*.read']::text[],true,'viewer','{}'::jsonb,'viewer')`,
      [MEMBER_ROLE, VIEWER_ROLE]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Site')`,
      [SITE, OWNER, SPACE]
    );
    for (const [who, space, project] of [
      [VIEWS_AND_EDITS, "viewer", "editor"],
      [EDITS_ONLY_THERE, null, "editor"],
      [VIEWS_AND_OWNS, "viewer", "owner"],
      [WRITES_AND_OWNS, "editor", "owner"],
      [OWNS_ONLY_THERE, null, "owner"],
      [VIEWS_THE_DESK, null, "editor"],
      [OWNS_VIEWS_DESK, null, "owner"],
      [MEMBER_THERE, "viewer", "editor"],
      [OLD_SEAT, "viewer", "editor"],
      [ADMINS, null, "admin"],
      [VIEWS_AND_ADMINS, "viewer", "admin"],
    ] as const) {
      if (space)
        await q(
          `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,$4,$5)`,
          [
            randomUUID(),
            SPACE,
            who,
            space,
            space === "viewer" ? pointer(who) : null,
          ]
        );
      await q(
        `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), SITE, who, project]
      );
    }
    for (const who of [VIEWS_THE_DESK, OWNS_VIEWS_DESK, MEMBER_THERE, OLD_SEAT])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'viewer',$4)`,
        [randomUUID(), DESK, who, pointer(who)]
      );
    for (const [doc, space] of [
      [DESK_DOC, DESK],
      [LOOSE_DOC, null],
      [BOARD_DOC, null],
    ] as const)
      await q(
        `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision) values ($1,$2,$3,'Doc','markdown',1,1)`,
        [doc, OWNER, space]
      );
    for (const [doc, space] of [
      [DESK_DOC, DESK],
      [LOOSE_DOC, null],
    ] as const) {
      const record = randomUUID();
      await q(
        `insert into entities (id, user_id, workspace_id, title, document_id) values ($1,$2,$3,'Note',$4)`,
        [record, OWNER, space, doc]
      );
      await q(
        `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state) values ($1,$2,$3,$4,'belongs_to_project','active')`,
        [randomUUID(), OWNER, record, SITE]
      );
    }
    await q(
      `insert into views (id, workspace_id, user_id, project_id, type, name, document_id, exposed_at, metadata) values ($1,null,$2,$3,'whiteboard','Board',$4,now(),'{"scopedSurface":true}'::jsonb)`,
      [randomUUID(), OWNER, SITE, BOARD_DOC]
    );
  });

  it.each([
    ["a document kept in another space", DESK_DOC],
    ["a document kept in no space, filed in the project", LOOSE_DOC],
  ])(
    "%s: saved by who writes in the project's space or holds no seat there",
    async (_, doc) => {
      expect(await codeOf(loadReadableDocument(VIEWS_AND_EDITS, doc))).toBe(
        "OK"
      );
      expect(await codeOf(loadEditableDocument(VIEWS_AND_EDITS, doc))).toBe(
        "FORBIDDEN"
      );
      expect(
        await canEditDocument(
          VIEWS_AND_EDITS,
          await loadReadableDocument(VIEWS_AND_EDITS, doc)
        )
      ).toEqual({ allowed: false, reason: "view_only" });
      for (const who of [EDITS_ONLY_THERE, WRITES_AND_OWNS, OWNS_ONLY_THERE])
        expect(await codeOf(loadEditableDocument(who, doc)), who).toBe("OK");
    }
  );

  it("who only views the document's own space reads it, the project's owner too, and saves the project's others", async () => {
    expect(await codeOf(loadReadableDocument(VIEWS_THE_DESK, DESK_DOC))).toBe(
      "OK"
    );
    expect(await codeOf(loadEditableDocument(VIEWS_THE_DESK, DESK_DOC))).toBe(
      "FORBIDDEN"
    );
    expect(await codeOf(loadEditableDocument(OWNS_VIEWS_DESK, DESK_DOC))).toBe(
      "FORBIDDEN"
    );
    for (const who of [VIEWS_THE_DESK, OWNS_VIEWS_DESK, VIEWS_AND_OWNS])
      expect(await codeOf(loadEditableDocument(who, LOOSE_DOC)), who).toBe(
        "OK"
      );
  });

  it("a Member of the space keeps the project's documents and board", async () => {
    for (const doc of [DESK_DOC, LOOSE_DOC])
      expect(await codeOf(loadEditableDocument(MEMBER_THERE, doc))).toBe("OK");
    expect(await resolveDocumentRoomAccess(MEMBER_THERE, BOARD_DOC)).toBe(
      "edit"
    );
  });

  it("a viewer seat nobody chose the role of: documents and board follow the switch", () =>
    underEachAnswer(async (until) => {
      const onlyViews = until === "views";
      for (const doc of [DESK_DOC, LOOSE_DOC])
        expect(await codeOf(loadEditableDocument(OLD_SEAT, doc))).toBe(
          onlyViews ? "FORBIDDEN" : "OK"
        );
      expect(await resolveDocumentRoomAccess(OLD_SEAT, BOARD_DOC)).toBe(
        onlyViews ? "read" : "edit"
      );
      // A chosen Viewer only views, whatever it says.
      expect(await resolveDocumentRoomAccess(VIEWS_AND_EDITS, BOARD_DOC)).toBe(
        "read"
      );
    }));

  it("the project's board: its owner keeps it whatever their seat in the space, an admin unless they only view there", async () => {
    for (const [who, room, manages] of [
      [VIEWS_AND_EDITS, "read", false],
      [VIEWS_AND_OWNS, "edit", true],
      [EDITS_ONLY_THERE, "edit", false],
      [WRITES_AND_OWNS, "edit", true],
      [OWNS_ONLY_THERE, "edit", true],
      [ADMINS, "edit", true],
      [VIEWS_AND_ADMINS, "read", false],
    ] as const) {
      expect(await resolveDocumentRoomAccess(who, BOARD_DOC), who).toBe(room);
      expect(await holdsProjectRole(who, SITE, "manage"), who).toBe(manages);
    }
  });
});
