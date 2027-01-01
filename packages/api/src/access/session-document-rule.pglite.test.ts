/**
 * The documents SESSION-DOCUMENT rule (`sessionDocumentReadableWhere`),
 * rewritten from `documents.id::text NOT IN (<every session document the
 * reader may not read>)` to a `NOT EXISTS` probe correlated on the document
 * id. Live, 22 Dec 2026: the uncorrelated set cost ~330 ms of a 335 ms by-id
 * title read of two documents (the pod's top statements), because Postgres
 * built it in full (every session-document artifact against every session)
 * before filtering to two rows.
 *
 * Three promises, checked on PGlite against the real predicate:
 *
 *  1. SAME RULE. For every reader (the owner, a workspace member seated on the
 *     session's room, one not seated, the seated member through an agent door,
 *     a project-only member, a project guest, an outsider) the rule admits
 *     exactly the documents the previous NOT IN form admitted, kept below as
 *     the reference, each under its key's grant when it has one. A
 *     session-document artifact with a NULL `ref_id` and an unreadable session
 *     is in the fixture: in the old `NOT IN` form it would have hidden every
 *     document had the set not excluded NULL.
 *  2. SAME ROWS THROUGH THE DOOR. `scopedDb(access).findMany(documents)` read
 *     by a few ids (visible, invisible, mixed, empty) returns exactly the
 *     reader's full read narrowed to those ids, and the expected sets are
 *     spelled out so the two cannot agree on nothing; a key limited to one
 *     space included. The relational query is where an outer reference inside
 *     a subquery could break (`rosterSessionIds`), so it runs here for real.
 *     The compiled-SQL assertion (`"artifacts"."ref_id" = "documents"."id"::text`)
 *     is what catches a rename of the `documents` schema export: the relational
 *     root alias is that export's name, and the correlation needs it to equal
 *     the table name.
 *  3. ONE PROBE PER CANDIDATE. With 2,000 session documents, a read of two
 *     documents reads at most their own sessions (EXPLAIN ANALYZE output rows
 *     of the focus_sessions nodes, loops included) and looks their artifacts
 *     up through the 0567 index (the plan names `idx_artifacts_session_ref_id`).
 *     The NOT IN form reads every session (the negative control).
 *
 *  4. THE ROSTER IS A PROBE TOO. With 2,000 sessions whose rooms all seat the
 *     reader, the roster subplan of a 12-document read never touches
 *     focus_sessions. The `id IN (every seated session)` form, still the
 *     default of `sessionReadableWhere`, reads them all on top of the rest of
 *     the plan (the negative control). The roster variations of promise 1 (FK
 *     only, stamp only, another object type, an agent seat, an agent user, a
 *     removed seat, a lingering seat) each differ from a real seat by ONE
 *     predicate, so dropping any of them shows a document.
 *
 * Cannot see: the production planner on production statistics (measured on
 * the live pod instead, PR body), or constraints the Drizzle-derived tables
 * leave out.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import {
  and,
  eq,
  inArray,
  isNotNull,
  notExists,
  notInArray,
  sql,
  type SQL,
} from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { db, grantOfScope, runWithGrant } from "@synap/database";
import { artifacts, documents, focusSessions } from "@synap/database/schema";
import { AccessContext, scopedDb } from "./index.js";
import {
  sessionDocumentReadableWhere,
  sessionReadableWhere,
  type SessionReader,
} from "./session-visibility.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { documentsRouter } from "../routers/documents.js";

const q = <T = unknown>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params);

/** The rule as it was before the fix: the reference the new one must equal. */
const qb = new QueryBuilder();
function previousSessionDocumentRule(reader: SessionReader): SQL {
  return notInArray(
    sql`${documents.id}::text`,
    qb
      .select({ id: artifacts.refId })
      .from(artifacts)
      .where(
        and(
          eq(artifacts.kind, "document"),
          sql`${artifacts.props}->>'expectedLabel' = 'session-document'`,
          isNotNull(artifacts.refId),
          isNotNull(artifacts.sessionId),
          notExists(
            qb
              .select({ one: sql`1` })
              .from(focusSessions)
              .where(
                and(
                  eq(focusSessions.id, artifacts.sessionId),
                  sessionReadableWhere(reader)
                )
              )
          )
        )
      )
  );
}

