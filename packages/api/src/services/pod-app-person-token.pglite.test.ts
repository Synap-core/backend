/**
 * A SYNAP pod app acts AS THE PERSON (founder decision 2026-10-22) — end to
 * end on PGlite through the REAL doors:
 *
 *   consent (`getOAuthConsentContext` / `decideOAuthAuthorization` →
 *   `connectOAuthApp`, the person's own connection) → `POST /token` (Hono,
 *   real) → `mintAppOAuthAccessKey` → `podAppActsAs` → the ONE person-token
 *   door (`mintPodAppPersonToken`: `createAndVerifyHubInboundKey` +
 *   `attachGrantsOrRevoke`) → the token presented to the REAL Hub auth door
 *   (`hubAuthMiddleware`: lookup, `resolveKeyIdentity` →
 *   `classifyAppPersonKey`, W1 fence, `runWithGrant`) → the real write gate
 *   (`checkPermissionOrPropose`) and the real approval door
 *   (`applyProposalApproval`); then `grant_type=refresh_token`, `revokeApp`
 *   and `POST /revoke`.
 *
 * Three clients, the same documents but for their origin. Every one is
 * given the PERSON's token (founder, 12 Nov 2026: an app is not an AI agent,
 * connecting is the approval); only a Synap app may decide proposals:
 *   VERIFIED  https://content-studio.synap.live/…       → person, may approve
 *   UNVERIFIED https://studio.example.com/…              → person, never approves
 *   LOOKALIKE https://content-studio.synap.live.evil.com/… → person, never approves
 *
 * OWNER owns every space and is a pod admin, so every refusal of OWNER's
 * token below is the token's grant (what they ticked), never their role.
 * MEMBER (not an admin) edits Content only.
 *
 * Threats (services/app-person-token.ts): T9′ any member, their own
 * connection; T11 a lookalike is not a Synap app, so it never holds the
 * review verbs; T12 refresh keeps the person and revoking ends it; T13 only a
 * Synap app approves, in its granted space only.
 *
 * Seams replaced, and why: the event store (`EventRepository`) and
 * `auditLog` write through the postgres-js client this harness has not —
 * both are recorders; `createPendingProposal` inserts on the transaction it
 * is given (a PGlite transaction holds the one connection); the guest check
 * and sub-token mapping the Hub door asks are constant answers.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";

vi.hoisted(() => {
  process.env.JWT_SECRET ||= "pod-app-person-test-jwt-secret";
});

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** What the run-choice door asked the gate (D7 case below). */
  runChoiceGate: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  class RecordingEventRepository {
    constructor(_sql?: unknown) {}
    async append(event: unknown) {
      return event;
    }
  }
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    EventRepository: RecordingEventRepository,
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: async () => false,
}));
vi.mock("./external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: async () => null,
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  return {
    ...actual,
    // The run-choice door's ask (D7 case below): the REAL decision engine
    // (`previewPermissionDecision`, the same ladder the gate runs), answered
    // as the gate answers it. Filing the row itself goes through
    // `@synap/database` helpers on the postgres-js client this harness has not
    // (the same reason the agent cases above preview rather than file).
    checkPermissionOrPropose: async (opts: Record<string, unknown>) => {
      if (opts.action !== "set_run_choice") {
        return (actual.checkPermissionOrPropose as (o: unknown) => unknown)(
          opts
        );
      }
      h.runChoiceGate.push(opts);
      const preview = (await (
        actual.previewPermissionDecision as (o: unknown) => Promise<{
          decision: string;
          reason?: string;
        }>
      )(opts)) as { decision: string; reason?: string };
      if (preview.decision === "propose") {
        return {
          proposalId: "00000000-0000-4000-8000-00000000d007",
          proposalType: "set_run_choice",
        };
      }
      if (preview.decision === "deny") {
        return { denied: true, reason: preview.reason };
      }
      return { granted: true };
    },
    createPendingProposal: async (
      input: Record<string, unknown>,
      tx?: unknown
    ) => {
      const [row] = await ((tx ?? h.db) as any)
        .insert(schema.proposals)
        .values({
          targetType: input.targetType,
          targetId: input.targetId,
          proposalType: input.proposalType,
          workspaceId: input.workspaceId ?? null,
          status: "pending",
          data: input.data,
          agentUserId: input.agentUserId ?? null,
          createdBy: input.createdBy,
          revisionHistory: [],
          comments: [],
        })
        .returning();
      return row;
    },
  };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { getRequestGrant } from "@synap/database";
import { REVERSIBLE_CLASS_PATTERN } from "@synap/governance-policy";
// Registers the grant read provider (as the API does at load).
import "../access/grant-read.js";
import { hubAuthMiddleware } from "../routers/hub-protocol/_middleware/auth.js";
import type {
  HubHono,
  HubVariables,
} from "../routers/hub-protocol/rest/_shared.js";
import { oauthApp } from "../routers/oauth/routes.js";
import {
  decideOAuthAuthorization,
  getOAuthConsentContext,
  type AuthorizeParams,
} from "../routers/oauth/consent.js";
import {
  consentedDocumentHolds,
  loadPersonTokenApp,
} from "../routers/oauth/app-client.js";
import { oauthKeyInstanceId } from "../routers/oauth/config.js";
import { computeS256Challenge } from "../routers/oauth/protocol.js";
import {
  checkPermissionOrPropose,
  previewPermissionDecision,
} from "../utils/permission-check.js";
import { applyProposalApproval } from "../routers/proposals/apply-approval.js";
import { registerProposalExecutor } from "../routers/proposals/execution-registry.js";
import { resolveKeyIdentity } from "../access/key-identity.js";
import { apiKeyService } from "./api-keys.js";
import { attachGrantsOrRevoke } from "./key-grant.js";
import { grantsForApprovedRequests, revokeApp } from "./app-connect.js";
import { AppAccessInputSchema } from "./app-access-input.js";
import { registerPlaybooksRoutes } from "../routers/hub-protocol/rest/playbooks.js";

const ISSUER = "https://pod.test.synap.live";
const DOC = "/.well-known/synap-client.json";
const VERIFIED = `https://content-studio.synap.live${DOC}`;
const UNVERIFIED = `https://studio.example.com${DOC}`;
const LOOKALIKE = `https://content-studio.synap.live.evil.com${DOC}`;
/** A Synap app that asks to read decisions everywhere (decision e1b59d38 B). */
const DEVPLANE = `https://devplane.synap.live${DOC}`;
const DECISIONS = "entity.decision.read";
/** A Synap app that asks to create people at the POD PLACE too (097415a5). */
const CHAT = `https://chat.synap.live${DOC}`;
/** The cached document's hash (`oauth_clients.metadata_sha256`), v1. */
const docSha = (clientId: string, version = 1) =>
  createHash("sha256").update(`${clientId}#${version}`).digest("hex");
const callbackOf = (clientId: string) =>
  `${new URL(clientId).origin}/api/synap/callback`;

const OWNER = randomUUID();
const MEMBER = randomUUID();
const CONTENT = randomUUID();
const ECOSYSTEM = randomUUID();
const FINANCE = randomUUID();
const POD_ADMIN_WS = randomUUID();
const PERSON_PROFILE = randomUUID();
const SPACE_NAME: Record<string, string> = {
  [CONTENT]: "Content OS",
  [ECOSYSTEM]: "Ecosystem",
  [FINANCE]: "Finance",
};
const PROPOSAL = { [CONTENT]: randomUUID(), [FINANCE]: randomUUID() };

const READ = "entity.person.read";
const CREATE = "entity.person.create";
const APPROVE = "proposal.approve";
/** What every client's document declares (a review verb: Synap apps only). */
/** Who runs a playbook (run choice v3): read the playbook, run it. */
const PLAYBOOK_READ = "playbook.read";
const PLAYBOOK_RUN = "playbook.run";
const DECLARED: Record<string, string[]> = {
  [VERIFIED]: [READ, CREATE, APPROVE, PLAYBOOK_READ, PLAYBOOK_RUN],
  [UNVERIFIED]: [READ, CREATE, APPROVE, PLAYBOOK_READ, PLAYBOOK_RUN],
  [LOOKALIKE]: [READ, CREATE, APPROVE],
  [DEVPLANE]: [READ, CREATE, DECISIONS],
  [CHAT]: [READ, CREATE],
};

/** OWNER ticks Content OS + Ecosystem; Finance (theirs too) is left out. */
const TICKED = [
  { permission: READ, workspaceId: CONTENT },
  { permission: CREATE, workspaceId: CONTENT },
  { permission: APPROVE, workspaceId: CONTENT },
  { permission: READ, workspaceId: ECOSYSTEM },
];

const VERIFIER = "v".repeat(64);
const CHALLENGE = computeS256Challenge(VERIFIER);

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  process.env.PUBLIC_URL = ISSUER;
  process.env.POD_ADMIN_URL = "https://admin.pod.test.synap.live";
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // Not a proof-of-presence suite: this pod CHOSE `report` (a pod with no
  // setting enforces, services/presence/mode.ts), so its sensitive approvals
  // apply without a proof and are recorded. presence.pglite.test.ts owns the gate.
  await h.client!.exec(
    `insert into pod_settings (settings) values ('{"presence":{"mode":"report","changedBy":"test","changedAt":"2026-11-05T00:00:00.000Z"}}'::jsonb)`
  );
  // The GC relies on it (0305: a key's grants go with it).
  await q(
    `alter table grants add foreign key (api_key_id) references api_keys(id) on delete cascade`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1,'owner@x','Ada','human'), ($2,'member@x','Bo','human')`,
    [OWNER, MEMBER]
  );
  for (const ws of [CONTENT, ECOSYSTEM, FINANCE]) {
    // Content OS was made from a template; the others from none.
    await q(
      `insert into workspaces (id, name, owner_id, settings, package_slug) values ($1,$2,$3,'{}'::jsonb,$4)`,
      [ws, SPACE_NAME[ws], OWNER, ws === CONTENT ? "content-os" : null]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), CONTENT, MEMBER]
  );
  // OWNER is a pod admin: the A1 rule would let their REGISTERED app sign
  // anyone in — the input on which "the connection is its person's" matters.
  await q(
    `insert into workspaces (id, name, owner_id, settings, system_slug) values ($1,'Pod admin',$2,'{}'::jsonb,'pod-admin')`,
    [POD_ADMIN_WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), POD_ADMIN_WS, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin)
     values ($1,'person','Person','kind','system','workspace',true,'{}'::jsonb,'system')`,
    [PERSON_PROFILE]
  );
  // The pod default (0282): agents act on reversible writes — so "proposed"
  // below is the app agent's ask-first posture, not a pod rule.
  await q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1,'any','pod','action',$2,'auto','system:reversible-default')`,
    [randomUUID(), REVERSIBLE_CLASS_PATTERN]
  );
  // Fresh metadata-document cache rows: `resolveCimdClient` serves them.
  for (const clientId of [VERIFIED, UNVERIFIED, LOOKALIKE]) {
    await q(
      `insert into oauth_clients (client_id, client_kind, client_name, redirect_uris, scopes,
         requested_permissions, requested_templates, metadata_fetched_at, metadata_expires_at, metadata_sha256, created_at)
       values ($1, 'cimd', 'Content Studio', $2, '{}', $3, '{}', now(), now() + interval '1 hour', $4, now())`,
      [clientId, [callbackOf(clientId)], DECLARED[clientId], docSha(clientId)]
    );
  }
  registerProposalExecutor({
    key: "probe/noop" as never,
    execute: async (args: { proposal: { id: string } }) => {
      await q(`update proposals set status = 'approved' where id = $1`, [
        args.proposal.id,
      ]);
      return { success: true } as never;
    },
  } as never);
  for (const [ws, id] of Object.entries(PROPOSAL)) {
    await q(
      `insert into proposals (id, target_type, target_id, proposal_type, workspace_id, status, data, created_by)
       values ($1,'probe','probe-target','noop',$2,'pending','{}'::jsonb,$3)`,
      [id, ws, OWNER]
    );
  }
}, 180_000);

// ─── The OAuth flow ──────────────────────────────────────────────────────────

const params = (clientId: string): AuthorizeParams => ({
  clientId,
  redirectUri: callbackOf(clientId),
  responseType: "code",
  scope: DECLARED[clientId]!.join(" "),
  state: "st",
  codeChallenge: CHALLENGE,
  codeChallengeMethod: "S256",
});

/** The consent click, as the person, for what they ticked → the code. */
async function consent(
  person: string,
  clientId: string,
  approved: Array<{ permission: string; workspaceId: string | null }>
): Promise<string> {
  const { redirectTo } = await decideOAuthAuthorization(
    { ...params(clientId), approve: true, approved },
    person,
    { authenticated: true, userId: person } as never
  );
  return new URL(redirectTo).searchParams.get("code")!;
}

async function tokenRequest(body: Record<string, string>) {
  const res = await oauthApp.request("/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** Consent + the code exchange: the /token answer. */
async function connect(
  person: string,
  clientId: string,
  approved: Array<{ permission: string; workspaceId: string | null }>
) {
  const code = await consent(person, clientId, approved);
  const res = await tokenRequest({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: callbackOf(clientId),
    code_verifier: VERIFIER,
  });
  expect(res.status).toBe(200);
  return res.body;
}

const refresh = (refreshToken: string, clientId: string) =>
  tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });

const keyRow = async (plain: string) =>
  (
    await q<{
      id: string;
      user_id: string;
      linked_user_id: string | null;
      key_type: string;
      instance_id: string | null;
      is_active: boolean;
      expires_at: Date | null;
    }>(
      `select id, user_id, linked_user_id, key_type, instance_id, is_active, expires_at from api_keys where key_lookup_hash = $1`,
      [createHash("sha256").update(plain).digest("hex")]
    )
  ).rows[0]!;

const livePairs = async (keyId: string) =>
  (
    await q<{ permissions: string[]; workspace_ids: string[] | null }>(
      `select permissions, workspace_ids from grants where api_key_id = $1 and revoked_at is null`,
      [keyId]
    )
  ).rows
    .flatMap((g) =>
      (g.workspace_ids ?? []).flatMap((ws) =>
        g.permissions.map((p) => `${SPACE_NAME[ws]}:${p}`)
      )
    )
    .sort();

const connectionOf = async (person: string, clientId: string) =>
  (
    await q<{ id: string; public_id: string; agent_user_id: string | null }>(
      `select id, public_id, agent_user_id from apps where owner_user_id = $1 and oauth_client_id = $2 and revoked_at is null`,
      [person, clientId]
    )
  ).rows[0]!;

// ─── The Hub door, with probes that run inside it ────────────────────────────

function hubApp() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  // A write through the ONE gate, as every Hub write door calls it.
  hub.post("/__probe/write", async (c) => {
    const { workspaceId } = (await c.req.json()) as { workspaceId: string };
    const decision = await checkPermissionOrPropose({
      userId: c.get("userId"),
      agentUserId: c.get("agentUserId"),
      workspaceId,
      subjectType: "entity",
      action: "create",
      data: { profileSlug: "person", title: "Ada" },
    } as Parameters<typeof checkPermissionOrPropose>[0]);
    return c.json({
      userId: c.get("userId"),
      agentUserId: c.get("agentUserId") ?? null,
      clientId: getRequestGrant()?.clientId ?? null,
      decision,
    });
  });
  // The agent half, decision-only (this harness files no proposal row).
  hub.post("/__probe/preview", async (c) => {
    const { workspaceId } = (await c.req.json()) as { workspaceId: string };
    return c.json(
      await previewPermissionDecision({
        userId: c.get("userId"),
        agentUserId: c.get("agentUserId"),
        workspaceId,
        subjectType: "entity",
        action: "create",
        data: { profileSlug: "person", title: "Ada" },
      } as Parameters<typeof previewPermissionDecision>[0])
    );
  });
  // The ONE approval door every approve path reaches.
  hub.post("/__probe/approve", async (c) => {
    const { proposalId } = (await c.req.json()) as { proposalId: string };
    const proposal = (await (h.db as any).query.proposals.findMany({})).find(
      (p: { id: string }) => p.id === proposalId
    );
    const userId = c.get("userId") as string;
    try {
      await applyProposalApproval({
        proposal,
        userId,
        input: { proposalId },
        ctx: { userId, agentUserId: c.get("agentUserId") } as never,
      });
      return c.json({ refused: null });
    } catch (err) {
      return c.json({
        refused: err instanceof Error ? err.message : String(err),
      });
    }
  });
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const hub = (bearer: string, path: string, body: unknown) =>
  hubApp().request(`/api/hub${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const write = async (bearer: string, workspaceId: string) =>
  (await (await hub(bearer, "/__probe/write", { workspaceId })).json()) as any;

// ─── the consent screen ─────────────────────────────────────────────────────

describe("the consent screen says 'saved as you' for every pod app", () => {
  it("a Synap app: who it acts as, from the server, approving included", async () => {
    const ctx = await getOAuthConsentContext(params(VERIFIED), OWNER);
    expect(ctx.app?.verified).toBe(true);
    expect(ctx.app?.actsAs).toEqual({
      kind: "person",
      facts: {
        trusted: false,
        canApprove: true,
        canDelete: false,
        asksOrdinaryApproval: false,
      },
      note: "What you do in Content Studio is saved as you, right away — not sent for review, approving changes included. It cannot delete, or create keys. You can sign it out any time from Connected.",
    });
    // The review verb is offered where OWNER may give a write.
    expect(
      ctx
        .app!.permissions.find((p) => p.permission === APPROVE)!
        .workspaces.map((w) => w.workspaceName)
    ).toEqual(expect.arrayContaining(["Content OS", "Ecosystem", "Finance"]));
  });

  it("an app that is not a Synap app: saved as you, never offered the review verbs", async () => {
    for (const clientId of [UNVERIFIED, LOOKALIKE]) {
      const ctx = await getOAuthConsentContext(params(clientId), OWNER);
      expect(ctx.app?.verified, clientId).toBe(false);
      expect(ctx.app?.actsAs, clientId).toEqual({
        kind: "person",
        facts: {
          trusted: false,
          canApprove: false,
          canDelete: false,
          asksOrdinaryApproval: false,
        },
        note: "What you do in Content Studio is saved as you, right away — not sent for review. It cannot approve changes, delete, or create keys. You can sign it out any time from Connected.",
      });
      // It asked for proposal.approve; it is not offered.
      const offered = ctx.app!.permissions.map((p) => p.permission);
      expect(offered, clientId).toEqual(expect.arrayContaining([READ, CREATE]));
      expect(offered, clientId).not.toContain(APPROVE);
    }
  });
});

// ─── a Synap app: the person's token ─────────────────────────────────────────

describe("a Synap app's token is HELD BY THE PERSON, within what they ticked", () => {
  let body: any;
  let token: string;
  beforeAll(async () => {
    body = await connect(OWNER, VERIFIED, TICKED);
    token = body.access_token;
  }, 60_000);

  it("/token says so (synap_acts_as) and the key is the person's own, 1 h, in the connection's slot", async () => {
    const conn = await connectionOf(OWNER, VERIFIED);
    expect(body).toMatchObject({
      token_type: "Bearer",
      synap_acts_as: "person",
      synap_user: { id: OWNER, name: "Ada" },
      synap_app: { id: conn.public_id },
    });
    expect(typeof body.refresh_token).toBe("string");
    expect(body.expires_in).toBeGreaterThan(3500);
    expect(body.expires_in).toBeLessThanOrEqual(3600);
    expect(
      (body.synap_grant as Array<{ permission: string; workspaceName: string }>)
        .map((g) => `${g.workspaceName}:${g.permission}`)
        .sort()
    ).toEqual(
      TICKED.map((t) => `${SPACE_NAME[t.workspaceId]}:${t.permission}`).sort()
    );
    // scope = exactly the distinct permissions ticked, nothing added.
    expect(body.scope.split(" ").sort()).toEqual(
      [...new Set(TICKED.map((t) => t.permission))].sort()
    );
    // A templated space names its template; an untemplated one has no key.
    for (const g of body.synap_grant as Array<Record<string, unknown>>) {
      if (g.workspaceId === CONTENT) expect(g.templateSlug).toBe("content-os");
      else expect(g).not.toHaveProperty("templateSlug");
    }

    const row = await keyRow(token);
    expect(row).toMatchObject({
      user_id: OWNER,
      linked_user_id: null,
      key_type: "app_person",
      instance_id: oauthKeyInstanceId(VERIFIED, OWNER),
      is_active: true,
    });
    expect(await livePairs(row.id)).toEqual([
      "Content OS:entity.person.create",
      "Content OS:entity.person.read",
      "Content OS:proposal.approve",
      "Ecosystem:entity.person.read",
    ]);
    // No agent was made for this connection: nothing to act as but the person.
    expect(conn.agent_user_id).toBeNull();
    const status = await apiKeyService.getApiKeyStatus(token);
    const id = await resolveKeyIdentity((status as any).record);
    expect(id).toMatchObject({
      isAgent: false,
      agentUserId: undefined,
      effectiveUserId: OWNER,
    });
    expect(id.grant?.clientId).toBe(conn.public_id);
  });

  it("a write in-grant is the PERSON's, direct", async () => {
    const res = await write(token, CONTENT);
    expect(res).toMatchObject({
      userId: OWNER,
      agentUserId: null,
      clientId: (await connectionOf(OWNER, VERIFIED)).public_id,
    });
    expect(res.decision).toMatchObject({ granted: true });
  });

  it("a write outside what was ticked is refused — though the person may by role", async () => {
    // Ecosystem: ticked for read only. Finance: not ticked at all.
    for (const ws of [ECOSYSTEM, FINANCE]) {
      const res = await write(token, ws);
      expect(res.decision).toMatchObject({ denied: true });
      expect(res.decision.reason).toMatch(/grant does not allow/);
    }
  });

  it("approves in its granted space; refused outside it, by the approval door itself", async () => {
    const inGrant = (await (
      await hub(token, "/__probe/approve", { proposalId: PROPOSAL[CONTENT] })
    ).json()) as any;
    expect(inGrant.refused).toBeNull();
    const [row] = (
      await q<{ status: string; data: Record<string, unknown> }>(
        `select status, data from proposals where id = $1`,
        [PROPOSAL[CONTENT]]
      )
    ).rows;
    expect(row!.status).toBe("approved");
    expect(row!.data.approvedInApp).toMatchObject({
      publicId: (await connectionOf(OWNER, VERIFIED)).public_id,
    });

    const outside = (await (
      await hub(token, "/__probe/approve", { proposalId: PROPOSAL[FINANCE] })
    ).json()) as any;
    expect(outside.refused).toMatch(/may not approve changes here/);
  });
});

// ─── every other app: the person too, never deciding proposals ─────────────

describe("an app that is not a Synap app acts as the person, and never decides the person's proposals", () => {
  for (const clientId of [UNVERIFIED, LOOKALIKE]) {
    it(`${new URL(clientId).host}: the person's key; its write applies via the app; review verbs cut on every request`, async () => {
      const body = await connect(OWNER, clientId, [
        { permission: READ, workspaceId: CONTENT },
        { permission: CREATE, workspaceId: CONTENT },
      ]);
      expect(body.synap_acts_as).toBe("person");
      // Every pod app's synap_grant names a templated space's template.
      expect(body.synap_grant).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            workspaceId: CONTENT,
            templateSlug: "content-os",
          }),
        ])
      );
      const conn = await connectionOf(OWNER, clientId);
      expect(await keyRow(body.access_token)).toMatchObject({
        user_id: OWNER,
        linked_user_id: null,
        key_type: "app_person",
        instance_id: oauthKeyInstanceId(clientId, OWNER),
      });
      // The discriminating control: the write an agent key would PROPOSE
      // applies, as the person, stamped with the app.
      const res = await write(body.access_token, CONTENT);
      expect(res.userId).toBe(OWNER);
      expect(res.agentUserId).toBeNull();
      expect(res.clientId).toBe(conn.public_id);
      expect(res.decision).toMatchObject({ granted: true });

      // An approval that holds the review verb (e.g. stored before this
      // rule) never reaches the token: rule 3 of appSignInReach, at mint AND
      // on every request.
      await q(
        `update apps set approved_requests = approved_requests || $1::jsonb where id = $2`,
        [
          JSON.stringify([{ permission: APPROVE, workspaceId: CONTENT }]),
          conn.id,
        ]
      );
      const next = await refresh(body.refresh_token, clientId);
      expect(next.status).toBe(200);
      const row = await keyRow(next.body.access_token);
      expect(await livePairs(row.id)).not.toContain(
        "Content OS:proposal.approve"
      );
      // A pending proposal of its own in the ticked space (the shared one
      // was approved by the Synap app above).
      const pending = randomUUID();
      await q(
        `insert into proposals (id, target_type, target_id, proposal_type, workspace_id, status, data, created_by)
         values ($1,'probe','probe-target','noop',$2,'pending','{}'::jsonb,$3)`,
        [pending, CONTENT, OWNER]
      );
      const approve = (await (
        await hub(next.body.access_token, "/__probe/approve", {
          proposalId: pending,
        })
      ).json()) as any;
      expect(approve.refused).toMatch(/approve/i);
      expect(
        (
          await q<{ status: string }>(
            `select status from proposals where id = $1`,
            [pending]
          )
        ).rows[0]!.status
      ).toBe("pending");
    });
  }

  it("a person key whose connection's approval names the review verb is cut on its request too (not only at mint)", async () => {
    const conn = await connectionOf(OWNER, UNVERIFIED);
    const keyId = randomUUID();
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active, key_type, key_name, key_prefix, key_hash, scope, instance_id)
       values ($1,$2,null,true,'app_person','hand made','synap_hub_test_',$3,'{hub-protocol.read,hub-protocol.write}',$4)`,
      [keyId, OWNER, `h-${keyId}`, oauthKeyInstanceId(UNVERIFIED, OWNER)]
    );
    await attachGrantsOrRevoke({
      apiKeyId: keyId,
      principalUserId: OWNER,
      onBehalfOf: OWNER,
      grants: grantsForApprovedRequests([
        { permission: CREATE, workspaceId: CONTENT },
        { permission: APPROVE, workspaceId: CONTENT },
      ]),
      expiresAt: null,
      createdBy: OWNER,
      clientId: conn.public_id,
    });
    const identity = await resolveKeyIdentity({
      id: keyId,
      userId: OWNER,
      linkedUserId: null,
    });
    expect(identity.principal.kind).toBe("human");
    const permissions = identity.grant!.scopes.flatMap((g) => g.permissions);
    expect(permissions).toContain(CREATE);
    expect(permissions).not.toContain(APPROVE);
  });
});

// ─── bound to the document the person consented to ──────────────────────────

describe("an app that is not a Synap app is bound to the document the person consented to", () => {
  const PAIRS = [
    { permission: READ, workspaceId: CONTENT },
    { permission: CREATE, workspaceId: CONTENT },
  ];
  const setDoc = (clientId: string, version: number) =>
    q(`update oauth_clients set metadata_sha256 = $2 where client_id = $1`, [
      clientId,
      docSha(clientId, version),
    ]);
  /** A document that now lists one more redirect URI: its structure changed. */
  const setRedirects = (clientId: string, extra: boolean, version: number) =>
    q(
      `update oauth_clients set metadata_sha256 = $2, redirect_uris = $3 where client_id = $1`,
      [
        clientId,
        docSha(clientId, version),
        extra
          ? [callbackOf(clientId), `${callbackOf(clientId)}/second`]
          : [callbackOf(clientId)],
      ]
    );

  it("consent records the document's hash on the person's connection", async () => {
    await connect(OWNER, UNVERIFIED, PAIRS);
    const conn = await q<{ metadata: Record<string, unknown> }>(
      `select metadata from apps where owner_user_id = $1 and oauth_client_id = $2 and revoked_at is null`,
      [OWNER, UNVERIFIED]
    );
    expect(conn.rows[0]!.metadata.consentedDocumentSha256).toBe(
      docSha(UNVERIFIED)
    );
    // And its structural hash, the name the person saw and what the app asked.
    expect(conn.rows[0]!.metadata).toMatchObject({
      consentedStructuralSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      consentedClientName: "Content Studio",
      // The review verb it declared is never offered to an app that is not a Synap app.
      consentedAsk: {
        permissions: [READ, CREATE, PLAYBOOK_READ, PLAYBOOK_RUN].sort(),
      },
    });
  });

  it("only its reasons, name or permissions change (the whole document's hash does): the live token and its refresh keep working", async () => {
    const body = await connect(OWNER, UNVERIFIED, PAIRS);
    const row = await keyRow(body.access_token);
    await setDoc(UNVERIFIED, 2);
    await q(
      `update oauth_clients set client_name = 'Content Studio 2', requested_permissions = requested_permissions || $2::text[] where client_id = $1`,
      [UNVERIFIED, [DECISIONS]]
    );
    try {
      expect((await write(body.access_token, CONTENT)).decision).toMatchObject({
        granted: true,
      });
      await expect(
        resolveKeyIdentity({ id: row.id, userId: OWNER, linkedUserId: null })
      ).resolves.toBeDefined();
      expect((await refresh(body.refresh_token, UNVERIFIED)).status).toBe(200);
    } finally {
      await q(
        `update oauth_clients set client_name = 'Content Studio', requested_permissions = $2 where client_id = $1`,
        [UNVERIFIED, DECLARED[UNVERIFIED]]
      );
      await setDoc(UNVERIFIED, 1);
      await connect(OWNER, UNVERIFIED, PAIRS);
    }
  });

  it("a connection stored before the structural hash (only the whole document's) holds while that hash matches, is not written to when used, and ends when the document changes", async () => {
    await connect(OWNER, UNVERIFIED, PAIRS);
    await q(
      `update apps set metadata = metadata - 'consentedStructuralSha256' - 'consentedAsk' - 'consentedClientName' where owner_user_id = $1 and oauth_client_id = $2`,
      [OWNER, UNVERIFIED]
    );
    const read = async () =>
      (
        await q<{
          id: string;
          public_id: string;
          oauthClientId: string;
          metadata: Record<string, unknown>;
        }>(
          `select id, public_id, oauth_client_id as "oauthClientId", metadata from apps where owner_user_id = $1 and oauth_client_id = $2 and revoked_at is null`,
          [OWNER, UNVERIFIED]
        )
      ).rows[0]!;
    expect(await consentedDocumentHolds(await read())).toBe(true);
    expect((await read()).metadata.consentedStructuralSha256).toBeUndefined();
    // Using it (a token's request) is a read: nothing is recorded on it.
    expect(await loadPersonTokenApp((await read()).public_id)).not.toBeNull();
    expect((await read()).metadata.consentedStructuralSha256).toBeUndefined();
    // The whole document moves on: the person consents once more, which records it.
    await setDoc(UNVERIFIED, 2);
    try {
      expect(await consentedDocumentHolds(await read())).toBe(false);
      await connect(OWNER, UNVERIFIED, PAIRS);
      expect((await read()).metadata.consentedStructuralSha256).toMatch(
        /^[0-9a-f]{64}$/
      );
    } finally {
      await setDoc(UNVERIFIED, 1);
      await connect(OWNER, UNVERIFIED, PAIRS);
    }
  });

  it("its redirect URIs change: the live token is dead on its next request, a refresh is refused, and re-consenting restores it", async () => {
    const body = await connect(OWNER, UNVERIFIED, PAIRS);
    const row = await keyRow(body.access_token);
    expect((await write(body.access_token, CONTENT)).decision).toMatchObject({
      granted: true,
    });
    await setRedirects(UNVERIFIED, true, 2);
    try {
      await expect(
        resolveKeyIdentity({ id: row.id, userId: OWNER, linkedUserId: null })
      ).rejects.toThrow(/sign in to the app again/);
      const next = await refresh(body.refresh_token, UNVERIFIED);
      expect(next.status).not.toBe(200);
      expect(next.body.synap_acts_as).toBeUndefined();
      // The person sees the new document and consents again.
      const again = await connect(OWNER, UNVERIFIED, PAIRS);
      expect(again.synap_acts_as).toBe("person");
      expect((await write(again.access_token, CONTENT)).decision).toMatchObject(
        { granted: true }
      );
    } finally {
      await setRedirects(UNVERIFIED, false, 1);
      await connect(OWNER, UNVERIFIED, PAIRS);
    }
  });

  it("a connection consented before 12 Nov (no recorded document) must be connected again", async () => {
    const body = await connect(OWNER, LOOKALIKE, PAIRS);
    await q(
      `update apps set metadata = metadata - 'consentedDocumentSha256' - 'consentedStructuralSha256' where owner_user_id = $1 and oauth_client_id = $2`,
      [OWNER, LOOKALIKE]
    );
    const next = await refresh(body.refresh_token, LOOKALIKE);
    expect(next.status).not.toBe(200);
    expect((await connect(OWNER, LOOKALIKE, PAIRS)).synap_acts_as).toBe(
      "person"
    );
  });

  it("a Synap app is not bound: Synap serves its document", async () => {
    const body = await connect(OWNER, VERIFIED, TICKED);
    await setDoc(VERIFIED, 2);
    try {
      expect((await write(body.access_token, CONTENT)).decision).toMatchObject({
        granted: true,
      });
      expect((await refresh(body.refresh_token, VERIFIED)).status).toBe(200);
    } finally {
      await setDoc(VERIFIED, 1);
    }
  });
});

// ─── any member, their own connection (T9′) ─────────────────────────────────

describe("any member consenting to a Synap app gets a token that is THEIRS", () => {
  let token: string;
  beforeAll(async () => {
    token = (
      await connect(MEMBER, VERIFIED, [
        { permission: CREATE, workspaceId: CONTENT },
      ])
    ).access_token;
  }, 60_000);

  it("held by the member, bounded by their own consent — never the admin's approval", async () => {
    const row = await keyRow(token);
    expect(row).toMatchObject({
      user_id: MEMBER,
      key_type: "app_person",
      instance_id: oauthKeyInstanceId(VERIFIED, MEMBER),
    });
    expect(await livePairs(row.id)).toEqual([
      "Content OS:entity.person.create",
    ]);
    expect((await write(token, CONTENT)).decision).toMatchObject({
      granted: true,
    });
    // OWNER's connection approves Ecosystem; the member's token never reaches it.
    expect((await write(token, ECOSYSTEM)).decision).toMatchObject({
      denied: true,
    });
  });

  it("a person key naming ANOTHER person's connection is dead, though its owner is a pod admin", async () => {
    const ownerConn = await connectionOf(OWNER, VERIFIED);
    const keyId = randomUUID();
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active, key_type, key_name, key_prefix, key_hash, scope, instance_id)
       values ($1,$2,null,true,'app_person','hand made','synap_hub_test_',$3,'{hub-protocol.read,hub-protocol.write}',$4)`,
      [keyId, MEMBER, `h-${keyId}`, oauthKeyInstanceId(VERIFIED, MEMBER)]
    );
    await attachGrantsOrRevoke({
      apiKeyId: keyId,
      principalUserId: MEMBER,
      onBehalfOf: MEMBER,
      grants: grantsForApprovedRequests([
        { permission: CREATE, workspaceId: CONTENT },
      ]),
      expiresAt: null,
      createdBy: MEMBER,
      clientId: ownerConn.public_id,
    });
    await expect(
      resolveKeyIdentity({ id: keyId, userId: MEMBER, linkedUserId: null })
    ).rejects.toThrow(/sign in to the app again/);
  });

  it("the member losing a space narrows the live token on its next request", async () => {
    // Still on the pod, without that space.
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), MEMBER]
    );
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [CONTENT, MEMBER]
    );
    try {
      expect((await write(token, CONTENT)).decision).toMatchObject({
        denied: true,
      });
    } finally {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), CONTENT, MEMBER]
      );
      await q(`delete from pod_members where user_id = $1`, [MEMBER]);
    }
    expect((await write(token, CONTENT)).decision).toMatchObject({
      granted: true,
    });
  });
});

