/**
 * A REQUEST FOLLOWS THE ACCOUNT IT USES (`personal-proposal-targets.ts`,
 * @synap/database; `services/capabilities/run-account.ts`).
 *
 * A request that carries what one person's connection read, or whose approval
 * runs with one person's account, is that person's: the lists and the page
 * show it to them only (a space's members and a pod admin included), the
 * apply door runs it as nobody else, and the filing door is the only one that
 * says whose account a run uses.
 *
 * Real, on PGlite: the filing door (`createPendingProposal`) and its answer,
 * the list floor (`proposalUserFloor`), the access layer, the page
 * (`assertProposalVisibleTo`), the review ladder, a revision, the Hub's
 * request door and the apply door (`completeProposalApproval`).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const opened = vi.hoisted(() => ({
  db: undefined as Promise<{ db: unknown; client: unknown }> | undefined,
}));
vi.mock("@synap/database", async (importOriginal) => {
  // First: reading the package may ask for this mock again; the database is
  // opened once, whichever call comes first.
  const actual = await importOriginal<Record<string, unknown>>();
  opened.db ??= (async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const schema = await import("@synap/database/schema");
    const client = new PGlite();
    const db = drizzle(client, { schema });
    // PGlite is one connection, and a read on the pod's handle waits for an
    // open transaction to end: a revision reads who may decide through that
    // handle inside its own transaction (as on main), which would wait for
    // itself. A transaction runs on the same handle here.
    Object.assign(db, {
      transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db),
    });
    return { db, client };
  })();
  const { db, client } = await opened.db;
  return { ...actual, db, getDb: async () => db, pglite: client };
});

import * as database from "@synap/database";
import { and, db, eq, inArray, proposals } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  createPendingProposal,
  notifyProposalCreated,
} from "../../../utils/permission-check.js";
import { NotificationService } from "../../../notifications/NotificationService.js";
import {
  assertProposalVisibleTo,
  visibleProposalIds,
} from "../../../utils/proposal-visibility.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { proposalUserFloor } from "../scope-conditions.js";
import { completeProposalApproval } from "../apply-approval.js";
import { settlePersonalRequests } from "../../../services/proposals/settle-personal-requests.js";
import { mergeProposalRevision } from "../../../services/proposals/proposals-service.js";
import {
  WAITS_FOR_ACCOUNT_OWNER,
  waitsForAccountOwner,
} from "../../../services/proposals/waits-for-account-owner.js";
import { resolveViewerReviewVerdicts } from "../review-authority.js";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerProposalsRoutes } from "../../hub-protocol/rest/proposals.js";
import type { HubHono, HubVariables } from "../../hub-protocol/rest/_shared.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    };
  }
).pglite;
const q = (sql: string, params?: unknown[]) => client.query(sql, params);

/** Runs the pod. */
const ADMIN = randomUUID();
/** Connected her own account. */
const ANA = randomUUID();
/** Shares a space with Ana, and manages it. */
const BEN = randomUUID();
const PEOPLE = { ADMIN, ANA, BEN };
const [SHARED, POD_ADMIN] = [randomUUID(), randomUUID()];

/** Tools: one through the person's broker connection, one per person, one with its own key. */
const BROKER_TOOL = randomUUID();
const PER_PERSON_TOOL = randomUUID();
const KEY_TOOL = randomUUID();
/** The messaging provider's API, on ONE stored key that serves every account. */
const MESSAGING_TOOL = randomUUID();
/**
 * Verbs: a code verb that requires the per-person tool; built-ins that write
 * into the pod, read the person's own accounts, read a link, and one the
 * table does not know.
 */