const OWNER = randomUUID(); // owns every row, the pod's owner
const MEMBER = randomUUID(); // editor of WS, seated on T's room
const COLLEAGUE = randomUUID(); // editor of WS, not seated
const PROJ_ONLY = randomUUID(); // a viewer of PROJECT, nothing else
const GUEST = randomUUID(); // a guest of PROJECT, nothing else
const OUTSIDER = randomUUID(); // a known user with no access at all
// Agents hold no space seat: each reads through its person (membershipHolderIds).
const AGENT = randomUUID(); // COLLEAGUE's agent, seated on a room as "human"
const AGENT_UNOWNED = randomUUID(); // an agent nobody owns

const WS = randomUUID(); // the shared space
const PRIV = randomUUID(); // the owner's own space
const PROJECT = randomUUID();
const T = randomUUID(); // the owner's session in WS, its room seats MEMBER
const T_SOLO = randomUUID(); // the owner's session in WS, no room
const ROOM = randomUUID();
const E_FILED = randomUUID(); // entity in PRIV filed into PROJECT
const E_SHOWN = randomUUID(); // entity in PRIV shown (visible_to) to PROJECT

const D = {
  PERSONAL: randomUUID(), // pod-wide, the owner's
  SHARED: randomUUID(), // filed in WS
  PRIV: randomUUID(), // filed in PRIV
  FILED_BODY: randomUUID(), // pod-wide body of E_FILED
  SHOWN_BODY: randomUUID(), // pod-wide body of E_SHOWN
  SESSION: randomUUID(), // T's session document (in WS)
  SESSION_SOLO: randomUUID(), // T_SOLO's session document (in WS)
  ORPHAN: randomUUID(), // a session document whose session is gone
  LABEL_NO_SESSION: randomUUID(), // the label, but no session on the artifact
  OTHER_LABEL: randomUUID(), // an output of T_SOLO under another label
  // Session documents (in WS) of the ROSTER_CASES sessions below.
  SEAT_BORROWED: randomUUID(),
  SEAT_STAMP_ONLY: randomUUID(),
  SEAT_OTHER_TYPE: randomUUID(),
  SEAT_AGENT_KIND: randomUUID(),
  SEAT_AGENT_USER: randomUUID(),
  SEAT_REMOVED: randomUUID(),
  SEAT_LINGERING: randomUUID(),
};

/**
 * The owner's sessions whose room ALMOST seats a reader: each misses exactly
 * one predicate of the roster branch, so nobody but the owner reads it.
 */