// ─── refresh and revocation (T12) ───────────────────────────────────────────

describe("refresh keeps the person; revoking ends it", () => {
  it("a refresh mints the PERSON's next key in the same slot and retires the last", async () => {
    const first = await connect(OWNER, VERIFIED, TICKED);
    const next = await refresh(first.refresh_token, VERIFIED);
    expect(next.status).toBe(200);
    expect(next.body.synap_acts_as).toBe("person");
    expect(next.body.access_token).not.toBe(first.access_token);
    expect(await keyRow(next.body.access_token)).toMatchObject({
      user_id: OWNER,
      linked_user_id: null,
      key_type: "app_person",
      instance_id: oauthKeyInstanceId(VERIFIED, OWNER),
      is_active: true,
    });
    expect((await keyRow(first.access_token)).is_active).toBe(false);
    expect(
      (await write(next.body.access_token, CONTENT)).decision
    ).toMatchObject({ granted: true });

    // The reuse grace: the same refresh token again, at once, by the same
    // client → the SAME pair, the person's key handed back, not re-minted.
    const again = await refresh(first.refresh_token, VERIFIED);
    expect(again.status).toBe(200);
    expect(again.body.access_token).toBe(next.body.access_token);
    expect(again.body.refresh_token).toBe(next.body.refresh_token);
    expect(again.body.synap_acts_as).toBe("person");
    expect((await keyRow(next.body.access_token)).is_active).toBe(true);
  });

  it("/revoke with the refresh token ends the person's live key too", async () => {
    const pair = await connect(OWNER, VERIFIED, TICKED);
    const res = await oauthApp.request("/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: pair.refresh_token,
        token_type_hint: "refresh_token",
        client_id: VERIFIED,
      }).toString(),
    });
    expect(res.status).toBe(200);
    expect((await keyRow(pair.access_token)).is_active).toBe(false);
    expect(
      (await apiKeyService.validateApiKey(pair.access_token)) ?? null
    ).toBeNull();
  });

  it("revoking the connection (Connected) ends the token and its refresh", async () => {
    const pair = await connect(OWNER, VERIFIED, TICKED);
    expect((await write(pair.access_token, CONTENT)).decision).toMatchObject({
      granted: true,
    });
    const conn = await connectionOf(OWNER, VERIFIED);
    await revokeApp({ publicId: conn.public_id, ownerUserId: OWNER });
    expect((await keyRow(pair.access_token)).is_active).toBe(false);
    const denied = await hub(pair.access_token, "/__probe/write", {
      workspaceId: CONTENT,
    });
    expect(denied.status).toBe(401);
    const after = await refresh(pair.refresh_token, VERIFIED);
    expect(after.status).toBe(400);
    expect(after.body.error).toBe("invalid_grant");
  });
});

