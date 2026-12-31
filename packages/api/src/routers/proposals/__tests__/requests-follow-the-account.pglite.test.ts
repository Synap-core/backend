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
 * Real, on PGlite: the filing door (`createPendingProposal`), the list floor
 * (`proposalUserFloor`), the access layer, the page (`assertProposalVisibleTo`)
 * and the apply door (`completeProposalApproval`). Not covered: production
 * Postgres.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

vi.mock("@synap/database", async (importOriginal) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});

import * as database from "@synap/database";
import { and, db, eq, inArray, proposals } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { createPendingProposal } from "../../../utils/permission-check.js";
import {
  assertProposalVisibleTo,
  visibleProposalIds,
} from "../../../utils/proposal-visibility.js";
import { AccessContext, scopedDb } from "../../../access/index.js";
import { proposalUserFloor } from "../scope-conditions.js";
import { completeProposalApproval } from "../apply-approval.js";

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
/** Verbs: a code verb that requires the per-person tool, and a builtin. */
const CODE_VERB = randomUUID();
const BUILTIN_VERB = randomUUID();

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
  ])
    await q(
      `insert into tools (id, created_by, name, kind, credential_ref, auth_binding) values ($1,$2,$3,'provider',$4,$5)`,
      [id, BEN, name, ref, binding]
    );
  await q(
    `insert into skills (id, user_id, name, kind) values ($1,$3,'crm.update','code'), ($2,$3,'note.create','builtin')`,
    [CODE_VERB, BUILTIN_VERB, BEN]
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

  it("stamps nobody for a tool with its own key or a builtin verb", async () => {
    const key = await fileRun(KEY_TOOL, {
      capabilityKind: "tool",
      capabilityId: KEY_TOOL,
    });
    const builtin = await fileRun(BUILTIN_VERB, { skillId: BUILTIN_VERB });
    expect(accountOf(key)).toBeUndefined();
    expect(accountOf(builtin)).toBeUndefined();
  });

  it("drops a value the caller wrote into the request itself", async () => {
    const forged = await fileRun(KEY_TOOL, {
      capabilityKind: "tool",
      capabilityId: KEY_TOOL,
      actsWithAccountOf: BEN,
    });
    expect(accountOf(forged)).toBeUndefined();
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
      [plain, { operations: [] }],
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
});
