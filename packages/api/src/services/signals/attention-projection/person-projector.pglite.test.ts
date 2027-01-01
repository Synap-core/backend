/**
 * The person-held kinds through the REAL reads, routers and union on PGlite:
 * for each covered kind, a fact (or the sweep's recompute, where no fact
 * exists) files its row and the settling change settles it.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const schema = await import("@synap/database/schema");
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { FOCUS_SESSION_CLOSED_EVENT_TYPE } from "../../focus-sessions/close-event.js";
import { writePodSettingsKey } from "../../media-copy/backfill-media-copy.js";
import {
  NEEDS_YOU_PROJECTION_SETTING,
  needsYouProjectionReactor,
} from "./reactor.js";
import { projectFact, targetsMovedBy } from "./project-subject.js";
import { signalIdOfStored } from "./diff.js";
import { signalIdOfPersonKey } from "./kinds.js";
import { projectPerson } from "./person-projector.js";

const ME = "user-me";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const rowsOf = async (kind: string) =>
  (
    await q<{
      attention_key: string;
      user_id: string;
      settled_at: Date | null;
    }>(`select * from needs_you_items where kind = $1`, [kind])
  ).rows;

const fact = (factType: string, subjectId: string) => ({
  factType,
  subjectId,
  factId: randomUUID(),
  userId: ME,
});

/** One row filed under `id`, still the only one, then settled. */
async function filedThenSettled(
  kind: string,
  id: string,
  file: () => Promise<void>,
  settle: () => Promise<void>
) {
  await file();
  expect(await rowsOf(kind)).toMatchObject([
    { attention_key: `${id}|${ME}`, user_id: ME, settled_at: null },
  ]);
  await settle();
  const after = await rowsOf(kind);
  expect(after).toHaveLength(1);
  expect(after[0]!.settled_at).not.toBeNull();
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Me', 'me@x.io', 'human')`,
    [ME]
  );
}, 60_000);

