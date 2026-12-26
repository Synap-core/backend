/**
 * An action on the outside world reads where it lands, through
 * `enrichProposalsForDisplay`: `review.outbound` (`readOutbound`) joins what
 * only the pod can — a message's account LABEL (never its provider id or its
 * tokens), its recipient's name, a tool run's service from the verb's spec —
 * within the viewer's read floor (plan 3.7, design §4.2).
 *
 * Driven on PGlite with the real read rules compiled to SQL.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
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
  return { ...actual, db: drizzle(client) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import type { ProposalOutbound } from "@synap-core/types/proposals/readings";
import { enrichProposalsForDisplay } from "./display.js";

const VIEWER = "viewer-1";
const OTHER = "other-1";
const WS = randomUUID();
const CHANNEL = randomUUID();
const CHANNEL_UNNAMED = randomUUID();
const PERSON = randomUUID();
const SKILL = randomUUID();
const SKILL_HIDDEN = randomUUID();
const TOOL = randomUUID();

/** What must never reach a review: the provider's account id, its tokens, a credential reference. */
const ACCOUNT_EXTERNAL_ID = "unipile-acc-7Hq2";
const ACCOUNT_TOKEN = "tok_secret_9f3e";
const CREDENTIAL_REF = "vault://5a0c1d2e-secret-ref";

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

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Builder',$2)`,
    [WS, VIEWER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, VIEWER]
  );
  // The viewer's WhatsApp account: a label, the provider's id, its tokens.
  await q(
    `insert into messaging_accounts (id, user_id, provider, external_id, display_name, status, metadata)
       values ($1,$2,'whatsapp',$3,'Antoine (+33 6 12)','connected',$4)`,
    [
      randomUUID(),
      VIEWER,
      ACCOUNT_EXTERNAL_ID,
      JSON.stringify({ accessToken: ACCOUNT_TOKEN }),
    ]
  );
  // The viewer's conversations with Léa: one naming its account, one not.
  await q(
    `insert into channels (id, user_id, workspace_id, title, external_source, metadata) values
       ($1,$2,null,'Léa on WhatsApp','whatsapp',$3),
       ($4,$2,null,'Léa again','whatsapp','{}')`,
    [
      CHANNEL,
      VIEWER,
      JSON.stringify({ accountId: ACCOUNT_EXTERNAL_ID }),
      CHANNEL_UNNAMED,
    ]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title) values ($1,$2,$3,'Léa Martin')`,
    [PERSON, VIEWER, WS]
  );
  // A tool run's verb on Hetzner, its tool on a stored secret.
  await q(
    `insert into skills (id, user_id, scope, kind, name, provider_spec) values
       ($1,$2,'user','declarative','hcloud_create_server',$3),
       ($4,$5,'user','declarative','hcloud_create_server',$3)`,
    [
      SKILL,
      VIEWER,
      JSON.stringify({
        tool: "hetzner_cloud",
        method: "POST",
        pathTemplate: "/servers",
        baseUrlOverride: "https://api.hetzner.cloud/v1",
      }),
      SKILL_HIDDEN,
      OTHER,
    ]
  );
  await q(
    `insert into tools (id, workspace_id, created_by, name, kind, credential_ref) values ($1,$2,$3,'hetzner_cloud','api',$4)`,
    [TOOL, WS, VIEWER, CREDENTIAL_REF]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1,'skill',$2,'tool',$3,'requires')`,
    [randomUUID(), SKILL, TOOL]
  );
});

function row(
  proposalType: string,
  targetType: string,
  targetId: string,
  data: Record<string, unknown>
) {
  const now = new Date();
  return {
    id: randomUUID(),
    status: "pending",
    workspaceId: WS,
    projectId: null,
    threadId: null,
    sessionId: null,
    correlationId: null,
    agentUserId: null,
    subjectUserId: null,
    createdBy: VIEWER,
    reviewedBy: null,
    createdAt: now,
    updatedAt: now,
    proposalType,
    targetType,
    targetId,
    data: { workspaceId: WS, ...data },
  } as never;
}

const send = (data: Record<string, unknown> = {}) =>
  row("messaging.external.send", "messaging", CHANNEL, {
    channelId: CHANNEL,
    entityId: PERSON,
    provider: "whatsapp",
    platform: "whatsapp",
    accountId: ACCOUNT_EXTERNAL_ID,
    threadId: null,
    body: "Hi Léa, following our call, here is the pilot plan.",
    ...data,
  });

async function outboundOf(
  r: never,
  viewer = VIEWER
): Promise<ProposalOutbound | undefined> {
  const [out] = await enrichProposalsForDisplay([r], viewer);
  return (out as unknown as { review: { outbound?: ProposalOutbound } }).review
    .outbound;
}

describe("a message sent outside reads where it lands", () => {
  it("the service, the account's LABEL and the recipient's name", async () => {
    expect(await outboundOf(send())).toEqual({
      serviceId: "whatsapp",
      name: "WhatsApp",
      host: null,
      account: { label: "Antoine (+33 6 12)" },
      recipient: { name: "Léa Martin", ref: { kind: "entity", id: PERSON } },
    });
  });

  it("carries no secret: no provider account id, no token", async () => {
    const out = JSON.stringify(await outboundOf(send()));
    expect(out).toContain("Antoine");
    expect(out).not.toContain(ACCOUNT_EXTERNAL_ID);
    expect(out).not.toContain(ACCOUNT_TOKEN);
  });

  it("a conversation naming no account goes out as the one connected account", async () => {
    const out = await outboundOf(
      row("messaging.external.send", "messaging", CHANNEL_UNNAMED, {
        channelId: CHANNEL_UNNAMED,
        provider: "whatsapp",
        accountId: null,
        body: "Hello",
      })
    );
    expect(out?.account).toEqual({ label: "Antoine (+33 6 12)" });
    // No person bound: the conversation's own title names who receives it.
    expect(out?.recipient).toEqual({
      name: "Léa again",
      ref: { kind: "channel", id: CHANNEL_UNNAMED },
    });
  });

  // The recipient is a record they cannot read: the request says nothing of it.
  it("a viewer outside the floor gets no service, no account and no recipient", async () => {
    const out = await outboundOf(send(), OTHER);
    expect(out?.serviceId ?? null).toBeNull();
    expect(out?.account ?? null).toBeNull();
    expect(out?.recipient ?? null).toBeNull();
    expect(JSON.stringify(out)).not.toContain("Antoine");
    expect(JSON.stringify(out)).not.toContain("Léa");
  });
});

describe("a tool run reads where it lands", () => {
  const run = (skillId: string) =>
    row("capability.run", "capability", skillId, {
      skillId,
      verbId: "hcloud_create_server",
      parameters: { name: "web-1" },
    });

  it("the service from the verb's spec, its address, never the credential", async () => {
    const out = await outboundOf(run(SKILL));
    expect(out).toMatchObject({
      serviceId: "hetzner",
      host: "api.hetzner.cloud",
      account: null,
      recipient: null,
    });
    expect(JSON.stringify(out)).not.toContain("vault");
  });

  it("a verb the viewer cannot read lends no destination", async () => {
    expect(await outboundOf(run(SKILL_HIDDEN))).toBeUndefined();
  });

  it("another type of request carries none", async () => {
    expect(
      await outboundOf(row("update", "entity", PERSON, { title: "Léa M." }))
    ).toBeUndefined();
  });
});
