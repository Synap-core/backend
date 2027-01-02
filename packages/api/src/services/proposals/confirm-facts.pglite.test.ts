/**
 * What the short confirm window says and only the pod can read
 * (`readConfirmFacts`): the app that asked, the account an email leaves from,
 * whether it is a first message, and how long a deletion can be taken back.
 * Each is the viewer's own, and absent when it is not known.
 *
 * Driven on PGlite with the real read rules compiled to SQL; the broker's
 * list of live connections is the one thing set here.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  live: [] as { provider: string; connectionId: string }[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});
vi.mock("../../connectors/index.js", () => ({
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listConnectionsResult: async () => ({ ok: true, connections: h.live }),
    },
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  emailFieldsOf,
  readConfirmFacts,
  type ConfirmRow,
} from "./confirm-facts.js";

const VIEWER = "viewer-1";
const OTHER = "other-1";
const WS = randomUUID();
const APP = "app_0b000000-0000-4000-8000-000000000001";
const APP_CLIENT = "https://app.example.com/synap-client.json";
const ADA = randomUUID();
const CHANNEL = randomUUID();
const GROUP = randomUUID();
const SKILL = randomUUID();
const OTHER_SKILL = randomUUID();
const TOOL = randomUUID();
const WAY = randomUUID();
const DOC = randomUUID();
const RELEASED = randomUUID();
const SAVED = randomUUID();
const NAMED = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const MAP = {
  params: { to: "$to.email", subject: "$.subject", body: "$.text" },
};

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Sales',$2)`,
    [WS, VIEWER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, VIEWER]
  );
  await q(
    `insert into apps (id, public_id, name, owner_user_id, mode, oauth_client_id) values ($1,$2,'Atelier',$3,'oauth',$4)`,
    [randomUUID(), APP, VIEWER, APP_CLIENT]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Ada Lovelace',$4)`,
    [ADA, VIEWER, WS, JSON.stringify({ email: "Ada@exemple.fr" })]
  );
  await q(
    `insert into channels (id, user_id, title, channel_type, status, external_source, context_object_type, context_object_id, metadata) values
       ($1,$2,'Ada','external','active','whatsapp','entity',$3,$4),
       ($5,$2,'The team','external','active','whatsapp','entity',$3,'{}')`,
    [
      CHANNEL,
      VIEWER,
      ADA,
      JSON.stringify({ participantExternalId: "33612345678@s.whatsapp.net" }),
      GROUP,
    ]
  );
  await q(
    `insert into skills (id, user_id, scope, kind, name, intent, input_map) values
       ($1,$2,'user','code','mail_send','send_message',$3),
       ($4,$2,'user','code','mail_find',null,$3)`,
    [SKILL, VIEWER, JSON.stringify(MAP), OTHER_SKILL]
  );
  // A tool with one way to connect, as the official mail tool has.
  await q(
    `insert into tools (id, workspace_id, created_by, name, kind, credential_ref, method_of, auth_method, config) values
       ($1,$2,$3,'mail','provider',null,null,null,null),
       ($4,$2,$3,'mail-synap','provider','nango://google',$1,'synap_app',$5)`,
    [TOOL, WS, VIEWER, WAY, JSON.stringify({ providerConfigKey: "google" })]
  );
  for (const skill of [SKILL, OTHER_SKILL])
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1,'skill',$2,'tool',$3,'requires')`,
      [randomUUID(), skill, TOOL]
    );
  await q(
    `insert into secrets (id, user_id, name, account_hint, account_label) values
       ($1,$2,'one','conn-1','grace@exemple.fr'),
       ($3,$2,'two','conn-2','atelier@exemple.fr'),
       ($4,$2,'three','conn-3',null),
       ($5,$6,'theirs','conn-9','alan@exemple.fr')`,
    [randomUUID(), VIEWER, NAMED, randomUUID(), randomUUID(), OTHER]
  );
  await q(
    `insert into documents (id, user_id, title, released_version_id) values ($1,$2,'Notes',null), ($3,$2,'Plan',$4)`,
    [DOC, VIEWER, RELEASED, randomUUID()]
  );
  await q(
    `insert into documents (id, user_id, title, released_version_id, metadata) values ($1,$2,'A page',$3,'{"importItem":{}}')`,
    [SAVED, VIEWER, randomUUID()]
  );
});

beforeEach(async () => {
  h.live = [{ provider: "google", connectionId: "conn-1" }];
  await q(`delete from proposals`);
  await q(`delete from messages`);
});

const row = (over: Partial<ConfirmRow>): ConfirmRow => ({
  id: randomUUID(),
  status: "pending",
  proposalType: "capability.run",
  targetType: "capability",
  targetId: SKILL,
  workspaceId: WS,
  appId: APP,
  subjectUserId: VIEWER,
  proposedByUserId: null,
  createdBy: VIEWER,
  data: null,
  ...over,
});
const mail = (
  parameters: Record<string, unknown> = {},
  data: Record<string, unknown> = {},
  over: Partial<ConfirmRow> = {}
) =>
  row({
    data: {
      skillId: SKILL,
      parameters: {
        to: "ada@exemple.fr",
        subject: "Invoice",
        body: "Hello",
        ...parameters,
      },
      reviewedKeys: { [TOOL]: { way: "synap_app", key: null } },
      intentRequest: { recipient: { id: ADA, name: "Ada Lovelace" } },
      ...data,
    },
    ...over,
  });
const sendOf = async (r: ConfirmRow, viewer = VIEWER) =>
  (await readConfirmFacts(r, viewer))?.send;

describe("the app that asked", () => {
  it("is the viewer's own connected app, by its name", async () => {
    expect((await readConfirmFacts(mail(), VIEWER))?.app).toEqual({
      name: "Atelier",
      clientId: APP_CLIENT,
    });
  });
  it("is absent for somebody else's app", async () => {
    expect((await readConfirmFacts(mail(), OTHER))?.app).toBeUndefined();
  });
  it("no app asked, decided, or another kind of request: nothing is read", async () => {
    expect(
      await readConfirmFacts(mail({}, {}, { appId: null }), VIEWER)
    ).toBeUndefined();
    expect(
      await readConfirmFacts(mail({}, {}, { status: "approved" }), VIEWER)
    ).toBeUndefined();
    expect(
      await readConfirmFacts(row({ proposalType: "update" }), VIEWER)
    ).toBeUndefined();
  });
});

describe("an email", () => {
  it("leaves from the person's only connection, to a person the pod knows", async () => {
    expect(await sendOf(mail())).toEqual({
      via: "tool",
      fields: { to: "to", subject: "subject", text: "body" },
      account: "grace@exemple.fr",
      recipientName: "Ada Lovelace",
      firstTo: ["ada@exemple.fr"],
    });
  });

  it("with two connections, only the one the request names is known", async () => {
    h.live.push({ provider: "google", connectionId: "conn-2" });
    expect(await sendOf(mail())).toBeUndefined();
    expect(
      await sendOf(mail({}, { connectionSelector: { connectionId: NAMED } }))
    ).toMatchObject({ account: "atelier@exemple.fr" });
  });

  it("an account with no name, or none connected, is not known", async () => {
    h.live = [{ provider: "google", connectionId: "conn-3" }];
    expect(await sendOf(mail())).toBeUndefined();
    h.live = [];
    expect(await sendOf(mail())).toBeUndefined();
  });

  it("asked for another person, its account is not the viewer's to read", async () => {
    expect(
      await sendOf(mail({}, {}, { subjectUserId: OTHER }))
    ).toBeUndefined();
  });

  it("names the recipient only when the record holds that address", async () => {
    expect(await sendOf(mail({ to: "alan@exemple.fr" }))).toMatchObject({
      recipientName: null,
    });
  });

  it("a send approved here before is not a first one, however it was written", async () => {
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, subject_user_id, data) values ($1,'approved','capability.run','capability',$2,$3,$4)`,
      [
        randomUUID(),
        SKILL,
        VIEWER,
        JSON.stringify({
          parameters: { to: "Alan <alan@exemple.fr>, Ada <ADA@exemple.fr>" },
        }),
      ]
    );
    expect(await sendOf(mail())).toMatchObject({ firstTo: [] });
    expect(
      await sendOf(mail({ to: "ada@exemple.fr, da@exemple.fr" }))
    ).toMatchObject({ firstTo: ["da@exemple.fr"] });
  });

  it("a verb that does not declare it sends a message is not read", async () => {
    expect(
      await sendOf(
        mail({}, { skillId: OTHER_SKILL }, { targetId: OTHER_SKILL })
      )
    ).toBeUndefined();
  });

  it("reads a map of exactly an address, a subject and a text", () => {
    expect(emailFieldsOf(MAP)).toEqual({
      to: "to",
      subject: "subject",
      text: "body",
    });
    expect(emailFieldsOf({ params: { ...MAP.params, cc: "$.cc" } })).toBeNull();
    expect(emailFieldsOf({ params: { to: "$to.email" } })).toBeNull();
    expect(emailFieldsOf(null)).toBeNull();
  });
});

describe("a message in a conversation", () => {
  const message = (channelId = CHANNEL, entityId = ADA) =>
    row({
      proposalType: "messaging.external.send",
      targetType: "messaging",
      targetId: channelId,
      data: { channelId, entityId, body: "Hello" },
    });

  it("says with whom, their number, and whether it is the first", async () => {
    expect(await sendOf(message())).toEqual({
      via: "conversation",
      recipientId: ADA,
      phone: "+33612345678",
      first: true,
    });
    await q(
      `insert into messages (id, channel_id, user_id, content, direction) values ($1,$2,$3,'Hi','outbound')`,
      [randomUUID(), CHANNEL, VIEWER]
    );
    expect(await sendOf(message())).toMatchObject({ first: false });
  });

  it("a conversation that names no one other person is not read", async () => {
    expect(await sendOf(message(GROUP))).toBeUndefined();
    expect(await sendOf(message(CHANNEL, randomUUID()))).toBeUndefined();
  });

  it("somebody else's conversation is not read", async () => {
    expect(await sendOf(message(), OTHER)).toBeUndefined();
  });
});

describe("how long a deletion can be taken back", () => {
  const restoreOf = async (
    targetType: string,
    targetId: string,
    id = targetId
  ) =>
    (
      await readConfirmFacts(
        row({
          proposalType: "delete",
          targetType,
          targetId,
          data: { data: { id } },
        }),
        VIEWER
      )
    )?.restore;

  it("a record: no date ends it", async () => {
    expect(await restoreOf("entity", ADA)).toEqual({ days: null });
  });
  it("a document: 30 days, or no end once it has a release", async () => {
    expect(await restoreOf("document", DOC)).toEqual({ days: 30 });
    expect(await restoreOf("document", RELEASED)).toEqual({ days: null });
  });
  it("a Library item: 30 days, a release or not", async () => {
    expect(await restoreOf("document", SAVED)).toEqual({ days: 30 });
  });
  it("a request that names another record, or a document gone: not known", async () => {
    expect(await restoreOf("entity", ADA, randomUUID())).toBeUndefined();
    expect(await restoreOf("document", randomUUID())).toBeUndefined();
  });
});