const ROSTER_CASES: Array<{
  doc: string;
  why: string;
  seat: string;
  kind?: "human" | "ai_agent";
  type?: string;
  /** The session's `channel_id` when it is not the room stamped for it. */
  channelId?: string | null;
  workspaceId?: string;
  removed?: boolean;
}> = [
  {
    doc: D.SEAT_BORROWED,
    why: "its channel is the room of ANOTHER session, which seats the member",
    seat: MEMBER,
    channelId: ROOM,
    removed: true,
  },
  {
    doc: D.SEAT_STAMP_ONLY,
    why: "a channel names the session, but is not the session's channel",
    seat: MEMBER,
    channelId: null,
  },
  {
    doc: D.SEAT_OTHER_TYPE,
    why: "its channel is stamped for another type of object",
    seat: MEMBER,
    type: "entity",
  },
  {
    doc: D.SEAT_AGENT_KIND,
    why: "the seat is not a human's",
    seat: MEMBER,
    kind: "ai_agent",
  },
  {
    doc: D.SEAT_AGENT_USER,
    why: "the seat says human, the user is an agent",
    seat: AGENT,
  },
  {
    doc: D.SEAT_REMOVED,
    why: "the member was removed from the room",
    seat: MEMBER,
    removed: true,
  },
  {
    doc: D.SEAT_LINGERING,
    why: "the seat lingers in a space the member is not in",
    seat: MEMBER,
    workspaceId: PRIV,
  },
];
const nameOf = new Map<string, string>(
  Object.entries(D).map(([k, v]) => [v, k])
);
const ALL = Object.values(D);
const names = (ids: string[]) =>
  ids
    .filter((id) => nameOf.has(id))
    .map((id) => nameOf.get(id)!)
    .sort();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  for (const id of [OWNER, MEMBER, COLLEAGUE, PROJ_ONLY, GUEST, OUTSIDER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  }
  for (const [id, person] of [
    [AGENT, COLLEAGUE],
    [AGENT_UNOWNED, null],
  ] as const) {
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [id, `${id}@x.test`, person]
    );
  }
  for (const id of [OWNER, MEMBER, COLLEAGUE]) {
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,$3)`,
      [randomUUID(), id, id === OWNER ? "owner" : "member"]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Shared',$3,'{}'::jsonb),($2,'Mine',$3,'{}'::jsonb)`,
    [WS, PRIV, OWNER]
  );
  for (const [ws, user, role] of [
    [WS, OWNER, "owner"],
    [PRIV, OWNER, "owner"],
    [WS, MEMBER, "editor"],
    [WS, COLLEAGUE, "editor"],
    // A member row of an agent's own is not honoured: it grants nothing.
    [WS, AGENT_UNOWNED, "editor"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), ws, user, role]
    );
  }
  await q(`insert into projects (id, name, user_id) values ($1,'P',$2)`, [
    PROJECT,
    OWNER,
  ]);
  await q(
    `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'viewer'),($4,$2,$5,'guest')`,
    [randomUUID(), PROJECT, PROJ_ONLY, randomUUID(), GUEST]
  );
  for (const [id, body] of [
    [E_FILED, D.FILED_BODY],
    [E_SHOWN, D.SHOWN_BODY],
  ] as const) {
    await q(
      `insert into entities (id, type, user_id, workspace_id, document_id, title) values ($1,'note',$2,$3,$4,'e')`,
      [id, OWNER, PRIV, body]
    );
  }
  await q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1,$2,$3,$4,$5,'belongs_to_project'),($6,$2,$3,$7,$5,'visible_to')`,
    [randomUUID(), OWNER, PRIV, E_FILED, PROJECT, randomUUID(), E_SHOWN]
  );

  for (const [id, room] of [
    [T, ROOM],
    [T_SOLO, null],
  ] as const) {
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, channel_id, created_at, updated_at, started_at)
       values ($1,$2,$3,'g','active','{}'::jsonb,'[]'::jsonb,$4,now(),now(),now())`,
      [id, OWNER, WS, room]
    );
  }
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
     values ($1,$2,$3,'group','focus_session',$4,now(),now())`,
    [ROOM, OWNER, WS, T]
  );
  for (const m of [OWNER, MEMBER]) {
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1,$2,$3,'human','member')`,
      [randomUUID(), ROOM, m]
    );
  }

  const doc = (id: string, ws: string | null) =>
    q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision, metadata)
       values ($1,$2,$3,'Doc','markdown',1,1,'{}'::jsonb)`,
      [id, OWNER, ws]
    );
  for (const id of [D.PERSONAL, D.FILED_BODY, D.SHOWN_BODY])
    await doc(id, null);
  await doc(D.PRIV, PRIV);
  for (const id of [
    D.SHARED,
    D.SESSION,
    D.SESSION_SOLO,
    D.ORPHAN,
    D.LABEL_NO_SESSION,
    D.OTHER_LABEL,
    ...ROSTER_CASES.map((c) => c.doc),
  ])
    await doc(id, WS);

  const artifact = (
    ref: string | null,
    session: string | null,
    label: string
  ) =>
    q(
      `insert into artifacts (id, user_id, workspace_id, kind, ref_id, title, origin_kind, session_id, state, props, created_at, updated_at)
       values ($1,$2,$3,'document',$4,'a','agent',$5,'kept',$6::jsonb,now(),now())`,
      [
        randomUUID(),
        OWNER,
        WS,
        ref,
        session,
        JSON.stringify({ expectedLabel: label }),
      ]
    );
  await artifact(D.SESSION, T, "session-document");
  await artifact(D.SESSION_SOLO, T_SOLO, "session-document");
  await artifact(D.ORPHAN, randomUUID(), "session-document");
  await artifact(D.LABEL_NO_SESSION, null, "session-document");
  await artifact(D.OTHER_LABEL, T_SOLO, "Term sheet");
  for (const c of ROSTER_CASES) {
    const session = randomUUID();
    const room = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, channel_id, created_at, updated_at, started_at)
       values ($1,$2,$3,'g','active','{}'::jsonb,'[]'::jsonb,$4,now(),now(),now())`,
      [
        session,
        OWNER,
        c.workspaceId ?? WS,
        c.channelId === undefined ? room : c.channelId,
      ]
    );
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
       values ($1,$2,$3,'group',$4,$5,now(),now())`,
      [room, OWNER, c.workspaceId ?? WS, c.type ?? "focus_session", session]
    );
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1,$2,$3,$4,'member')`,
      [randomUUID(), room, c.seat, c.kind ?? "human"]
    );
    // A removal deletes the seat (channel_members has no "left" state).
    if (c.removed)
      await q(`delete from channel_members where channel_id = $1`, [room]);
    await artifact(c.doc, session, "session-document");
  }
  // No ref, unreadable (missing) session: the row that, unfiltered, would put
  // a NULL in the old NOT IN set and hide every document.
  await artifact(null, randomUUID(), "session-document");

  // The 0567 index, from the migration itself.
  await h.client!.exec(
    readFileSync(
      fileURLToPath(
        new URL(
          "../../../database/migrations/0567_artifacts_session_ref_id_idx.sql",
          import.meta.url
        )
      ),
      "utf8"
    )
  );
}, 120_000);