const CODE_VERB = randomUUID();
const BUILTIN_VERB = randomUUID();
const ACCOUNTS_VERB = randomUUID();
const WEB_READ_VERB = randomUUID();
const UNKNOWN_BUILTIN = randomUUID();
const SCRIPT_SKILL = randomUUID();
const SEARCH_VERB = randomUUID();
const PLAIN_VERB = randomUUID();
const PER_RECORD_TOOL = randomUUID();
const LENS_READ_VERB = randomUUID();

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  for (const id of Object.values(PEOPLE)) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, system_slug) values ($1,'Shared',$3,null), ($2,'Pod admin',$4,'pod-admin')`,
    [SHARED, POD_ADMIN, ANA, ADMIN]
  );
  for (const [space, user, role] of [
    [SHARED, ANA, "editor"],
    [SHARED, BEN, "owner"],
    [POD_ADMIN, ADMIN, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, user, role]
    );
  for (const [id, name, ref, binding] of [
    [BROKER_TOOL, "mail", "nango://google-mail", "static"],
    [PER_PERSON_TOOL, "crm", null, "per_user"],
    [KEY_TOOL, "weather", `vault://${randomUUID()}`, "static"],
    [PER_RECORD_TOOL, "inbox", `vault://${randomUUID()}`, "per_entity"],
  ])
    await q(
      `insert into tools (id, created_by, name, kind, credential_ref, auth_binding) values ($1,$2,$3,'provider',$4,$5)`,
      [id, BEN, name, ref, binding]
    );
  await q(
    `insert into tools (id, created_by, name, kind, credential_ref, auth_binding, config) values ($1,$2,'messaging','provider',$3,'static',$4::jsonb)`,
    [
      MESSAGING_TOOL,
      BEN,
      `vault://${randomUUID()}`,
      JSON.stringify({ baseUrl: "https://api1.unipile.com:13111/api/v1" }),
    ]
  );
  for (const [owner, account] of [
    [ANA, "acc-ana"],
    [BEN, "acc-ben"],
  ])
    await q(
      `insert into messaging_accounts (id, user_id, provider, external_id) values ($1,$2,'linkedin',$3)`,
      [randomUUID(), owner, account]
    );
  await q(
    `insert into skills (id, user_id, name, kind) values ($1,$4,'script.run','code'), ($2,$4,'web.search','builtin'), ($3,$4,'plain.verb','declarative')`,
    [SCRIPT_SKILL, SEARCH_VERB, PLAIN_VERB, BEN]
  );
  await q(
    `insert into skills (id, user_id, name, kind) values ($1,$3,'crm.update','declarative'), ($2,$3,'entity.create','builtin'), ($4,$3,'messaging.accounts','builtin'), ($5,$3,'web.read','builtin'), ($6,$3,'not.a.known.verb','builtin'), ($7,$3,'entity.query','builtin')`,
    [
      CODE_VERB,
      BUILTIN_VERB,
      BEN,
      ACCOUNTS_VERB,
      WEB_READ_VERB,
      UNKNOWN_BUILTIN,
      LENS_READ_VERB,
    ]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values ($1,'skill',$2,'tool',$3,'requires')`,
    [randomUUID(), CODE_VERB, PER_PERSON_TOOL]
  );
});

/** File a run Ana's agent asks for, through the real door; the stored row. */
async function fileRun(
  targetId: string,
  data: Record<string, unknown>
): Promise<typeof proposals.$inferSelect> {
  let row: typeof proposals.$inferSelect | undefined;
  await db.transaction(async (tx) => {
    row = (await createPendingProposal(
      {
        userId: ANA,
        workspaceId: SHARED,
        targetType: "capability",
        targetId,
        proposalType: "capability.run",
        data,
      },
      tx as Parameters<typeof createPendingProposal>[1]
    )) as typeof proposals.$inferSelect;
  });
  return row!;
}

const accountOf = (row: { data: unknown }) =>
  (row.data as Record<string, unknown>).actsWithAccountOf;

/**
 * Who lists it, who opens its page, who reads it through the access layer,
 * who gets it from the page's batch twin.
 */
async function whoSees(id: string) {
  const seen: Record<string, [boolean, boolean, boolean, boolean]> = {};
  for (const [person, userId] of Object.entries(PEOPLE)) {
    const listed = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(and(eq(proposals.id, id), proposalUserFloor(userId)));
    const scoped = await db
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          inArray(proposals.id, [id]),
          scopedDb(AccessContext.operator({ userId })).predicate(proposals)
        )
      );
    const opens = await assertProposalVisibleTo(id, userId).then(
      () => true,
      () => false
    );
    const batch = (await visibleProposalIds([id], userId)).has(id);
    seen[person] = [listed.length === 1, opens, scoped.length === 1, batch];
  }
  return seen;
}

describe("the filing door reads whose account a run uses", () => {
  it("stamps the person for a tool through their broker connection, and for a verb that requires a per-person tool", async () => {
    const broker = await fileRun(BROKER_TOOL, {
      capabilityKind: "tool",
      capabilityId: BROKER_TOOL,
    });
    const verb = await fileRun(CODE_VERB, { skillId: CODE_VERB });
    expect(accountOf(broker)).toBe(ANA);
    expect(accountOf(verb)).toBe(ANA);
  });

  it("stamps the person for a connection they picked, even on a tool with its own key", async () => {
    const picked = await fileRun(KEY_TOOL, {
      capabilityKind: "tool",
      capabilityId: KEY_TOOL,
      connectionSelector: { connectionId: randomUUID() },
    });
    expect(accountOf(picked)).toBe(ANA);
  });

  it("reads a built-in by the one table: the person's for their accounts, for a named reader, and for a verb it does not know", async () => {
    const accounts = await fileRun(ACCOUNTS_VERB, { skillId: ACCOUNTS_VERB });
    const named = await fileRun(WEB_READ_VERB, {
      skillId: WEB_READ_VERB,
      parameters: { url: "https://example.org", reader: randomUUID() },
    });
    const own = await fileRun(WEB_READ_VERB, {
      skillId: WEB_READ_VERB,
      parameters: { url: "https://example.org" },
    });
    const unknown = await fileRun(UNKNOWN_BUILTIN, {
      skillId: UNKNOWN_BUILTIN,
    });
    expect(accountOf(accounts)).toBe(ANA);
    expect(accountOf(named)).toBe(ANA);
    expect(accountOf(own)).toBeNull();
    expect(accountOf(unknown)).toBe(ANA);
    // A read in her lens hands back what she can see.
    const lensRead = await fileRun(LENS_READ_VERB, { skillId: LENS_READ_VERB });
    expect(accountOf(lensRead)).toBe(ANA);
  });

  it("reads a messaging provider's call by the account it names: its holder's, else the asker's, never nobody's", async () => {
    const call = (path: string, method = "POST") =>
      fileRun(MESSAGING_TOOL, {
        capabilityKind: "tool",
        capabilityId: MESSAGING_TOOL,
        method,
        path,
      });
    // Ana's own account.
    const hers = await call("/acc-ana/chats");
    expect(accountOf(hers)).toBe(ANA);
    expect(waitsForAccountOwner(hers, ANA)).toBeUndefined();
    // Ben's account, asked for by Ana: it would act on Ben's, so it is Ben's,
    // and the answer to her filing says it waits for him.
    const bens = await call("/acc-ben/chats");
    expect(accountOf(bens)).toBe(BEN);
    expect(waitsForAccountOwner(bens, ANA)).toBe(WAITS_FOR_ACCOUNT_OWNER);
    expect(waitsForAccountOwner(bens, BEN)).toBeUndefined();
    // An account nobody here holds, the account list, no account named.
    expect(accountOf(await call("/acc-unknown/chats"))).toBe(ANA);
    expect(accountOf(await call("/accounts", "GET"))).toBe(ANA);
    expect(accountOf(await call("/auth/hosted"))).toBe(ANA);
  });

  it("counts as the person's whatever is not proven nobody's", async () => {
    const asTool = (id: string, extra: Record<string, unknown> = {}) =>
      fileRun(id, { capabilityKind: "tool", capabilityId: id, ...extra });
    // A verb or a tool that cannot be read.
    expect(accountOf(await fileRun(randomUUID(), {}))).toBe(ANA);
    expect(
      accountOf(await fileRun(SCRIPT_SKILL, { capabilityId: "a-name" }))
    ).toBe(ANA);
    expect(accountOf(await asTool(randomUUID()))).toBe(ANA);
    // A code skill, which may call what it never declares.
    expect(
      accountOf(await fileRun(SCRIPT_SKILL, { skillId: SCRIPT_SKILL }))
    ).toBe(ANA);
    // A key per record, and a pick by the record it is for.
    expect(accountOf(await asTool(PER_RECORD_TOOL))).toBe(ANA);
    expect(
      accountOf(
        await asTool(KEY_TOOL, {
          connectionSelector: { contextObjectId: randomUUID() },
        })
      )
    ).toBe(ANA);
    // A search on the person's own provider.
    expect(
      accountOf(await fileRun(SEARCH_VERB, { skillId: SEARCH_VERB }))
    ).toBe(ANA);
    // A declarative verb that reaches no tool: proven nobody's.
    expect(
      accountOf(await fileRun(PLAIN_VERB, { skillId: PLAIN_VERB }))
    ).toBeNull();
  });

  it("records nobody's account for a tool with its own key or a builtin verb", async () => {
    const key = await fileRun(KEY_TOOL, {
      capabilityKind: "tool",
      capabilityId: KEY_TOOL,
    });
    const builtin = await fileRun(BUILTIN_VERB, { skillId: BUILTIN_VERB });
    // Read, and nobody's: `null`, never absent (absent is "not read yet").
    expect(accountOf(key)).toBeNull();
    expect(accountOf(builtin)).toBeNull();
  });

  it("drops a value the caller wrote into the request itself", async () => {
    let row: { data: unknown } | undefined;
    await db.transaction(async (tx) => {
      row = (await createPendingProposal(
        {
          userId: ANA,
          workspaceId: SHARED,
          targetType: "entity",
          targetId: randomUUID(),
          proposalType: "create",
          data: { title: "a note", actsWithAccountOf: BEN },
        },
        tx as Parameters<typeof createPendingProposal>[1]
      )) as { data: unknown };
    });
    expect(row!.data as object).not.toHaveProperty("actsWithAccountOf");
  });
});

describe("a request that follows one person's account", () => {
  it("in a shared space, is seen by that person only, not by the space's owner", async () => {
    const theirs = await fileRun(BROKER_TOOL, {
      capabilityKind: "tool",
      capabilityId: BROKER_TOOL,
    });
    const ordinary = await fileRun(KEY_TOOL, {
      capabilityKind: "tool",
      capabilityId: KEY_TOOL,
    });
    expect(await whoSees(theirs.id)).toEqual({
      ADMIN: [false, false, false, false],
      ANA: [true, true, true, true],
      BEN: [false, false, false, false],
    });
    // The rule is about the account, not the kind of request.
    expect((await whoSees(ordinary.id)).BEN).toEqual([true, true, true, true]);
  });

  it("a connection's import in no space is seen by its person only, not by a pod admin", async () => {
    const [imported, plain] = [randomUUID(), randomUUID()];
    for (const [id, data] of [
      [
        imported,
        {
          operations: [],
          connectionSync: { connectionId: "c-1", kinds: ["event"] },
        },
      ],
      // As its filing door reads it: nothing of anybody's own.
      [plain, { operations: [], actsWithAccountOf: null }],
    ] as const)
      await q(
        `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id)
         values ($1,null,'pending','capture.graph','entity',$2,$3::jsonb,$4,$4)`,
        [id, randomUUID(), JSON.stringify(data), ANA]
      );
    expect(await whoSees(imported)).toEqual({
      ADMIN: [false, false, false, false],
      ANA: [true, true, true, true],
      BEN: [false, false, false, false],
    });
    // An import with no connection behind it stays the pod admin's to see.
    expect((await whoSees(plain)).ADMIN).toEqual([true, true, true, true]);
  });

  it("is never applied as another person", async () => {
    const theirs = await fileRun(BROKER_TOOL, {
      capabilityKind: "tool",
      capabilityId: BROKER_TOOL,
    });
    await expect(
      completeProposalApproval(
        {
          proposal: theirs,
          userId: BEN,
          input: { proposalId: theirs.id },
          ctx: { db, authenticated: true, userId: BEN } as never,
        },
        null
      )
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Proposal not found",
    });
    const [after] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, theirs.id));
    expect(after?.status).toBe("pending");
  });

  it("waiting with no reading of its account, is judged as its person's until read; the page reads it with the filing door's function, and the list then agrees", async () => {
    const [theirs, ordinary] = [randomUUID(), randomUUID()];
    for (const [id, tool] of [
      [theirs, BROKER_TOOL],
      [ordinary, KEY_TOOL],
    ])
      await q(
        `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id)
         values ($1,$2,'pending','capability.run','capability',$3,$4::jsonb,$5,$5)`,
        [
          id,
          SHARED,
          tool,
          JSON.stringify({ capabilityKind: "tool", capabilityId: tool }),
          ANA,
        ]
      );
    const listed = async (id: string, userId: string) =>
      (
        await db
          .select({ id: proposals.id })
          .from(proposals)
          .where(and(eq(proposals.id, id), proposalUserFloor(userId)))
      ).length === 1;
    // Unread: the list keeps both to Ana.
    expect(await listed(ordinary, BEN)).toBe(false);
    // The space's owner opens the page: each is read, and judged on the reading.
    const opens = (id: string) =>
      assertProposalVisibleTo(id, BEN).then(
        () => true,
        () => false
      );
    expect(await opens(ordinary)).toBe(true);
    expect(await opens(theirs)).toBe(false);
    // The reading is stored, so the list now gives the same answers.
    expect(await listed(ordinary, BEN)).toBe(true);
    expect(await listed(theirs, BEN)).toBe(false);
    const [stored] = await db
      .select({ data: proposals.data })
      .from(proposals)
      .where(eq(proposals.id, theirs));
    expect(accountOf(stored!)).toBe(ANA);
  });
});

describe("a personal request nobody can decide", () => {
  it("is never ended for it: a pod admin sees it exists when its person left the pod or is an agent with no person; one of an agent with a person is handed to them", async () => {
    const [LEFT, LONE_AGENT, ANAS_AGENT] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$4,'human',null), ($2,$5,'agent',null), ($3,$6,'agent',$7)`,
      [
        LEFT,
        LONE_AGENT,
        ANAS_AGENT,
        `${LEFT}@x.test`,
        `${LONE_AGENT}@x.test`,
        `${ANAS_AGENT}@x.test`,
        ANA,
      ]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role, removed_at) values ($1,$2,'member', now())`,
      [randomUUID(), LEFT]
    );
    const message = async (subject: string) => {
      const id = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id)
         values ($1,null,'pending','messaging.external.send','messaging',$2,'{}'::jsonb,$3,$3)`,
        [id, randomUUID(), subject]
      );
      return id;
    };
    const ids = {
      left: await message(LEFT),
      loneAgent: await message(LONE_AGENT),
      agentWithPerson: await message(ANAS_AGENT),
      ana: await message(ANA),
    };
    await settlePersonalRequests();
    const rows = await db
      .select({
        id: proposals.id,
        status: proposals.status,
        data: proposals.data,
      })
      .from(proposals)
      .where(inArray(proposals.id, Object.values(ids)));
    const by = new Map(rows.map((r) => [r.id, r]));
    expect(by.get(ids.left)?.status).toBe("pending");
    expect(by.get(ids.loneAgent)?.status).toBe("pending");
    // Nobody left to decide them: a pod admin sees they exist, to refuse them;
    // a member does not.
    for (const id of [ids.left, ids.loneAgent]) {
      expect((await whoSees(id)).ADMIN).toEqual([true, true, true, true]);
      expect((await whoSees(id)).BEN).toEqual([false, false, false, false]);
    }
    expect(by.get(ids.agentWithPerson)?.status).toBe("pending");
    expect(accountOf(by.get(ids.agentWithPerson)!)).toBe(ANA);
    expect(by.get(ids.ana)?.status).toBe("pending");
    // Handed to her, Ana now opens it.
    await expect(
      assertProposalVisibleTo(ids.agentWithPerson, ANA)
    ).resolves.toBeUndefined();
  });
});

