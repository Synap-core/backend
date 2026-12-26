/**
 * The judge's reason is stored on the session and may quote its material, so
 * the judge is shown what EVERYBODY who reads the grade may open. Through the
 * REAL session, goal, record and document rules on PGlite; only the outputs
 * join and the file store are faked.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  outputs: [] as Array<Record<string, unknown>>,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getDb: async () => h.db,
  };
  Object.defineProperty(mocked, "db", { get: () => h.db, enumerable: true });
  return mocked;
});
vi.mock("../session-outputs.js", () => ({
  listSessionOutputs: async () => ({ outputs: h.outputs, pendingExpected: [] }),
}));
vi.mock("@synap/storage", () => ({
  storage: {
    downloadBuffer: async (key: string) => Buffer.from(`BODY-${key}`, "utf-8"),
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { and, eq, focusSessions } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { sessionReadableWhere } from "../../../access/session-visibility.js";
import { SESSION_ROOM_CONTEXT_TYPE } from "../../../utils/channel-visibility.js";
import { otherGradeReaders } from "./grade-readers.js";
import {
  buildJudgeMaterial,
  loadCancelledSteps,
  loadProducedMaterial,
  loadSubjectRecord,
} from "./judge-material.js";

const client = new PGlite();
const q = (sql: string, params?: unknown[]) => client.query(sql, params);
const [OLIVE, BEN, JUDGE] = [randomUUID(), randomUUID(), randomUUID()];
const [CRM, FINANCE] = [randomUUID(), randomUUID()];
const [SESSION, ROOM, STEP, GOAL] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
const [ANA, INVOICE] = [randomUUID(), randomUUID()];
const [OWN_DOC, VIEW] = [randomUUID(), randomUUID()];
const [NOTE, FAR_BODY] = [randomUUID(), randomUUID()];
const member = (user: string, space: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), space, user]
  );
const seat = (user: string) =>
  q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, 'human', 'member')`,
    [randomUUID(), ROOM, user]
  );

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  h.db = drizzle(client, { schema });
  for (const id of [OLIVE, BEN, JUDGE])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $1, 'P', 'human')`,
      [id]
    );
  for (const id of [CRM, FINANCE])
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Space', $2)`,
      [id, OLIVE]
    );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id)
     values ($1, $2, $3, 'thread', 'workspace', 'active', 'room', $5, $4)`,
    [ROOM, OLIVE, CRM, SESSION, SESSION_ROOM_CONTEXT_TYPE]
  );
  await q(
    `insert into project_tracks (id, user_id, name) values ($1, $2, 'Sign the first clients')`,
    [GOAL, OLIVE]
  );
  for (const [id, status, title, metadata] of [
    [SESSION, "active", "Qualify a lead", {}],
    [
      STEP,
      "cancelled",
      "STEP-TITLE",
      { run: { cancel: { reason: "STEP-REASON", by: OLIVE } } },
    ],
  ] as const)
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, channel_id, goal, title, status, metadata, agent_ids, started_at, created_at, updated_at)
       values ($1, $2, $3, $4, 'g', $5, $6, $7::jsonb, '{}', now(), now(), now())`,
      [
        id,
        OLIVE,
        CRM,
        id === SESSION ? ROOM : null,
        title,
        status,
        JSON.stringify(metadata),
      ]
    );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, state) values ($1, 'session', $2, 'session', $3, 'spawned_from', 'active')`,
    [randomUUID(), STEP, SESSION]
  );
  const [PERSON, LEAD] = [randomUUID(), randomUUID()];
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1, 'person', 'Person', 'kind', 'system', 'pod', true, '{}'::jsonb, null),
            ($2, 'lead', 'Lead', 'role', 'system', 'pod', true, '{}'::jsonb, null)`,
    [PERSON, LEAD]
  );
  for (const [id, title, space, fields] of [
    [ANA, "Ana", CRM, { city: "Lyon" }],
    [INVOICE, "FAR-INVOICE", FINANCE, { iban: "FR76" }],
  ] as const)
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1, $2, $3, $4, 'person', $5, $6::jsonb, '{}'::jsonb)`,
      [id, OLIVE, space, PERSON, title, JSON.stringify(fields)]
    );
  for (const [space, fields] of [
    [CRM, { nextAction: "Call" }],
    [FINANCE, { amountOwed: 4000 }],
  ] as const)
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, properties, metadata)
       values ($1, $2, $3, $4, $5, 'open', $6::jsonb, '{}'::jsonb)`,
      [randomUUID(), ANA, LEAD, OLIVE, space, JSON.stringify(fields)]
    );
  // As a session makes one: Olive's, in no space.
  await q(
    `insert into documents (id, title, type, storage_key, user_id, workspace_id) values ($1, 'OWN-TITLE', 'markdown', 'own', $2, null)`,
    [OWN_DOC, OLIVE]
  );
  // A record everybody opens, whose text is kept in Finance.
  await q(
    `insert into documents (id, title, type, storage_key, user_id, workspace_id) values ($1, 'Text', 'markdown', 'far', $2, $3)`,
    [FAR_BODY, OLIVE, FINANCE]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, document_id)
     values ($1, $2, $3, $4, 'person', 'NEAR-NOTE', '{"near":"yes"}'::jsonb, '{}'::jsonb, $5)`,
    [NOTE, OLIVE, CRM, PERSON, FAR_BODY]
  );
  await q(
    `insert into views (id, name, type, user_id, workspace_id) values ($1, 'FAR-VIEW', 'table', $2, $3)`,
    [VIEW, OLIVE, FINANCE]
  );
  h.outputs = [
    {
      kind: "document",
      refId: OWN_DOC,
      title: "OWN-TITLE",
      expected: { label: "The note" },
    },
    { kind: "entity", refId: INVOICE, title: "FAR-INVOICE" },
    { kind: "view", refId: VIEW, title: "FAR-VIEW" },
    { kind: "entity", refId: NOTE, title: "NEAR-NOTE" },
  ];
});
beforeEach(async () => {
  await client.exec(
    "delete from workspace_members; delete from channel_members; delete from track_participants; update focus_sessions set track_id = null;"
  );
  await member(OLIVE, CRM);
  await member(OLIVE, FINANCE);
  await seat(OLIVE);
});

/** Can this person open the session, at the pod's own read door for people? */
const reads = async (userId: string): Promise<boolean> =>
  (
    await (h.db as ReturnType<typeof drizzle>)
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, SESSION),
          sessionReadableWhere({ userId, roster: true })
        )
      )
  ).length === 1;