// ─── a pod-wide read (decision e1b59d38 B) ──────────────────────────────────

describe("a pod-wide read: asked in the document, ticked once, held with no space", () => {
  beforeAll(async () => {
    // Its document declares DECISIONS pod-wide (`synap_requests[].scope`).
    await q(
      `insert into oauth_clients (client_id, client_kind, client_name, redirect_uris, scopes,
         requested_permissions, requested_templates, requested_pod_wide, metadata_fetched_at, metadata_expires_at, created_at)
       values ($1, 'cimd', 'DevPlane', $2, '{}', $3, '{}', $4, now(), now() + interval '1 hour', now())`,
      [DEVPLANE, [callbackOf(DEVPLANE)], DECLARED[DEVPLANE], [DECISIONS]]
    );
  });

  const unpinned = async (keyId: string) =>
    (
      await q<{ permissions: string[] }>(
        `select permissions from grants where api_key_id = $1 and revoked_at is null and workspace_ids is null`,
        [keyId]
      )
    ).rows.map((r) => r.permissions);

  it("the consent offers it in its own list, never per space", async () => {
    const ctx = await getOAuthConsentContext(params(DEVPLANE), OWNER);
    // `kindGroup` (W3c): null, its document lists no kinds.
    expect(ctx.app?.podWide).toEqual([
      { permission: DECISIONS, reason: null, kindGroup: null },
    ]);
    expect(ctx.app?.permissions.map((p) => p.permission).sort()).toEqual(
      [CREATE, READ].sort()
    );
  });

  it("refuses a pod-wide tick the app did not declare pod-wide, and any write pod-wide", async () => {
    await expect(
      consent(OWNER, DEVPLANE, [{ permission: READ, workspaceId: null }])
    ).rejects.toThrow(/not on offer/);
    await expect(
      consent(OWNER, DEVPLANE, [{ permission: CREATE, workspaceId: null }])
    ).rejects.toThrow(/Only a read of one kind/);
  });

  let first: any;
  it("ticked: /token says so (workspaceId null), and the key holds ONE unpinned scope of it", async () => {
    first = await connect(OWNER, DEVPLANE, [
      { permission: DECISIONS, workspaceId: null },
      { permission: READ, workspaceId: CONTENT },
      { permission: CREATE, workspaceId: CONTENT },
    ]);
    expect(first.synap_acts_as).toBe("person");
    expect(first.synap_grant).toContainEqual({
      permission: DECISIONS,
      scope: "pod",
      workspaceId: null,
      workspaceName: null,
      projectId: null,
      place: { kind: "pod" },
    });
    const row = await keyRow(first.access_token);
    expect(await unpinned(row.id)).toEqual([[DECISIONS]]);
    expect(await livePairs(row.id)).toEqual([
      "Content OS:entity.person.create",
      "Content OS:entity.person.read",
    ]);
    // Read on every request through the reach rule: the pod-wide scope stays.
    const status = await apiKeyService.getApiKeyStatus(first.access_token);
    const id = await resolveKeyIdentity((status as any).record);
    expect(
      id.grant?.scopes
        .filter((s) => !s.workspaceIds)
        .map((s) => [...s.permissions])
    ).toEqual([[DECISIONS]]);
  });

  it("writes stay where they were given: Content only, never Finance", async () => {
    expect((await write(first.access_token, CONTENT)).decision).toMatchObject({
      granted: true,
    });
    const res = await write(first.access_token, FINANCE);
    expect(res.decision).toMatchObject({ denied: true });
    expect(res.decision.reason).toMatch(/grant does not allow/);
  });

  it("a re-consent without it takes it off the live token at once", async () => {
    const row = await keyRow(first.access_token);
    await consent(OWNER, DEVPLANE, [
      { permission: READ, workspaceId: CONTENT },
      { permission: CREATE, workspaceId: CONTENT },
    ]);
    expect(await unpinned(row.id)).toEqual([]);
    expect(await livePairs(row.id)).toEqual([
      "Content OS:entity.person.create",
      "Content OS:entity.person.read",
    ]);
  });
});