describe("a run whose account was never read", () => {
  it("stays its person's after it is decided, until the sweep reads it", async () => {
    const [nobodys, hers] = [randomUUID(), randomUUID()];
    for (const [id, tool] of [
      [nobodys, KEY_TOOL],
      [hers, BROKER_TOOL],
    ])
      await q(
        `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id)
         values ($1,$2,'rejected','capability.run','capability',$3,$4::jsonb,$5,$5)`,
        [
          id,
          SHARED,
          tool,
          JSON.stringify({ capabilityKind: "tool", capabilityId: tool }),
          ANA,
        ]
      );
    const listedToBen = async (id: string) =>
      (
        await db
          .select({ id: proposals.id })
          .from(proposals)
          .where(and(eq(proposals.id, id), proposalUserFloor(BEN)))
      ).length === 1;
    // Decided, never read: still Ana's.
    expect(await listedToBen(nobodys)).toBe(false);
    expect(await listedToBen(hers)).toBe(false);
    await settlePersonalRequests();
    // Read now: nobody's account is the space's again; hers stays hers.
    expect(await listedToBen(nobodys)).toBe(true);
    expect(await listedToBen(hers)).toBe(false);
    const [row] = await db
      .select({ status: proposals.status, data: proposals.data })
      .from(proposals)
      .where(eq(proposals.id, nobodys));
    expect(row!.status).toBe("rejected");
    expect(accountOf(row!)).toBeNull();
  });
});