const IN_WS_OPEN = ["LABEL_NO_SESSION", "OTHER_LABEL", "SHARED"];

/** Each reader, and the documents it reads among ALL (spelled out). */
const READERS: Array<{
  name: string;
  access: () => AccessContext;
  reader: SessionReader;
  grant?: Parameters<typeof grantOfScope>[0];
  expected: string[];
}> = [
  {
    name: "the owner",
    access: () => AccessContext.operator({ userId: OWNER }),
    reader: { userId: OWNER, roster: true },
    // Everything but the document of a session that no longer exists.
    expected: ALL.map((id) => nameOf.get(id)!)
      .filter((n) => n !== "ORPHAN")
      .sort(),
  },
  {
    name: "a member seated on the session's room",
    access: () => AccessContext.operator({ userId: MEMBER }),
    reader: { userId: MEMBER, roster: true },
    expected: [...IN_WS_OPEN, "SESSION"].sort(),
  },
  {
    name: "the seated member's key limited to the shared space",
    access: () => AccessContext.operator({ userId: MEMBER }),
    reader: { userId: MEMBER, roster: true },
    grant: {
      permissions: ["document.read", "session.read"],
      workspaceIds: [WS],
    },
    expected: [...IN_WS_OPEN, "SESSION"].sort(),
  },
  {
    name: "an agent user seated as a human",
    access: () => AccessContext.operator({ userId: AGENT }),
    reader: { userId: AGENT, roster: true },
    // The space is COLLEAGUE's, so only `users.user_type` hides its session.
    expected: IN_WS_OPEN,
  },
  {
    name: "an agent nobody owns, with a member row of its own",
    access: () => AccessContext.operator({ userId: AGENT_UNOWNED }),
    reader: { userId: AGENT_UNOWNED, roster: true },
    expected: [],
  },
  {
    name: "a member not seated",
    access: () => AccessContext.operator({ userId: COLLEAGUE }),
    reader: { userId: COLLEAGUE, roster: true },
    expected: IN_WS_OPEN,
  },
  {
    name: "the seated member through an agent door (no roster)",
    access: () =>
      AccessContext.agent({ userId: MEMBER, agentUserId: randomUUID() }),
    reader: { userId: MEMBER, roster: false },
    expected: IN_WS_OPEN,
  },
  {
    name: "a project-only member",
    access: () => AccessContext.operator({ userId: PROJ_ONLY }),
    reader: { userId: PROJ_ONLY, roster: true },
    expected: ["FILED_BODY", "SHOWN_BODY"],
  },
  {
    name: "a project guest",
    access: () => AccessContext.operator({ userId: GUEST }),
    reader: { userId: GUEST, roster: true },
    expected: ["SHOWN_BODY"],
  },
  {
    name: "an outsider",
    access: () => AccessContext.operator({ userId: OUTSIDER }),
    reader: { userId: OUTSIDER, roster: true },
    expected: [],
  },
  {
    name: "the owner's key limited to the shared space",
    access: () => AccessContext.operator({ userId: OWNER }),
    reader: { userId: OWNER, roster: true },
    grant: { permissions: ["document.read"], workspaceIds: [WS] },
    // No `session.read`: the key reads no session (grant-read.ts returns
    // NONE for focus_sessions), so no session's document either.
    expected: IN_WS_OPEN,
  },
];

