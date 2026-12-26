/**
 * AN AGENT'S CHANGE TO A ROLE'S FIELDS CAN BE UNDONE (finding 995bc144): the
 * notes of a lead live on the role, not on the record. The change went ahead
 * as one that can be undone, but nothing recorded what it replaced.
 *
 * Real, on PGlite: `entities.updateFacet`, the undo record it stamps on its
 * receipt, the approval executor, `proposals.revert` and `proposals.get`.
 * Stubbed: the gate (it names a receipt), who may review, realtime, audit.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const mocked = {
    ...(await importOriginal<Record<string, unknown>>()),
    getDb: async () => holder.db,
    // Hookless: the realtime fan-out is not under test.
    eventRepository: { append: async () => undefined },
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../../../__tests__/owed-facts.js")).stubOwedFacts(),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
}));
vi.mock("../review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logEvent: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { checkPermissionOrPropose } from "../../../utils/permission-check.js";
import { entitiesRouter } from "../../entities.js";
import { proposalsRouter } from "../../proposals.js";
import { proposalExecRegistry } from "../execution-registry.js";
import { registerEntityExecutors } from "../executors/entity.js";
import {
  ROLE_FIELD_CHANGED,
  ROLE_NOT_YOURS_TO_CHANGE,
} from "../../../services/proposals/role-content-redaction.js";
import { computeCanReviewApproval } from "../review-authority.js";
import { revertableForRow } from "../revert.js";

const [ME, NEIGHBOUR] = [randomUUID(), randomUUID()];
/** My agent: it makes the changes, as a real receipt names it. */
const AGENT = randomUUID();
/** The role is given in SALES; the neighbour is in the company's other space. */
const [SALES, WORK] = [randomUUID(), randomUUID()];
const [COMPANY, LEAD] = [randomUUID(), randomUUID()];
const WORDS = "Met at the Lyon fair. Two shops.";

const client = new PGlite();
const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await client.query<T>(sql, params)).rows;

const as = (userId: string, workspaceId: string | null) =>
  ({ db: holder.db, authenticated: true, userId, workspaceId }) as never;

let company: string;
let role: string;

const receiptRow = async (id: string) =>
  (await q(`select * from proposals where id = $1`, [id]))[0]!;
const fields = async (): Promise<Record<string, unknown>> =>
  (await q(`select properties from entity_facets where id = $1`, [role]))[0]!
    .properties;

async function receipt(
  status: string,
  proposalType: string,
  properties: object,
  space: string | null = SALES
): Promise<string> {
  const id = randomUUID();
  const change = { entityId: company, facetId: role, properties };
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, data, created_by, agent_user_id, subject_user_id)
     values ($1,$2,$3,'facet',$4,$5,$6::jsonb,$7,$8,$9)`,
    [
      id,
      status,
      proposalType,
      company,
      space,
      JSON.stringify(
        status === "pending"
          ? { changeType: "update", targetType: "facet", data: change }
          : { ...change, _autoApprove: {} }
      ),
      AGENT,
      AGENT,
      ME,
    ]
  );
  return id;
}

/** The agent's change, which the gate lets go ahead under a receipt. */
async function agentWrites(
  properties: object,
  space: string | null = SALES
): Promise<string> {
  const id = await receipt("auto_approved", "facet.update", properties, space);
  vi.mocked(checkPermissionOrPropose).mockResolvedValueOnce({
    granted: true,
    autoApprovedProposalId: id,
  } as never);
  await entitiesRouter
    .createCaller(as(ME, space))
    .updateFacet({ facetId: role, properties, source: "ai" } as never);
  return id;
}

const undo = (proposalId: string) =>
  proposalsRouter
    .createCaller(as(ME, SALES))
    .revert({ proposalId }) as Promise<{
    success: boolean;
    skipped?: Array<{ key?: string; reason: string }>;
  }>;

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  holder.db = drizzle(client, { schema });
  registerEntityExecutors();
  for (const u of [ME, NEIGHBOUR]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@x.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), u]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, `${AGENT}@x.test`, ME]
  );
  for (const [space, members] of [
    [SALES, [ME]],
    [WORK, [ME, NEIGHBOUR]],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'A space',$2,'{"workspaceVisibility":"private"}'::jsonb)`,
      [space, ME]
    );
    for (const u of members)
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), space, u]
      );
  }
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active, applicable_kinds) values
       ($1,'company','Company','system','kind','pod',true,null),
       ($2,'lead','Lead','shared','role','pod',true,array['company'])`,
    [COMPANY, LEAD]
  );
});

beforeEach(async () => {
  await q(`delete from proposals`);
  await q(`delete from space_access`);
  [company, role] = [randomUUID(), randomUUID()];
  await q(
    `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties) values ($1,$2,$3,'company',$4,'Brumelle','{"notes":"On the record"}'::jsonb)`,
    [company, ME, WORK, COMPANY]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, created_at, updated_at) values ($1,$2,$3,$4,$5,$6::jsonb,now(),now())`,
    [
      role,
      company,
      LEAD,
      ME,
      SALES,
      JSON.stringify({ notes: WORDS, nextAction: "Call" }),
    ]
  );
});