describe("the notice of a request on someone's account", () => {
  it("goes to the account's holder, not to who asked", async () => {
    const told = vi
      .spyOn(NotificationService, "fromProposal")
      .mockResolvedValue(undefined);
    const input = {
      userId: ANA,
      workspaceId: SHARED,
      targetType: "capability",
      targetId: MESSAGING_TOOL,
      proposalType: "capability.run",
      data: {
        capabilityKind: "tool",
        capabilityId: MESSAGING_TOOL,
        path: "/acc-ben/chats",
      },
    };
    let row: typeof proposals.$inferSelect | undefined;
    await db.transaction(async (tx) => {
      row = (await createPendingProposal(
        input,
        tx as Parameters<typeof createPendingProposal>[1]
      )) as typeof proposals.$inferSelect;
    });
    await notifyProposalCreated(row!, input);
    expect(told).toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: row!.id, userId: BEN })
    );
    expect(told).not.toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: row!.id, userId: ANA })
    );
    told.mockRestore();
  });
});

describe("the person of a personal request", () => {
  it("always decides it, under an admins-only policy too; its space's owner never does", async () => {
    const STRICT = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Strict',$2,$3::jsonb)`,
      [
        STRICT,
        BEN,
        JSON.stringify({
          aiGovernance: { proposalApprovalPolicy: "admins_only" },
        }),
      ]
    );
    for (const [user, role] of [
      [BEN, "owner"],
      [ANA, "editor"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), STRICT, user, role]
      );
    let row: typeof proposals.$inferSelect | undefined;
    await db.transaction(async (tx) => {
      row = (await createPendingProposal(
        {
          userId: ANA,
          workspaceId: STRICT,
          targetType: "capability",
          targetId: BROKER_TOOL,
          proposalType: "capability.run",
          data: { capabilityKind: "tool", capabilityId: BROKER_TOOL },
        },
        tx as Parameters<typeof createPendingProposal>[1]
      )) as typeof proposals.$inferSelect;
    });
    const decides = async (userId: string) =>
      (
        await resolveViewerReviewVerdicts({
          userId,
          roster: true,
          rows: [row!],
        })
      ).get(row!.id)?.viewerCanReview;
    // An editor, under admins only: hers all the same.
    expect(await decides(ANA)).toBe(true);
    // The space's owner, whom the policy names: not theirs.
    expect(await decides(BEN)).toBe(false);
  });
});