describe("needs-you projector: a person's kinds", { timeout: 60_000 }, () => {
  it("notification: created files it, read settles it", async () => {
    const id = randomUUID();
    await q(
      `insert into notifications (id, user_id, type, category, priority, title, source_type, source_id, status)
       values ($1, $2, 'inbox.priority_item', 'ai', 'normal', 'Look at this', 'entity', $3, 'unread')`,
      [id, ME, randomUUID()]
    );
    const created = fact("notification.created.completed", id);
    await filedThenSettled(
      "notification",
      `notification:${id}`,
      () => projectFact(created),
      async () => {
        await q(`update notifications set status = 'read' where id = $1`, [id]);
        // No fact for a read: the sweep's recompute.
        await projectPerson(ME, "notification", null);
      }
    );
  });

  it("proposal: created files its cluster, a transition settles it", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by)
       values ($1, 'entity', $2, 'create', '{"actsWithAccountOf":null,"title":"Acme"}'::jsonb, 'pending', $3)`,
      [id, randomUUID(), ME]
    );
    await projectFact(fact("proposal.created.completed", id));
    const [filed] = await rowsOf("proposal-cluster");
    expect(filed).toMatchObject({ user_id: ME, settled_at: null });
    // The cluster's id joins with U+0000, stored escaped and read back.
    expect(
      signalIdOfStored(signalIdOfPersonKey(filed!.attention_key))
    ).toContain("\u0000");
    await q(`update proposals set status = 'rejected' where id = $1`, [id]);
    await projectFact(fact("proposal.transition.completed", id));
    const [settled, ...rest] = await rowsOf("proposal-cluster");
    expect(rest).toEqual([]);
    expect(settled!.settled_at).not.toBeNull();
  });

  it("an event queues one job per session and per person it moves", async () => {
    await writePodSettingsKey(NEEDS_YOU_PROJECTION_SETTING, true);
    const [id, session] = [randomUUID(), randomUUID()];
    await q(
      `insert into proposals (id, target_type, target_id, proposal_type, data, status, created_by, session_id)
       values ($1, 'entity', $2, 'create', '{"actsWithAccountOf":null,"title":"Beta"}'::jsonb, 'pending', $3, $4)`,
      [id, randomUUID(), ME, session]
    );
    const send = vi.fn(async () => null);
    await needsYouProjectionReactor.handler(
      {
        subjectType: "proposal",
        action: "created",
        subjectId: id,
        eventId: "event",
        userId: ME,
      } as never,
      { boss: { send } } as never
    );
    const slot = { singletonSeconds: 10, singletonNextSlot: true };
    expect(send.mock.calls).toEqual([
      [
        "needs-you-projection",
        { sessionId: session, factId: "event" },
        { singletonKey: `needs-you-projection:session:${session}`, ...slot },
      ],
      [
        "needs-you-projection",
        { userId: ME, family: "proposal", factId: "event" },
        { singletonKey: `needs-you-projection:proposal:${ME}`, ...slot },
      ],
    ]);
    await q(`delete from proposals where id = $1`, [id]);
  });

  it("access: a key request is filed, deciding it settles it", async () => {
    const id = randomUUID();
    await q(
      `insert into key_requests (id, person_user_id, requester_user_id, requested_name, status, expires_at, created_at)
       values ($1, $2, $2, 'Poster', 'pending', now() + interval '1 day', now())`,
      [id, ME]
    );
    await filedThenSettled(
      "access-request",
      `access:key:${id}`,
      () => projectFact(fact("apiKey.update.completed", randomUUID())),
      async () => {
        await q(`update key_requests set status = 'approved' where id = $1`, [
          id,
        ]);
        await projectFact(fact("apiKey.create.completed", randomUUID()));
      }
    );
  });

  it("a thing that moves brings the rows about it, and nobody else's", async () => {
    const [thing, other, session] = [randomUUID(), randomUUID(), randomUUID()];
    const row = (
      kind: string,
      key: string,
      at: { session?: string; subject?: string; blocks?: string }
    ) =>
      q(
        `insert into needs_you_items (attention_key, user_id, kind, session_id, subject_id, title, signal, needs_you_class, occurred_at)
         values ($1, $2, $3, $4, $5, 't', $6::jsonb, 'needs_you', now())`,
        [
          key,
          ME,
          kind,
          at.session ?? null,
          at.subject ?? null,
          JSON.stringify(
            at.blocks ? { blocks: { thing: { id: at.blocks } } } : {}
          ),
        ]
      );
    await row("owed-slot", "asks", { session, blocks: thing });
    await row("owed-slot", "asks-other", { session: other, blocks: other });
    // A set of decisions to review names them all.
    await row("access-request", "decisions", { subject: `${other},${thing}` });
    const moved = (subjectId: string) =>
      targetsMovedBy({ factType: "entity.transition.completed", subjectId });
    expect(await moved(thing)).toEqual(
      expect.arrayContaining([
        { sessionId: session },
        { userId: ME, family: "access" },
      ])
    );
    expect(await moved(thing)).toHaveLength(2);
    expect(await moved(randomUUID())).toEqual([]);
    await q(`delete from needs_you_items where title = 't'`);
  });

  it("an access decision and an approval both bring the access rows", async () => {
    for (const factType of [
      "access_request.decided.completed",
      "proposal.transition.completed",
    ])
      expect(
        await targetsMovedBy({ factType, subjectId: randomUUID(), userId: ME })
      ).toContainEqual({ userId: ME, family: "access" });
  });

  it("invite: an open one is filed, an expired one settles", async () => {
    const id = randomUUID();
    await q(
      `insert into invites (id, type, email, role, token, invited_by, expires_at, created_at)
       values ($1, 'pod', 'me@x.io', 'editor', 'tok', 'someone', now() + interval '1 day', now())`,
      [id]
    );
    await filedThenSettled(
      "space-invite",
      `invite:${id}`,
      () => projectPerson(ME, "invite", null),
      async () => {
        await q(`update invites set expires_at = now() - interval '1 hour'`);
        await projectPerson(ME, "invite", null);
      }
    );
  });

  it("convertible goals: one card, gone once the entity is", async () => {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, created_at, updated_at)
       values ($1, $2, 'goal', 'Ship it', now(), now())`,
      [id, ME]
    );
    await filedThenSettled(
      "convertible-goals",
      "convertible-goals",
      () => projectPerson(ME, "convertible", null),
      async () => {
        await q(`update entities set deleted_at = now() where id = $1`, [id]);
        await projectPerson(ME, "convertible", null);
      }
    );
  });

  it("capture: an open question is filed, closing the session settles it", async () => {
    const session = randomUUID();
    const channel = randomUUID();
    await q(
      `insert into channels (id, user_id, title, channel_type) values ($1, $2, 'Room', 'ai_thread')`,
      [channel, ME]
    );
    await q(
      `insert into focus_sessions (id, user_id, goal, title, status, origin, channel_id, expected_outputs, metadata, criteria, started_at, created_at, updated_at)
       values ($1, $2, 'Sort', 'Sort', 'active', 'user', $3, '[{"kind":"code","label":"Sort it","status":"pending"}]'::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
      [session, ME, channel]
    );
    const part = {
      kind: "capture_question",
      v: 1,
      sessionId: session,
      round: 1,
      question: "Which project?",
      chips: [],
      partialCount: 0,
      status: "open",
    };
    await q(
      `insert into messages (id, channel_id, metadata) values ($1, $2, $3::jsonb)`,
      [randomUUID(), channel, JSON.stringify({ capturePart: part })]
    );
    await filedThenSettled(
      "capture",
      `capture:${session}`,
      () => projectFact(fact("capture.complete.completed", randomUUID())),
      async () => {
        await q(`update focus_sessions set status = 'closed' where id = $1`, [
          session,
        ]);
        await projectFact(fact(FOCUS_SESSION_CLOSED_EVENT_TYPE, session));
      }
    );
  });
});