/** The whole material as the judge gets it, and who else reads its reason. */
const shown = async (trackId: string | null = null) => {
  const readers = await otherGradeReaders({
    id: SESSION,
    userId: OLIVE,
    trackId,
  });
  const p = { sessionId: SESSION, userId: OLIVE, readers };
  const [subject, produced, steps] = await Promise.all([
    loadSubjectRecord({ subjectEntityId: ANA, userId: OLIVE, readers }),
    loadProducedMaterial(p),
    loadCancelledSteps(p),
  ]);
  return {
    readers,
    produced,
    text: buildJudgeMaterial(
      { goal: "g", expectedOutputs: [], verificationReport: null },
      [],
      undefined,
      [subject!, ...produced],
      undefined,
      undefined,
      undefined,
      undefined,
      steps
    ),
  };
};
const PRIVATE = [
  "OWN-TITLE",
  "BODY-own",
  "BODY-far",
  "FAR-INVOICE",
  "FR76",
  "FAR-VIEW",
  "amountOwed",
  "STEP-TITLE",
  "STEP-REASON",
];

describe("the judge is shown what every reader of the grade may open", () => {
  it("nobody else on the session: everything, also when others share its space", async () => {
    await member(BEN, CRM);
    // Sharing the space is no seat: Ben cannot open the session.
    expect(await reads(BEN)).toBe(false);
    const { readers, text } = await shown();
    expect(readers).toEqual([]);
    for (const word of PRIVATE) expect(text).toContain(word);
    expect(text).not.toContain("not everybody");
  });

  it("somebody on its roster who cannot open a thing: not it, not its name, and no fail for it", async () => {
    await member(BEN, CRM);
    await seat(BEN);
    // A seat that counts for nothing would prove nothing below.
    expect(await reads(BEN)).toBe(true);
    const { readers, produced, text } = await shown();
    expect(readers).toEqual([BEN]);
    for (const word of PRIVATE) expect(text).not.toContain(word);
    expect(produced.map((p) => p.title)).toEqual([
      "The note",
      "an output",
      "an output",
      "NEAR-NOTE",
    ]);
    // The record is shown, its text is not, and that is said.
    expect(produced[3]!.text).toContain('"near":"yes"');
    expect(produced[3]!.text).toContain("[its text is not shown: ");
    expect(text).toContain('"unmeasured", never "fail"');
    // What they can both open stays: the record, and its role in the CRM.
    expect(text).toContain("Lyon");
    expect(text).toContain('"nextAction":"Call"');
  });

  it("somebody on its roster who can: shown", async () => {
    await member(BEN, CRM);
    await member(BEN, FINANCE);
    await seat(BEN);
    expect(await reads(BEN)).toBe(true);
    const { readers, text } = await shown();
    expect(readers).toEqual([BEN]);
    for (const word of [
      "FAR-INVOICE",
      "FR76",
      "FAR-VIEW",
      "amountOwed",
      "BODY-far",
    ])
      expect(text).toContain(word);
    // Olive's own document stays hers, whatever spaces they share.
    expect(text).not.toContain("BODY-own");
  });

  it("the goal's judge reads the grade without being on the session", async () => {
    await q(
      `insert into track_participants (track_id, principal_kind, principal_id, role) values ($1, 'person', $2, 'judge')`,
      [GOAL, JUDGE]
    );
    expect(await reads(JUDGE)).toBe(false);
    expect((await shown()).readers).toEqual([]);
    const { readers, text } = await shown(GOAL);
    expect(readers).toEqual([JUDGE]);
    for (const word of [...PRIVATE, "Lyon"]) expect(text).not.toContain(word);
  });
});