describe("an agent's change to a role's fields", () => {
  it("two in a row, undone from the newest: the person's words are back, and the record's own field was never touched", async () => {
    const added = await agentWrites({ notes: `${WORDS} Score 75.` });
    const replaced = await agentWrites({
      notes: "Rencontré à Lyon.",
      score: 75,
    });
    expect(await fields()).toMatchObject({
      notes: "Rencontré à Lyon.",
      score: 75,
    });
    for (const id of [added, replaced]) {
      const r = await receiptRow(id);
      expect(
        revertableForRow({
          status: r.status,
          targetType: r.target_type,
          targetId: r.target_id,
          proposalType: r.proposal_type,
          data: r.data,
        })
      ).toBe(true);
    }

    expect(await undo(replaced)).toMatchObject({ success: true });
    expect(await fields()).toEqual({
      notes: `${WORDS} Score 75.`,
      nextAction: "Call",
    });
    expect(await undo(added)).toMatchObject({ success: true });
    expect(await fields()).toEqual({ notes: WORDS, nextAction: "Call" });
    expect(
      (await q(`select properties from entities where id = $1`, [company]))[0]!
        .properties
    ).toEqual({ notes: "On the record" });
  });

  it("a field a person changed in between stays, and the undo says so", async () => {
    const id = await agentWrites({ notes: "Rencontré.", nextAction: "Mail" });
    await entitiesRouter.createCaller(as(ME, SALES)).updateFacet({
      facetId: role,
      properties: { nextAction: "Visit them" },
      source: "user",
    } as never);
    const done = await undo(id);
    expect(done.skipped).toMatchObject([
      { key: "nextAction", reason: "edited_since" },
    ]);
    expect(await fields()).toEqual({ notes: WORDS, nextAction: "Visit them" });
  });

  it("the older one first changes nothing, and can still be undone after the newer", async () => {
    const older = await agentWrites({ notes: "One" });
    const newer = await agentWrites({ notes: "Two" });
    expect(await undo(older)).toMatchObject({ success: false });
    expect((await fields()).notes).toBe("Two");
    await undo(newer);
    await undo(older);
    expect((await fields()).notes).toBe(WORDS);
  });

  it("one that waited for a yes can be undone too", async () => {
    const id = await receipt("pending", "update", { notes: "Rencontré." });
    const row = await receiptRow(id);
    await proposalExecRegistry.resolveExact("facet/update")!.execute({
      proposal: {
        id,
        targetType: "facet",
        targetId: company,
        proposalType: "update",
        workspaceId: SALES,
        agentUserId: null,
        data: row.data,
      },
      payload: row.data,
      userId: ME,
      input: { proposalId: id },
      deps: { emitProposalReviewed: vi.fn(), reportProposalOutcome: vi.fn() },
    } as never);
    expect((await fields()).notes).toBe("Rencontré.");
    expect((await receiptRow(id)).status).toBe("approved");
    await undo(id);
    expect((await fields()).notes).toBe(WORDS);
  });

  it("the role taken off since: nothing is written, and the undo says why", async () => {
    const id = await agentWrites({ notes: "Rencontré." });
    await q(`update entity_facets set deleted_at = now() where id = $1`, [
      role,
    ]);
    const done = await undo(id);
    expect(done.success).toBe(false);
    expect(done.skipped).toMatchObject([{ reason: "not_found" }]);
    expect((await fields()).notes).toBe("Rencontré.");
  });
});