const withGrant = <T>(
  grant: Parameters<typeof grantOfScope>[0] | undefined,
  fn: () => Promise<T>
) => runWithGrant(grant ? grantOfScope(grant) : null, fn);

describe("1. the correlated rule admits exactly what the NOT IN form admitted", () => {
  const admitted = async (rule: SQL) =>
    names(
      (await db.select({ id: documents.id }).from(documents).where(rule)).map(
        (r: { id: string }) => r.id
      )
    );

  for (const { name, reader, grant } of READERS) {
    for (const roster of [true, false]) {
      it(`${name}, roster ${roster}`, async () => {
        const r = { ...reader, roster };
        expect(
          await withGrant(grant, () =>
            admitted(sessionDocumentReadableWhere(documents.id, r))
          )
        ).toEqual(
          await withGrant(grant, () => admitted(previousSessionDocumentRule(r)))
        );
      });
    }
  }

  it("non-vacuity: the rule hides a session document from a reader of its space who may not read the session", async () => {
    const colleague = { userId: COLLEAGUE, roster: true };
    const seen = await admitted(
      sessionDocumentReadableWhere(documents.id, colleague)
    );
    expect(seen).not.toContain("SESSION");
    expect(seen).not.toContain("ORPHAN");
    // A labelled artifact with no session, and another label, hide nothing.
    expect(seen).toContain("LABEL_NO_SESSION");
    expect(seen).toContain("OTHER_LABEL");
  });

  for (const c of ROSTER_CASES) {
    it(`${nameOf.get(c.doc)} is hidden from its seat: ${c.why}`, async () => {
      const seen = await admitted(
        sessionDocumentReadableWhere(documents.id, {
          userId: c.seat,
          roster: true,
        })
      );
      expect(seen).not.toContain(nameOf.get(c.doc));
      // The reader does read the space: the rule hides it, not an empty read.
      expect(seen).toContain("SHARED");
    });
  }
});