describe("a request whose type runs with its person's account", () => {
  it("is that person's whatever target it names", async () => {
    const shapes = [
      ["messaging.external.send", "entity"],
      ["provider.action", "entity"],
      // A capability run in its other form, with no reading of its account.
      ["run", "capability"],
    ] as const;
    for (const [type, target] of shapes) {
      const id = randomUUID();
      // The run names a tool on her broker connection: read, it stays hers.
      const run = type === "run";
      await q(
        `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, subject_user_id)
         values ($1,$2,'pending',$3,$4,$5,$6::jsonb,$7,$7)`,
        [
          id,
          SHARED,
          type,
          target,
          run ? BROKER_TOOL : randomUUID(),
          JSON.stringify(
            run ? { capabilityKind: "tool", capabilityId: BROKER_TOOL } : {}
          ),
          ANA,
        ]
      );
      expect(await whoSees(id), `${target}/${type}`).toEqual({
        ADMIN: [false, false, false, false],
        ANA: [true, true, true, true],
        BEN: [false, false, false, false],
      });
    }
  });

  it("is refused at the Hub's request door on any other target", async () => {
    const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    hub.use("*", async (c, next) => {
      c.set("userId", ANA);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerProposalsRoutes(hub);
    for (const proposalType of [
      "messaging.external.send",
      "provider.action",
      "capability.run",
    ]) {
      const res = await hub.request("/proposals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetType: "entity",
          targetId: randomUUID(),
          proposalType,
          workspaceId: SHARED,
          data: { body: "hello" },
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { code?: string };
      expect({ status: res.status, code: json.code }, proposalType).toEqual({
        status: 400,
        code: "REQUEST_TYPE_TARGET_MISMATCH",
      });
    }
  });

  it("filed on the older name of its target, a send is taken, stored on the current one, and is its person's alone", async () => {
    const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
    hub.use("*", async (c, next) => {
      c.set("userId", ANA);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerProposalsRoutes(hub);
    const res = await hub.request("/proposals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        targetType: "messaging_conversation",
        targetId: randomUUID(),
        proposalType: "messaging.external.send",
        workspaceId: SHARED,
        data: { threadId: randomUUID(), body: "hello" },
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      code?: string;
    };
    expect({ status: res.status, code: json.code }).toEqual({
      status: 200,
      code: undefined,
    });
    const [stored] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, json.id!));
    // The Hub's full answer, when the row is not in this suite's database.
    expect(stored?.targetType, JSON.stringify(json)).toBe("messaging");
    expect(await whoSees(json.id!)).toEqual({
      ADMIN: [false, false, false, false],
      ANA: [true, true, true, true],
      BEN: [false, false, false, false],
    });
  });
});

describe("whose account a run uses, once it is revised", () => {
  const fileOn = (path: string) =>
    fileRun(MESSAGING_TOOL, {
      capabilityKind: "tool",
      capabilityId: MESSAGING_TOOL,
      method: "POST",
      path,
    });

  it("is read again by the revision: moved to another account, the request is that person's", async () => {
    const run = await fileOn("/acc-ana/chats");
    expect(accountOf(run)).toBe(ANA);
    await mergeProposalRevision({
      proposalId: run.id,
      patch: { kind: "envelope", fields: { path: "/acc-ben/chats" } },
      actorId: ANA,
    });
    const [after] = await db
      .select({ data: proposals.data })
      .from(proposals)
      .where(eq(proposals.id, run.id));
    expect(accountOf(after!)).toBe(BEN);
  });

  it("is read again at apply: not the one the request showed, nothing runs", async () => {
    const run = await fileOn("/acc-ana/chats");
    // What it says changed under it, and its reading did not follow.
    await q(
      `update proposals set data = jsonb_set(data, '{path}', '"/acc-ben/chats"') where id = $1`,
      [run.id]
    );
    const [row] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, run.id));
    await expect(
      completeProposalApproval(
        {
          proposal: row!,
          userId: ANA,
          input: { proposalId: run.id },
          ctx: { db, authenticated: true, userId: ANA } as never,
        },
        null
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const [still] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, run.id));
    expect(still?.status).toBe("pending");
  });

  it("shown as nobody's, now on the approver's own account: nothing runs, asked again", async () => {
    const run = await fileOn("/acc-ana/chats");
    // Shown as using nobody's account; read again, it uses hers.
    await q(
      `update proposals set data = jsonb_set(data, '{actsWithAccountOf}', 'null'::jsonb) where id = $1`,
      [run.id]
    );
    const [row] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, run.id));
    await expect(
      completeProposalApproval(
        {
          proposal: row!,
          userId: ANA,
          input: { proposalId: run.id },
          ctx: { db, authenticated: true, userId: ANA } as never,
        },
        null
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const [still] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, run.id));
    expect(still?.status).toBe("pending");
  });
});