describe("what the receipt now holds", () => {
  it("the old words are for who may read the role in its space, not for who reads the record elsewhere", async () => {
    const id = await agentWrites({ notes: "Rencontré." });
    const get = (who: string, space: string) =>
      proposalsRouter.createCaller(as(who, space)).get({ proposalId: id });
    // The neighbour reads the company, in the space that keeps it.
    const [seen] = await q(
      `select count(*)::int as n from workspace_members m join entities e on e.workspace_id = m.workspace_id where m.user_id = $1 and e.id = $2`,
      [NEIGHBOUR, company]
    );
    expect(seen!.n).toBe(1);
    expect(JSON.stringify(await get(ME, SALES))).toContain(WORDS);
    await expect(get(NEIGHBOUR, WORK)).rejects.toThrow();
    const listed = await proposalsRouter
      .createCaller(as(NEIGHBOUR, WORK))
      .list({ status: "all" } as never);
    expect(JSON.stringify(listed)).not.toContain(WORDS);
    expect(JSON.stringify(listed)).not.toContain(id);
  });

  const shareRole = (space: string) =>
    q(
      `insert into space_access (object_type, object_id, workspace_id) values ('profile',$1,$2)`,
      [LEAD, space]
    );
  const opened = async (who: string, id: string) =>
    JSON.stringify(
      await proposalsRouter.createCaller(as(who, WORK)).get({ proposalId: id })
    );
  const listed = async (who: string) =>
    JSON.stringify(
      await proposalsRouter
        .createCaller(as(who, WORK))
        // Every row whole: the lean list leaves long texts out by itself.
        .list({ status: "all", detail: "full" } as never)
    );
  const shared = () =>
    q(`update entity_facets set workspace_id = null where id = $1`, [role]);
  const undoAs = (who: string, id: string) =>
    proposalsRouter.createCaller(as(who, WORK)).revert({ proposalId: id });

  // Its receipt lies where the change was made, among people who read the
  // company but were not given the role.
  it("a role shared between spaces: in the space of the change, only who may read the role reads its words", async () => {
    await shared();
    await shareRole(SALES);
    const id = await agentWrites({ notes: "Rencontré." }, WORK);
    const withheld = async () => {
      const page = await opened(NEIGHBOUR, id);
      expect(page).toContain(ROLE_FIELD_CHANGED);
      for (const seen of [page, await listed(NEIGHBOUR)]) {
        expect(seen).toContain(id);
        expect(seen).not.toMatch(/Lyon|Rencontré/);
      }
    };
    await withheld();
    expect(await opened(ME, id)).toContain(WORDS);
    expect(await listed(ME)).toContain(WORDS);
    await expect(undoAs(NEIGHBOUR, id)).rejects.toThrow(ROLE_FIELD_CHANGED);
    expect((await fields()).notes).toBe("Rencontré.");

    // Undone, the receipt still holds the words.
    expect(await undo(id)).toMatchObject({ success: true });
    expect(JSON.stringify((await receiptRow(id)).data)).toContain(WORDS);
    await withheld();

    // Given the role in their space, they read it, and so its receipt.
    await shareRole(WORK);
    expect(await opened(NEIGHBOUR, id)).toContain(WORDS);
  });

  it("a role shared between spaces, its receipt in no space: only its people read it", async () => {
    await shared();
    await shareRole(SALES);
    const id = await agentWrites({ notes: "Rencontré." }, null);
    const theirsOnly = async () => {
      await expect(opened(NEIGHBOUR, id)).rejects.toThrow(
        "Not authorized to view this proposal"
      );
      const line = await listed(NEIGHBOUR);
      expect(line).not.toContain(id);
      expect(line).not.toMatch(/Lyon|Rencontré/);
    };
    await theirsOnly();
    expect(await opened(ME, id)).toContain(WORDS);
    expect(await listed(ME)).toContain(WORDS);
    await expect(undoAs(NEIGHBOUR, id)).rejects.toThrow(ROLE_FIELD_CHANGED);
    expect(await undo(id)).toMatchObject({ success: true });
    expect(JSON.stringify((await receiptRow(id)).data)).toContain(WORDS);
    await theirsOnly();
  });

  it("who decides in the space of the change, but may not change the shared role, cannot undo it", async () => {
    await shared();
    await shareRole(WORK);
    const id = await agentWrites({ notes: "Rencontré." }, WORK);
    const { computeCanReviewApproval: real } = await vi.importActual<
      typeof import("../review-authority.js")
    >("../review-authority.js");
    const setRole = (r: string) =>
      q(
        `update workspace_members set role = $1 where workspace_id = $2 and user_id = $3`,
        [r, WORK, NEIGHBOUR]
      );
    await setRole("owner");
    // To read the words is one right, to change the role another.
    expect(await opened(NEIGHBOUR, id)).toContain(WORDS);
    vi.mocked(computeCanReviewApproval).mockImplementationOnce(real);
    try {
      // The review rule lets them through: the refusal is the role's.
      await expect(undoAs(NEIGHBOUR, id)).rejects.toThrow(
        ROLE_NOT_YOURS_TO_CHANGE
      );
    } finally {
      await setRole("editor");
    }
    expect((await fields()).notes).toBe("Rencontré.");
    expect(await undo(id)).toMatchObject({ success: true });
    expect((await fields()).notes).toBe(WORDS);
  });

  it("a lead kept in no space: who edits in a space that uses it changes its notes and undoes that, a viewer there does not", async () => {
    await shared();
    await shareRole(WORK);
    await q(`update entities set workspace_id = null where id = $1`, [company]);
    const setRole = (r: string) =>
      q(
        `update workspace_members set role = $1 where workspace_id = $2 and user_id = $3`,
        [r, WORK, NEIGHBOUR]
      );
    const notes = { notes: "Rencontré." };
    const id = await receipt("auto_approved", "facet.update", notes, WORK);
    vi.mocked(checkPermissionOrPropose).mockResolvedValueOnce({
      granted: true,
      autoApprovedProposalId: id,
    } as never);
    await entitiesRouter
      .createCaller(as(NEIGHBOUR, WORK))
      .updateFacet({ facetId: role, properties: notes } as never);
    expect((await fields()).notes).toBe("Rencontré.");

    await setRole("viewer");
    try {
      // They read the role: else it would say that its words are not shown.
      await expect(undoAs(NEIGHBOUR, id)).rejects.toThrow(
        ROLE_NOT_YOURS_TO_CHANGE
      );
    } finally {
      await setRole("editor");
    }
    expect((await fields()).notes).toBe("Rencontré.");
    expect(await undoAs(NEIGHBOUR, id)).toMatchObject({ success: true });
    expect((await fields()).notes).toBe(WORDS);
  });
});