describe("2. a read by a few ids returns the reader's full read narrowed to them", () => {
  const read = async (
    access: AccessContext,
    grant: Parameters<typeof grantOfScope>[0] | undefined,
    ids?: string[]
  ) =>
    names(
      (
        await withGrant(grant, () =>
          scopedDb(access).findMany<{ id: string; title: string }>(documents, {
            ...(ids ? { where: inArray(documents.id, ids) } : {}),
            columns: { id: true, title: true },
          })
        )
      ).map((r) => r.id)
    );

  for (const { name, access, grant, expected } of READERS) {
    it(`${name}: the full read is the expected set`, async () => {
      expect(await read(access(), grant)).toEqual(expected);
    });

    const visible = expected.map((n) => D[n as keyof typeof D]);
    const invisible = ALL.filter((id) => !visible.includes(id));
    const lists: Array<[string, string[]]> = [
      ["visible", visible.slice(0, 2)],
      ["invisible", invisible.slice(0, 3)],
      [
        "mixed",
        [
          ...visible.slice(0, 1),
          ...invisible.slice(0, 1),
          D.SESSION,
          D.ORPHAN,
          randomUUID(),
        ],
      ],
      ["empty", []],
      ["every document", ALL],
    ];
    for (const [label, ids] of lists) {
      it(`${name}: by ${label} ids`, async () => {
        const full = await read(access(), grant);
        const wanted = names(ids);
        expect(await read(access(), grant, ids)).toEqual(
          full.filter((n) => wanted.includes(n))
        );
      });
    }
  }

  it("the raw predicate composed into a db.select() agrees with findMany", async () => {
    const access = AccessContext.operator({ userId: MEMBER });
    const ids = [D.SESSION, D.SESSION_SOLO, D.SHARED];
    const rows = await db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(inArray(documents.id, ids), scopedDb(access).predicate(documents))
      );
    expect(names(rows.map((r: { id: string }) => r.id))).toEqual([
      "SESSION",
      "SHARED",
    ]);
  });

  it("the by-id read correlates on the outer document row", () => {
    const access = AccessContext.operator({ userId: OWNER });
    const compiled = db.query.documents
      .findMany({
        columns: { id: true, title: true },
        where: and(
          scopedDb(access).predicate(documents),
          inArray(documents.id, [D.SHARED, D.SESSION])
        ),
      })
      .toSQL().sql as string;
    expect(compiled).toContain(`"artifacts"."ref_id" = "documents"."id"::text`);
    expect(compiled).not.toContain(`"documents"."id"::text not in`);
  });
});

/** Output rows of every plan node on `relation`, loops included. */
function rowsReadFrom(node: Record<string, unknown>, relation: string): number {
  const here =
    node["Relation Name"] === relation
      ? Number(node["Actual Rows"] ?? 0) * Number(node["Actual Loops"] ?? 1)
      : 0;
  const kids = (node["Plans"] as Array<Record<string, unknown>>) ?? [];
  return kids.reduce((sum, k) => sum + rowsReadFrom(k, relation), here);
}

/**
 * Every index name in the plan. Not filtered by relation: a Bitmap Index Scan
 * node names its index but carries no "Relation Name".
 */
function indexesUsed(node: Record<string, unknown>): string[] {
  const here = node["Index Name"] ? [String(node["Index Name"])] : [];
  const kids = (node["Plans"] as Array<Record<string, unknown>>) ?? [];
  return kids.reduce((all, k) => [...all, ...indexesUsed(k)], here);
}

/** The plan's subtrees that are a SubPlan of their parent node. */
function subPlans(
  node: Record<string, unknown>
): Array<Record<string, unknown>> {
  const kids = (node["Plans"] as Array<Record<string, unknown>>) ?? [];
  return kids.flatMap((k) => [
    ...(k["Parent Relationship"] === "SubPlan" ? [k] : []),
    ...subPlans(k),
  ]);
}

/** Every table a plan subtree reads. */
function relationsRead(node: Record<string, unknown>): string[] {
  const kids = (node["Plans"] as Array<Record<string, unknown>>) ?? [];
  return [
    ...(node["Relation Name"] ? [String(node["Relation Name"])] : []),
    ...kids.flatMap(relationsRead),
  ];
}

/** The innermost SubPlans reading `channel_members`: the roster checks. */
function rosterSubPlans(root: Record<string, unknown>) {
  const reads = (n: Record<string, unknown>) =>
    relationsRead(n).includes("channel_members");
  return subPlans(root).filter((n) => reads(n) && !subPlans(n).some(reads));
}