describe("a failed run revised to another account and reopened", () => {
  it("is told apart from a waiting twin by its new person", async () => {
    const AGENT = randomUUID();
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
      [AGENT, `${AGENT}@x.test`, ANA]
    );
    const fileAs = async (path: string) => {
      let row: typeof proposals.$inferSelect | undefined;
      await db.transaction(async (tx) => {
        row = (await createPendingProposal(
          {
            userId: ANA,
            agentUserId: AGENT,
            workspaceId: SHARED,
            targetType: "capability",
            targetId: MESSAGING_TOOL,
            proposalType: "capability.run",
            data: {
              capabilityKind: "tool",
              capabilityId: MESSAGING_TOOL,
              method: "POST",
              path,
            },
          },
          tx as Parameters<typeof createPendingProposal>[1]
        )) as typeof proposals.$inferSelect;
      });
      return row!;
    };
    // Waiting: the call on Ben's account, Ben's request.
    const twin = await fileAs("/acc-ben/chats");
    expect(accountOf(twin)).toBe(BEN);
    // Failed: the call on Ana's account; revised to Ben's, it reopens as the
    // very request already waiting for Ben, so it is refused as its twin.
    const failed = await fileAs("/acc-ana/chats");
    expect(accountOf(failed)).toBe(ANA);
    await q(`update proposals set status = 'approval_failed' where id = $1`, [
      failed.id,
    ]);
    await expect(
      mergeProposalRevision({
        proposalId: failed.id,
        patch: { kind: "envelope", fields: { path: "/acc-ben/chats" } },
        actorId: ANA,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const [still] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, failed.id));
    expect(still?.status).toBe("approval_failed");
  });
});
