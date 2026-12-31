/**
 * THE INSTALL RUNG on PGlite (finding 15f4851e): the real fact resolvers
 * (one proposal: `computeCanReviewApproval`; a page: `resolveViewerReviewVerdicts`)
 * and the real ladder, over real `users` / `workspaces` / `workspace_members`
 * rows. Only the db handle and the pod-admin check are stubbed.
 *
 * The member owns a space (any member may create one) and owns an agent. The
 * rows that discriminate are the ones the ladder admitted before the fix:
 *   - their agent's pod-wide install (an agent template) filed INTO their
 *     space: the space-owner rung admitted them;
 *   - their agent's `installation/request` that adds a catalog capability
 *     (pod-wide): the agent-owner rung admitted them;
 *   - a re-target of their pod-wide install into their space, judged without
 *     its type: the owner rung admitted them.
 * A pod admin who is not a member of the space decides each of them (the
 * resolver reads `isPodAdmin` for a space install too); the member still
 * decides an install that stays in their space.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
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
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  assertCanRetargetProposalDestination,
  computeCanReviewApproval,
  resolveViewerReviewVerdicts,
} from "../review-authority.js";

const ADMIN = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();
const WS_OWN = randomUUID();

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

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  h.admins.add(ADMIN);
  for (const [id, type, createdBy] of [
    [ADMIN, "human", null],
    [MEMBER, "human", null],
    [AGENT, "agent", MEMBER],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, $3, $4)`,
      [id, `${id}@x.test`, type, createdBy]
    );
  // The member created this space: they own it. The admin is not in it.
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Mine', $2)`,
    [WS_OWN, MEMBER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS_OWN, MEMBER]
  );
});

type Row = {
  id: string;
  workspaceId: string | null;
  data: unknown;
  agentUserId: string | null;
  targetType: string;
  targetId: string | null;
  sessionId: string | null;
  subjectUserId: string | null;
  createdBy: string | null;
  proposalType: string | null;
};

const install = (workspaceId: string | null, data: unknown): Row => ({
  id: randomUUID(),
  workspaceId,
  data,
  agentUserId: AGENT,
  targetType: "capability",
  targetId: `market:${(data as { kind: string }).kind}:x`,
  sessionId: null,
  subjectUserId: null,
  createdBy: null,
  proposalType: "capability.install",
});

const AGENT_TEMPLATE_IN_SPACE = install(WS_OWN, {
  slug: "x",
  kind: "agent",
  sourceId: MEMBER,
});
const POD_CAPABILITY_IN_SPACE = install(WS_OWN, {
  slug: "x",
  kind: "capability",
  installReach: "pod",
  sourceId: MEMBER,
});
const SPACE_CAPABILITY_IN_SPACE = install(WS_OWN, {
  slug: "x",
  kind: "capability",
  installReach: "space",
  sourceId: MEMBER,
});
const CATALOG_REQUEST: Row = {
  id: randomUUID(),
  workspaceId: null,
  data: { data: { capabilityKey: "x", catalog: { slug: "x", name: "X" } } },
  agentUserId: AGENT,
  targetType: "installation",
  targetId: randomUUID(),
  sessionId: null,
  subjectUserId: null,
  createdBy: null,
  proposalType: "request",
};

// Template installs (finding e5d12f7d; founder, 8 Dec 2026: "It is a
// request: a pod admin approves it"): the rows the gate's template rung and
// an agent file, as the approve executor reads them.
const CRM = {
  name: "CRM",
  definition: { profiles: [{ slug: "deal" }], _meta: { slug: "crm" } },
  packageSlug: "crm",
  templateId: "crm",
  source: "packages.apply",
};
const workspaceRow = (over: Partial<Row>): Row => ({
  id: randomUUID(),
  workspaceId: null,
  data: { data: CRM },
  agentUserId: null,
  targetType: "workspace",
  targetId: null,
  sessionId: null,
  subjectUserId: null,
  createdBy: null,
  proposalType: "create",
  ...over,
});
const MEMBER_TEMPLATE_REQUEST = workspaceRow({
  data: { data: { ...CRM, sourceId: MEMBER } },
});
const AGENT_TEMPLATE_CREATE = workspaceRow({ agentUserId: AGENT });
const TEMPLATE_UPDATE_OF_OWN_SPACE = workspaceRow({
  workspaceId: WS_OWN,
  proposalType: "update",
  agentUserId: AGENT,
  data: {
    data: { ...CRM, id: WS_OWN, operation: "template_update" },
  },
});
const ADOPT_IN_OWN_SPACE = workspaceRow({
  workspaceId: WS_OWN,
  proposalType: "adopt",
  agentUserId: AGENT,
  data: { workspaceId: WS_OWN, templateSlug: "crm" },
});
const AGENT_PLAIN_CREATE = workspaceRow({
  agentUserId: AGENT,
  data: { data: { name: "Scratch", definition: {} } },
});

const verdict = async (proposal: Row, userId: string) =>
  (
    await computeCanReviewApproval({
      proposal,
      userId,
      roster: true,
      purpose: "approve",
    })
  ).allowed;

describe("the install rung on real facts", () => {
  it.each([
    [
      "an agent template filed into the member's own space",
      AGENT_TEMPLATE_IN_SPACE,
    ],
    ["a pod-reaching capability filed into it", POD_CAPABILITY_IN_SPACE],
    ["an installation request that adds a catalog capability", CATALOG_REQUEST],
  ])(
    "%s: the member is refused, a pod admin outside the space decides",
    async (_n, row) => {
      expect(await verdict(row, MEMBER)).toBe(false);
      expect(await verdict(row, ADMIN)).toBe(true);
    }
  );

  it("the member still decides an install that stays in their space", async () => {
    expect(await verdict(SPACE_CAPABILITY_IN_SPACE, MEMBER)).toBe(true);
    expect(await verdict(SPACE_CAPABILITY_IN_SPACE, ADMIN)).toBe(true);
  });

  it("the page verdicts (proposals.list) agree with the mutation", async () => {
    const rows = [
      AGENT_TEMPLATE_IN_SPACE,
      POD_CAPABILITY_IN_SPACE,
      SPACE_CAPABILITY_IN_SPACE,
      CATALOG_REQUEST,
    ];
    for (const userId of [MEMBER, ADMIN]) {
      const page = await resolveViewerReviewVerdicts({
        userId,
        roster: true,
        rows,
      });
      for (const row of rows) {
        expect(page.get(row.id)?.viewerCanReview, `${userId} ${row.id}`).toBe(
          await verdict(row, userId)
        );
      }
    }
  });

  it("a re-target of a pod-wide install into the member's space is refused to them", async () => {
    const podWide = {
      ...AGENT_TEMPLATE_IN_SPACE,
      workspaceId: null,
      subjectUserId: MEMBER,
      createdBy: MEMBER,
    };
    await expect(
      assertCanRetargetProposalDestination({
        proposal: podWide,
        destWorkspaceId: WS_OWN,
        userId: MEMBER,
        roster: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // The pod admin decides it, and moves it where they may file one too.
    const moved = () =>
      assertCanRetargetProposalDestination({
        proposal: podWide,
        destWorkspaceId: WS_OWN,
        userId: ADMIN,
        roster: true,
      });
    await expect(moved()).rejects.toMatchObject({ code: "FORBIDDEN" });
    const seat = randomUUID();
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [seat, WS_OWN, ADMIN]
    );
    try {
      await expect(moved()).resolves.toBeUndefined();
    } finally {
      await q(`delete from workspace_members where id = $1`, [seat]);
    }
  });

  it("an install proposal judged without its type still gets the strict verdict", async () => {
    const untyped = { ...AGENT_TEMPLATE_IN_SPACE, proposalType: null };
    expect(
      (
        await computeCanReviewApproval({
          proposal: untyped,
          userId: MEMBER,
          roster: true,
          purpose: "reject",
        })
      ).allowed
    ).toBe(false);
  });
});

describe("template installs on the install rung, on real facts", () => {
  it.each([
    ["the member's own template request", MEMBER_TEMPLATE_REQUEST],
    ["their agent's template install", AGENT_TEMPLATE_CREATE],
    [
      "their agent's template update of the member's own space",
      TEMPLATE_UPDATE_OF_OWN_SPACE,
    ],
    ["their agent's adopt in the member's own space", ADOPT_IN_OWN_SPACE],
  ])(
    "%s: the member is refused, a pod admin outside the space decides",
    async (_n, row) => {
      expect(await verdict(row, MEMBER)).toBe(false);
      expect(await verdict(row, ADMIN)).toBe(true);
    }
  );

  it("a plain create by their agent stays theirs to decide", async () => {
    expect(await verdict(AGENT_PLAIN_CREATE, MEMBER)).toBe(true);
  });

  it("the page verdicts (proposals.list) agree with the mutation", async () => {
    const rows = [
      MEMBER_TEMPLATE_REQUEST,
      AGENT_TEMPLATE_CREATE,
      TEMPLATE_UPDATE_OF_OWN_SPACE,
      ADOPT_IN_OWN_SPACE,
      AGENT_PLAIN_CREATE,
    ];
    for (const userId of [MEMBER, ADMIN]) {
      const page = await resolveViewerReviewVerdicts({
        userId,
        roster: true,
        rows,
      });
      for (const row of rows) {
        expect(page.get(row.id)?.viewerCanReview, `${userId} ${row.id}`).toBe(
          await verdict(row, userId)
        );
      }
    }
  });
});