describe("3. a read of a few documents probes their own artifacts, not every session", () => {
  const BULK = 2000;

  beforeAll(async () => {
    // 2,000 session documents of 2,000 sessions of the owner's, each with
    // its own room seating MEMBER.
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, channel_id, created_at, updated_at, started_at)
       select gen_random_uuid(), $1, $2, 'bulk', 'active', '{}'::jsonb, '[]'::jsonb, gen_random_uuid(), now(), now(), now()
       from generate_series(1, ${BULK})`,
      [OWNER, WS]
    );
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, current_version, content_revision, metadata)
       select gen_random_uuid(), $1, $2, 'bulk', 'markdown', 1, 1, '{}'::jsonb from generate_series(1, ${BULK})`,
      [OWNER, WS]
    );
    await q(
      `insert into artifacts (id, user_id, workspace_id, kind, ref_id, title, origin_kind, session_id, state, props, created_at, updated_at)
       select gen_random_uuid(), $1, $2, 'document', d.id::text, 'a', 'agent', s.id, 'kept', '{"expectedLabel":"session-document"}'::jsonb, now(), now()
       from (select id, row_number() over () n from documents where title = 'bulk') d
       join (select id, row_number() over () n from focus_sessions where goal = 'bulk') s using (n)`,
      [OWNER, WS]
    );
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
       select channel_id, $1, $2, 'group', 'focus_session', id, now(), now() from focus_sessions where goal = 'bulk'`,
      [OWNER, WS]
    );
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role)
       select gen_random_uuid(), channel_id, $1, 'human', 'member' from focus_sessions where goal = 'bulk'`,
      [MEMBER]
    );
    // The roster's own index, from the migration itself.
    const seatIndex = readFileSync(
      fileURLToPath(
        new URL(
          "../../../database/migrations/0036_channel_members.sql",
          import.meta.url
        )
      ),
      "utf8"
    ).match(
      /CREATE UNIQUE INDEX IF NOT EXISTS "channel_members_channel_member_unique"[\s\S]*?;/
    );
    if (!seatIndex) throw new Error("0036 has no channel_members unique index");
    await h.client!.exec(seatIndex[0]);
    await h.client!.exec(
      `analyze documents; analyze artifacts; analyze focus_sessions; analyze channels; analyze channel_members; analyze users;`
    );
  });

  const rowsReadFor = async (rule: SQL, ids: string[]) => {
    const query = db
      .select({ id: documents.id })
      .from(documents)
      .where(and(inArray(documents.id, ids), rule))
      .toSQL();
    const { rows } = await q(
      `explain (analyze, format json) ${query.sql}`,
      query.params as unknown[]
    );
    const plan = (rows[0] as Record<string, unknown>)["QUERY PLAN"];
    const root = (
      (typeof plan === "string" ? JSON.parse(plan) : plan) as Array<{
        Plan: Record<string, unknown>;
      }>
    )[0]!.Plan;
    return {
      root,
      sessions: rowsReadFrom(root, "focus_sessions"),
      artifactIndexes: indexesUsed(root),
    };
  };

  it("two documents: at most their own artifacts and sessions are read", async () => {
    const { rows } = await q<{ ref_id: string }>(
      `select ref_id from artifacts where props->>'expectedLabel' = 'session-document' and session_id in (select id from focus_sessions where goal = 'bulk') limit 2`
    );
    const ids = rows.map((r) => r.ref_id);
    const reader = { userId: OWNER, roster: true };
    const after = await rowsReadFor(
      sessionDocumentReadableWhere(documents.id, reader),
      ids
    );
    expect(after.sessions).toBeLessThanOrEqual(2);
    // Output rows cannot tell a probe from a per-loop scan: the index can.
    expect(after.artifactIndexes).toContain("idx_artifacts_session_ref_id");
    // The NOT IN form builds the whole set: every session document's session.
    const before = await rowsReadFor(previousSessionDocumentRule(reader), ids);
    expect(before.sessions).toBeGreaterThan(BULK);
  });

  it("4. twelve documents of a seated member: the roster is probed per session, never built whole", async () => {
    const { rows } = await q<{ ref_id: string }>(
      `select ref_id from artifacts where props->>'expectedLabel' = 'session-document' and session_id in (select id from focus_sessions where goal = 'bulk') limit 12`
    );
    const ids = rows.map((r) => r.ref_id);
    expect(ids).toHaveLength(12);
    const reader = { userId: MEMBER, roster: true };
    const rule = sessionDocumentReadableWhere(documents.id, reader);

    // Non-vacuity: the seats are real, so each of the twelve is admitted
    // through the roster branch (MEMBER owns none of these sessions).
    const seen = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(inArray(documents.id, ids), rule));
    expect(seen.map((r: { id: string }) => r.id).sort()).toEqual(
      [...ids].sort()
    );

    const after = await rowsReadFor(rule, ids);
    const roster = rosterSubPlans(after.root);
    expect(roster.length).toBeGreaterThan(0);
    for (const plan of roster)
      expect(relationsRead(plan)).not.toContain("focus_sessions");

    // The default `IN` form of the same roster: its subplan joins every
    // seated session.
    const before = await rowsReadFor(previousSessionDocumentRule(reader), ids);
    expect(
      Math.max(
        ...rosterSubPlans(before.root).map((plan) =>
          rowsReadFrom(plan, "focus_sessions")
        )
      )
    ).toBeGreaterThanOrEqual(BULK);
    // Not "at most twelve rows": with this fixture's statistics the planner
    // drives the NOT EXISTS from every session-document artifact (it expects
    // 10, there are 2,000), in both forms. The probe adds no session to that:
    // at most one per artifact of a session.
    const { rows: ofSessions } = await q<{ n: number }>(
      `select count(*)::int as n from artifacts where session_id is not null`
    );
    expect(after.sessions).toBeLessThanOrEqual(ofSessions[0]!.n);
    expect(before.sessions).toBeGreaterThan(after.sessions);
  });
});

