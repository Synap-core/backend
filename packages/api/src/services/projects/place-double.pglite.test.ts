/**
 * A project that is the twin of a space is said at every door, never refused
 * (a space "Voile & océan" got the project "Plongée & océan", with the same
 * records and no word).
 *
 * REAL, on PGlite: the spaces, projects and records, the person's floor, the
 * rule, `createProjectGoverned`, the plan's preflight, the project step an
 * approved plan applies, and `enrichProposalsForDisplay` (what a person who
 * looks at a request is given). The proposals router's "Approve all" too. STUBBED: governance (records what it was asked:
 * proposes for an agent, allows a person), what runs after an approval is let through, the audit log
 * and event delivery.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  asked: [] as Array<Record<string, any>>,
  applied: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (args: Record<string, unknown>) => {
    h.asked.push(args);
    return args.agentUserId ? { proposalId: "p1" } : { granted: true };
  },
}));
vi.mock(
  "../../routers/proposals/apply-approval.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    applyProposalApproval: async (args: { proposal: { id: string } }) => {
      h.applied.push(args.proposal.id);
      return { success: true };
    },
  })
);
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: () => undefined,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  dispatchOwed: async () => 0,
}));

import { db, runWithGrant, type KeyGrant } from "@synap/database";
import {
  PAGE_ONLY_SENTENCE,
  proposalPageOnlyReason,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";
import { proposalCardAnswer } from "@synap-core/types/proposals/card";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../__tests__/pglite-ddl.js";
import { buildPlanCallers } from "../../utils/plan-callers.js";
import { preflightPlanOperations } from "../capture-agent/capture-plan-preflight.js";
import { createProjectGoverned } from "./create-project.js";
import {
  doublesInPlan,
  placeDoublesOf,
  placeDoublesOfPage,
  projectDoublesSpace,
  spaceDoublesProject,
} from "./place-double.js";
import { proposalsRouter } from "../../routers/proposals.js";
import { enrichProposalsForDisplay } from "../../routers/proposals/display.js";

const ME = randomUUID();
const AGENT = randomUUID();
const STRANGER = randomUUID();
const [SAIL, HOME, MONEY, HIDDEN] = [1, 2, 3, 4].map(() => randomUUID()) as [
  string,
  string,
  string,
  string,
];
let sailRecords: string[] = [];

const q = <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);
const TWIN = { why: "doubles_space", id: SAIL, name: "Voile & océan" };

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x.test','Me','human'), ($2,'b@x.test','Agent','agent'), ($3,'c@x.test','Other','human')`,
    [ME, AGENT, STRANGER]
  );
  for (const [id, name, owner] of [
    [SAIL, "Voile & océan", ME],
    [HOME, "Poterie & couleur", ME],
    [MONEY, "Finance", ME],
    [HIDDEN, "Projet secret", STRANGER],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{"workspaceVisibility":"private"}'::jsonb)`,
      [id, name, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), id, owner]
    );
  }
  sailRecords = Array.from({ length: 12 }, () => randomUUID());
  for (const id of sailRecords)
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'note','x','{}'::jsonb)`,
      [id, ME, SAIL]
    );
}, 180_000);

beforeEach(async () => {
  h.asked.length = 0;
  await q(`delete from projects`);
});

const create = (over: Record<string, unknown> = {}) =>
  createProjectGoverned({
    userId: ME,
    door: "mcp",
    name: "Plongée & océan",
    workspaceId: SAIL,
    ...over,
  } as Parameters<typeof createProjectGoverned>[0]);

describe("the project door", () => {
  it("an agent's waits for the person, and the request itself says nothing", async () => {
    const out = await create({
      agentUserId: AGENT,
      evidenceEntityIds: sailRecords,
    });
    expect(out).toMatchObject({ status: "proposed", doubles: TWIN });
    // Enough evidence: the twin alone sends it to review.
    expect(h.asked[0]).toMatchObject({
      forcePropose: true,
      data: { evidence: { belowAgentFloor: false } },
    });
    // Everybody who reviews in that space reads the request.
    expect(JSON.stringify(h.asked[0])).not.toContain("Voile & océan");
    expect(h.asked[0]!.data).not.toHaveProperty("doubles");
  });

  it("a person's own goes through, and the reply says it", async () => {
    expect(await create()).toMatchObject({ status: "created", doubles: TWIN });
    expect(h.asked[0]!.forcePropose).toBeUndefined();
  });

  it.each([
    ["Four / poterie", HOME, [MONEY]],
    ["Phare: plan & ouverture 2031", SAIL, [HOME, MONEY]],
    ["Boussole", SAIL, []],
  ])("%s passes without a word", async (name, workspaceId, used) => {
    const out = await create({
      agentUserId: AGENT,
      name,
      workspaceId,
      usedWorkspaceIds: used,
      evidenceEntityIds: sailRecords.slice(0, 5),
    });
    expect(out).toMatchObject({ status: "proposed" });
    expect(out).not.toHaveProperty("doubles");
    expect(h.asked[0]!.forcePropose).toBeUndefined();
    expect(h.asked[0]!.data).not.toHaveProperty("doubles");
  });

  it("records the person cannot read change nothing: the answer never tells how many there are", async () => {
    const mine = { userId: ME, name: "Nager loin", spaceIds: [SAIL] };
    const ask = () =>
      projectDoublesSpace(db as never, {
        ...mine,
        evidenceIds: sailRecords.slice(0, 6),
      });
    expect(await ask()).toEqual(TWIN);
    // Thirty of somebody else's, in a space of theirs, filed for ours.
    const hidden = Array.from({ length: 30 }, () => randomUUID());
    for (const id of hidden)
      await q(
        `insert into entities (id, user_id, workspace_id, home_workspace_id, type, title, properties) values ($1,$2,$3,$4,'note','x','{}'::jsonb)`,
        [id, STRANGER, HIDDEN, SAIL]
      );
    expect(await ask()).toEqual(TWIN);
    await q(`delete from entities where user_id = $1`, [STRANGER]);
  });

  it("a space outside the calling key's grant is never named", async () => {
    const asked = { userId: ME, name: "Océan & voile", spaceIds: [] };
    expect(await projectDoublesSpace(db as never, asked)).toEqual(TWIN);
    const keyOf = (workspaceIds: string[]) =>
      ({
        scopes: [
          {
            permissions: ["entity.read"],
            workspaceIds,
            projectIds: null,
            entityIds: null,
          },
        ],
        clientId: null,
      }) as unknown as KeyGrant;
    expect(
      await runWithGrant(keyOf([MONEY]), () =>
        projectDoublesSpace(db as never, asked)
      )
    ).toBeNull();
    expect(
      await runWithGrant(keyOf([SAIL]), () =>
        projectDoublesSpace(db as never, asked)
      )
    ).toEqual(TWIN);
  });

  it("a space the person may not read is never named", async () => {
    expect(
      await projectDoublesSpace(db as never, {
        userId: ME,
        name: "Projet secret",
        spaceIds: [],
      })
    ).toBeNull();
  });
});

describe("a plan", () => {
  const plan = (over: Record<string, unknown> = {}) =>
    preflightPlanOperations(
      db as never,
      [
        {
          op: "create_project",
          ref: "p",
          name: "Plongée & océan",
          evidenceEntityIds: sailRecords,
          ...over,
        } as CompositeProposalOperation,
      ],
      ME,
      { workspaceId: SAIL }
    );

  const doublesOf = async (
    operations: readonly CompositeProposalOperation[],
    userId = ME
  ) => [
    ...(await doublesInPlan(db as never, {
      userId,
      workspaceId: SAIL,
      operations,
    })),
  ];

  it("is said for its step, and never written on it", async () => {
    const { operations, problems } = await plan();
    expect(problems).toEqual([]);
    expect(await doublesOf(operations)).toEqual([[0, TWIN]]);
    expect(JSON.stringify(operations)).not.toContain("Voile & océan");
    expect(operations[0]).not.toHaveProperty("doubles");
  });

  it("records the plan itself creates count too", async () => {
    const refs = [1, 2, 3, 4, 5].map((n) => `e${n}`);
    const { operations } = await preflightPlanOperations(
      db as never,
      [
        ...refs.map((ref) => ({
          op: "create_entity",
          ref,
          profileSlug: "note",
          title: ref,
        })),
        {
          op: "create_project",
          ref: "p",
          name: "Océan",
          evidenceRefs: refs,
        },
      ] as CompositeProposalOperation[],
      ME,
      { workspaceId: SAIL }
    );
    expect(await doublesOf(operations)).toEqual([[5, TWIN]]);
  });

  it("a space step with the name of a project says which", async () => {
    const id = randomUUID();
    await q(
      `insert into projects (id, name, slug, user_id, status) values ($1,'Tour du monde','tdm',$2,'active')`,
      [id, ME]
    );
    const twin = { why: "doubles_project", id, name: "Tour du monde" };
    const { operations } = await preflightPlanOperations(
      db as never,
      [{ op: "create_workspace", ref: "w", name: "Le tour du monde" }],
      ME,
      { workspaceId: null }
    );
    // Not near: "Le" is a word of its own here, 3 of 4.
    expect(await doublesOf(operations)).toEqual([]);
    expect(
      await spaceDoublesProject(db as never, {
        userId: ME,
        name: "Monde: tour du",
      })
    ).toEqual(twin);
    expect(
      await spaceDoublesProject(db as never, {
        userId: STRANGER,
        name: "Tour du monde",
      })
    ).toBeNull();
  });

  it("approved, the project keeps who asked and what it was made from", async () => {
    const callers = buildPlanCallers({
      database: db,
      userId: ME,
      sessionOwnerUserId: ME,
      workspaceId: SAIL,
      entityCaller: { update: async () => ({}) },
      proposal: { id: null, sessionId: null, agentUserId: AGENT },
    } as never);
    const made = await callers.projectCaller.create({
      name: "Plongée & océan",
      evidenceEntityIds: sailRecords.slice(0, 5),
    });
    // The approval decided: nothing is proposed again.
    expect(h.asked[0]).not.toHaveProperty("forcePropose");
    const [row] = await q(`select metadata from projects where id = $1`, [
      made.id,
    ]);
    expect(row!.metadata.provenance).toMatchObject({
      createdByKind: "agent",
      agentUserId: AGENT,
      evidenceEntityIds: sailRecords.slice(0, 5),
    });
  });
});

describe("a request read in a shared space", () => {
  /** Another person who reviews in the space the request is filed in. */
  const REVIEWER = randomUUID();
  const SHARED = randomUUID();
  const PRIVATE_NAME = "Balise & phare";
  const PRIVATE = randomUUID();

  beforeAll(async () => {
    await q(
      `insert into users (id, email, name, user_type) values ($1,'d@x.test','Reviewer','human')`,
      [REVIEWER]
    );
    for (const [id, name] of [
      [SHARED, "Atelier commun"],
      [PRIVATE, PRIVATE_NAME],
    ])
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{"workspaceVisibility":"private"}'::jsonb)`,
        [id, name, ME]
      );
    for (const [space, user, role] of [
      [SHARED, ME, "owner"],
      [SHARED, REVIEWER, "editor"],
      [PRIVATE, ME, "owner"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), space, user, role]
      );
  });

  /** What each door stores, as it hands it to the gate, waiting in the space. */
  const requests = {
    "one project": async () => {
      h.asked.length = 0;
      await create({
        agentUserId: AGENT,
        name: "Phare / balise",
        workspaceId: SHARED,
        evidenceEntityIds: sailRecords.slice(0, 5),
      });
      const asked = h.asked[0]!;
      expect(asked.forcePropose).toBe(true);
      return {
        proposalType: "project.create",
        targetType: "project",
        data: { source: "user", changeType: "create", data: asked.data },
      };
    },
    "a plan": async () => {
      const { operations } = await preflightPlanOperations(
        db as never,
        [{ op: "create_project", ref: "p", name: "Phare / balise" }],
        ME,
        { workspaceId: SHARED }
      );
      return {
        proposalType: "capture.graph",
        targetType: "entity",
        data: { changeType: "create", operations },
      };
    },
  };

  it.each(Object.keys(requests) as Array<keyof typeof requests>)(
    "%s: the asker is told, a co-editor learns nothing, not even that there is one",
    async (which) => {
      const stored = await requests[which]();
      expect(JSON.stringify(stored)).not.toContain(PRIVATE_NAME);
      expect(JSON.stringify(stored)).not.toContain(PRIVATE);
      const row = {
        id: randomUUID(),
        workspaceId: SHARED,
        targetId: randomUUID(),
        status: "pending",
        createdBy: ME,
        subjectUserId: ME,
        agentUserId: AGENT,
        revisionHistory: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        ...stored,
      } as never;
      const seenBy = async (userId: string) =>
        (await enrichProposalsForDisplay([row], userId))[0]!;

      const mine = await seenBy(ME);
      expect(mine.placeDoubles).toMatchObject([
        { why: "doubles_space", id: PRIVATE, name: PRIVATE_NAME },
      ]);
      expect(proposalPageOnlyReason(mine)).toBe("doubles_a_place");
      // What "Approve all" and the cards elsewhere read.
      expect(proposalCardAnswer(mine as never, ME)).toMatchObject({
        needsInput: true,
        pageOnly: "doubles_a_place",
      });

      const theirs = await seenBy(REVIEWER);
      expect(theirs).not.toHaveProperty("placeDoubles");
      const text = JSON.stringify(theirs);
      expect(text).toContain("Phare / balise");
      expect(text).not.toContain(PRIVATE_NAME);
      expect(text).not.toContain(PRIVATE);
      expect(proposalPageOnlyReason(theirs)).toBeNull();
    }
  );

  it("the pod leaves it out of the asker's Approve all, and says no more to a co-editor", async () => {
    const stored = await requests["one project"]();
    const id = randomUUID();
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, created_by, subject_user_id, agent_user_id, data, revision_history, created_at, updated_at)
       values ($1,'pending',$2,$3,$4,$5,$6,$6,$7,$8::jsonb,'[]'::jsonb,now(),now())`,
      [
        id,
        stored.proposalType,
        stored.targetType,
        randomUUID(),
        SHARED,
        ME,
        AGENT,
        JSON.stringify(stored.data),
      ]
    );
    const batch = (userId: string) =>
      proposalsRouter
        .createCaller({ authenticated: true, userId } as never)
        .batchApprove({ proposalIds: [id] });
    h.applied.length = 0;
    expect(JSON.stringify(await batch(ME))).toContain(
      PAGE_ONLY_SENTENCE.doubles_a_place
    );
    expect(h.applied).toEqual([]);
    const theirs = JSON.stringify(await batch(REVIEWER));
    expect(theirs).not.toContain(PAGE_ONLY_SENTENCE.doubles_a_place);
    expect(theirs).not.toContain(PRIVATE_NAME);
  });

  /**
   * The queries that reach the database, by the table each reads. Counted at
   * the client: a visibility rule builds selects of its own INSIDE a query.
   */
  const reads = async (rows: unknown[], userId = ME) => {
    const sent = vi.spyOn(h.client!, "query");
    try {
      const found = await placeDoublesOfPage(
        db as never,
        rows as never,
        userId
      );
      const from = sent.mock.calls.map(
        ([sql]) => /from "(\w+)"/.exec(sql)?.[1]
      );
      return { found, from };
    } finally {
      sent.mockRestore();
    }
  };
  const planOf = (names: string[], over: Record<string, unknown> = {}) => ({
    status: "pending",
    targetType: "entity",
    proposalType: "capture.graph",
    workspaceId: SAIL,
    data: {
      operations: names.map((name, i) => ({
        op: "create_project",
        ref: `p${i}`,
        name,
        evidenceEntityIds: sailRecords,
      })),
      ...over,
    },
  });

  it("a page asks the pod a fixed number of times, however many projects it makes", async () => {
    const thirty = Array.from({ length: 29 }, (_, i) => `Boussole ${i}`);
    const one = await reads([planOf(["Plongée & océan"])]);
    expect(one.found).toMatchObject([[TWIN]]);
    // The spaces, the records named, how many each space holds.
    const three = ["workspaces", "entities", "entities"];
    expect(one.from).toEqual(three);
    const two = await reads([
      planOf([...thirty, "Plongée & océan"]),
      planOf([...thirty, "Océan"]),
    ]);
    expect(two.from).toEqual(three);
    expect(two.found.map((d) => d.at(-1)?.newName)).toEqual([
      "Plongée & océan",
      "Océan",
    ]);
  });

  it("nothing is read for a page that makes no project and no space, nor for an import", async () => {
    const record = planOf([]);
    record.data.operations = [
      { op: "create_entity", ref: "e", title: "x" },
    ] as never;
    // An import's review steps through each project.
    const vault = {
      ...planOf(["Plongée & océan"], { quality: {} }),
      proposalType: "import.graph",
    };
    expect(await reads([record, vault])).toEqual({
      found: [[], []],
      from: [],
    });
  });

  it("a damaged step costs its own answer, never the page's", async () => {
    const empty = planOf(["Plongée & océan"]);
    empty.data.operations.push(null as never);
    const nameless = planOf(["Plongée & océan"]);
    nameless.data.operations.push({ op: "create_project" } as never);
    const { found } = await reads([empty, nameless, planOf(["Océan"])]);
    expect(found).toMatchObject([[], [TWIN], [TWIN]]);
  });

  it("a failed comparison: the list says nothing, one approval without opening waits", async () => {
    const broken = {
      select: () => {
        throw new Error("no connection");
      },
    } as never;
    const row = planOf(["Plongée & océan"]) as never;
    expect(await placeDoublesOfPage(broken, [row], ME)).toEqual([[]]);
    await expect(placeDoublesOf(broken, row, ME)).rejects.toThrow(
      "no connection"
    );
  });

  it("a decided request is not asked again", async () => {
    const stored = await requests["one project"]();
    expect(
      await placeDoublesOf(
        db as never,
        { ...stored, status: "approved", workspaceId: SHARED },
        ME
      )
    ).toEqual([]);
  });
});