// ─── the pod place (decision 097415a5) ──────────────────────────────────────

describe("the pod place: a write the app declared there, given by the pod's owner", () => {
  const NIL = "00000000-0000-0000-0000-000000000000";
  beforeAll(async () => {
    // Its document declares people's CREATE at the pod place too
    // (`synap_requests[].podPlace: true`, 0582).
    await q(
      `insert into oauth_clients (client_id, client_kind, client_name, redirect_uris, scopes,
         requested_permissions, requested_templates, requested_pod_place, metadata_fetched_at, metadata_expires_at, created_at)
       values ($1, 'cimd', 'Chat', $2, '{}', $3, '{}', $4, now(), now() + interval '1 hour', now())`,
      [CHAT, [callbackOf(CHAT)], DECLARED[CHAT], [CREATE]]
    );
  });

  /** Reads and writes in Content OS; CREATE also at the pod place when asked. */
  const accessOf = (podPlace: string[]) => ({
    version: 2 as const,
    permissions: [READ, CREATE],
    read: { spaces: [CONTENT], projects: [] },
    write: {
      spaces: [CONTENT],
      projects: [],
      ...(podPlace.length > 0 ? { podPlace } : {}),
    },
  });

  /** The full consent (v2 `access`) + the code exchange: the /token answer. */
  async function connectWith(
    person: string,
    access: ReturnType<typeof accessOf>
  ) {
    // Through the wire schema the doors parse with (`apiKeys`, `apps`): a
    // field it does not know would be stripped before the service sees it.
    const wire = AppAccessInputSchema.parse(access);
    expect(wire.write.podPlace).toEqual(access.write.podPlace);
    const { redirectTo } = await decideOAuthAuthorization(
      { ...params(CHAT), approve: true, access: wire },
      person,
      { authenticated: true, userId: person } as never
    );
    const code = new URL(redirectTo).searchParams.get("code")!;
    const res = await tokenRequest({
      grant_type: "authorization_code",
      code,
      client_id: CHAT,
      redirect_uri: callbackOf(CHAT),
      code_verifier: VERIFIER,
    });
    expect(res.status).toBe(200);
    return res.body;
  }

  /** Every live scope of a key: its permissions and its space list. */
  const liveScopes = async (keyId: string) =>
    (
      await q<{ permissions: string[]; workspace_ids: string[] | null }>(
        `select permissions, workspace_ids from grants where api_key_id = $1 and revoked_at is null`,
        [keyId]
      )
    ).rows
      .map((g) => ({
        permissions: [...g.permissions].sort(),
        workspaceIds: g.workspace_ids,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

  const EXPECTED = [
    { permissions: [CREATE, READ].sort(), workspaceIds: [CONTENT] },
    { permissions: [CREATE], workspaceIds: [NIL] },
  ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

  it("the consent offers it to the pod's owner only; an app that declares none is offered as before", async () => {
    const owner = await getOAuthConsentContext(params(CHAT), OWNER);
    expect(owner.app?.access?.places.write.podPlace).toEqual([CREATE]);
    const asked = owner.app?.access?.asked.permissions ?? [];
    expect(asked.find((i) => i.permission === CREATE)?.podPlace).toBe(true);
    expect(asked.find((i) => i.permission === READ)).not.toHaveProperty(
      "podPlace"
    );
    // MEMBER is not the pod's owner: no pod place on their screen.
    const member = await getOAuthConsentContext(params(CHAT), MEMBER);
    expect(JSON.stringify(member.app?.access)).not.toContain("podPlace");
    // An app whose document declares no pod place: no trace of it.
    const old = await getOAuthConsentContext(params(VERIFIED), OWNER);
    expect(JSON.stringify(old.app?.access)).not.toContain("podPlace");
  });

  let first: any;
  it("minted: exactly what was ticked, the pod place in a scope of its own", async () => {
    first = await connectWith(OWNER, accessOf([CREATE]));
    const row = await keyRow(first.access_token);
    expect(await liveScopes(row.id)).toEqual(EXPECTED);
    expect(first.synap_grant).toContainEqual(
      expect.objectContaining({
        permission: CREATE,
        workspaceId: null,
        scope: "podPlace",
        place: { kind: "podPlace" },
      })
    );
    // Read on every request through the reach rule: the pod place stays.
    const status = await apiKeyService.getApiKeyStatus(first.access_token);
    const id = await resolveKeyIdentity((status as any).record);
    expect(
      id.grant?.scopes
        .filter((s) => s.workspaceIds?.includes(NIL))
        .map((s) => [...s.permissions])
    ).toEqual([[CREATE]]);
    // Writes stay where they were given: Finance never was.
    const finance = await write(first.access_token, FINANCE);
    expect(finance.decision).toMatchObject({ denied: true });
    expect(finance.decision.reason).toMatch(/grant does not allow/);
  });

  it("a refresh keeps it", async () => {
    const next = await refresh(first.refresh_token, CHAT);
    expect(next.status).toBe(200);
    const row = await keyRow(next.body.access_token);
    expect(await liveScopes(row.id)).toEqual(EXPECTED);
  });

  it("a member who is not the pod's owner never gets it", async () => {
    // Refused on the consent: not on offer to them.
    await expect(connectWith(MEMBER, accessOf([CREATE]))).rejects.toThrow(
      /Not on offer/
    );
    // Given without it, then stored with it behind the consent's back: the
    // mint (on a refresh) still leaves it out.
    const pair = await connectWith(MEMBER, accessOf([]));
    await q(
      `update apps set approved_access = $1::jsonb where owner_user_id = $2 and oauth_client_id = $3 and revoked_at is null`,
      [JSON.stringify(accessOf([CREATE])), MEMBER, CHAT]
    );
    const next = await refresh(pair.refresh_token, CHAT);
    expect(next.status).toBe(200);
    const row = await keyRow(next.body.access_token);
    expect(await liveScopes(row.id)).toEqual([
      { permissions: [CREATE, READ].sort(), workspaceIds: [CONTENT] },
    ]);
  });
});

// ─── who runs a playbook: the signed-in site is the person (run choice v3) ──

describe("remembering who runs a playbook: a pod app signed in as the person applies (D7)", () => {
  const PLAYBOOK = randomUUID();
  const RUN_CHOICE_GRANT = [
    { permission: READ, workspaceId: CONTENT },
    { permission: PLAYBOOK_READ, workspaceId: CONTENT },
    { permission: PLAYBOOK_RUN, workspaceId: CONTENT },
  ];
  /** The real Hub door: auth, then the served PUT /playbooks/:id/run-choice. */
  const putRunChoice = (bearer: string) => {
    const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    hub.use("/*", hubAuthMiddleware as never);
    registerPlaybooksRoutes(hub);
    const root = new Hono();
    root.route("/api/hub", hub);
    return root.request(`/api/hub/playbooks/${PLAYBOOK}/run-choice`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ choice: { executor: "is-agent" } }),
    });
  };
  const choiceEdges = () =>
    q(
      `select from_type from links where link_type = 'assigned_to' and to_id = $1`,
      [PLAYBOOK]
    ).then((r) => r.rows);

  beforeAll(async () => {
    // The edge's unique key (ON CONFLICT in `createLink`), as the migrations make it.
    await q(
      `create unique index if not exists links_edge_uq on links (from_type, from_id, to_type, to_id, link_type)`
    );
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, executor, status, metadata, params, input_strategy, channel_spec, expected_outputs, stages, criteria, created_at, updated_at)
       values ($1, $2, $3, 'Package ideas', 'Package the bank', 'is-agent', 'active', '{}'::jsonb, '[]'::jsonb, '{"kind":"none"}'::jsonb, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, now(), now())`,
      [PLAYBOOK, CONTENT, OWNER]
    );
    // What a Synap AI choice is stored from: the IS agents registry row.
    await q(
      `insert into agents (id, name, agent_slug, active, owner_type) values ($1, 'Meta', 'meta', true, 'system')`,
      [randomUUID()]
    );
  }, 60_000);

  it("Content Studio signed in as the person (synap_acts_as person): the choice applies, no proposal", async () => {
    const body = await connect(OWNER, VERIFIED, RUN_CHOICE_GRANT);
    expect(body.synap_acts_as).toBe("person");
    const res = await putRunChoice(body.access_token);
    const answer = (await res.json()) as any;
    expect(res.status, JSON.stringify(answer)).toBe(200);
    expect(answer).toMatchObject({
      status: "applied",
      proposalId: null,
      runChoice: { stored: { executor: "is-agent" }, ask: false },
    });
    expect(await choiceEdges()).toEqual([{ from_type: "agent" }]);
    expect(h.runChoiceGate).toEqual([]);
  });

  it("an app that is not a Synap app, signed in as the person: the choice applies too", async () => {
    await q(
      `delete from links where link_type = 'assigned_to' and to_id = $1`,
      [PLAYBOOK]
    );
    const body = await connect(OWNER, UNVERIFIED, RUN_CHOICE_GRANT);
    expect(body.synap_acts_as).toBe("person");
    h.runChoiceGate.length = 0;
    const res = await putRunChoice(body.access_token);
    const answer = (await res.json()) as any;
    expect(res.status, JSON.stringify(answer)).toBe(200);
    expect(answer).toMatchObject({
      status: "applied",
      proposalId: null,
      runChoice: { stored: { executor: "is-agent" }, ask: false },
    });
    expect(await choiceEdges()).toEqual([{ from_type: "agent" }]);
    expect(h.runChoiceGate).toEqual([]);
  });
});