describe("5. a space's own document doors read by the same rule", () => {
  const as = (userId: string) =>
    documentsRouter.createCaller({
      authenticated: true,
      userId,
      workspaceId: WS,
    } as never);
  const listed = async (userId: string) =>
    names((await as(userId).listInWorkspace({})).documents.map((d) => d.id));

  it("the list names what its reader may open", async () => {
    // Only the named ones are stored files: the list holds the newest 100.
    await q(
      `update documents set storage_key = id::text where id = any($1::uuid[])`,
      [ALL]
    );
    try {
      expect(await listed(COLLEAGUE)).toContain("SHARED");
      expect(await listed(COLLEAGUE)).not.toContain("SESSION");
      expect(await listed(COLLEAGUE)).not.toContain("SESSION_SOLO");
      expect(await listed(MEMBER)).toContain("SESSION");
      expect(await listed(MEMBER)).not.toContain("SESSION_SOLO");
      expect(await listed(OWNER)).toEqual(
        expect.arrayContaining(["SESSION", "SESSION_SOLO", "SHARED"])
      );
    } finally {
      await q(`update documents set storage_key = null`);
    }
  });

  it("one document: found by whom may open it, in its own space", async () => {
    const open = (userId: string, documentId: string) =>
      as(userId)
        .getInWorkspace({ documentId })
        .then(
          () => "opened",
          (err: { code?: string }) => err.code
        );
    // Found, then refused for having no stored file.
    expect(await open(COLLEAGUE, D.SHARED)).toBe("BAD_REQUEST");
    expect(await open(MEMBER, D.SESSION)).toBe("BAD_REQUEST");
    expect(await open(COLLEAGUE, D.SESSION)).toBe("NOT_FOUND");
    expect(await open(MEMBER, D.SESSION_SOLO)).toBe("NOT_FOUND");
    expect(await open(OWNER, D.PRIV)).toBe("NOT_FOUND");
  });
});
