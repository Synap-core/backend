/**
 * A request is decided by people of its space: whoever asked for it approves
 * it there with a seat, and what an approval writes lands only in a space
 * where the approver holds one.
 *
 * Real, on PGlite with every table: the app's own approve, batch and reject
 * doors, the review ladder, the seats, the approval door, the registered
 * executors and the rows they write. Stubbed: the event log, realtime, the
 * queue, the session's room and the proof of presence (its own suites hold it).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (
        sql: string,
        params?: unknown[]
      ) => Promise<{ rows: Array<Record<string, unknown>> }>;
    },
    opening: undefined as Promise<unknown> | undefined,
    async init(): Promise<unknown> {
      state.opening ??= (async () => {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is one connection: a read through the global handle while a
        // transaction is open would wait for itself.
        Object.assign(db, {
          transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db),
        });
        return db;
      })();
      return state.opening;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

// The database package's own modules read `db` from client-pg, not the barrel.
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    EventRepository: class {
      async append() {
        return { id: randomUUID() };
      }
      async emitCompleted() {}
    },
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
  dispatchOwed: async () => 0,
}));
vi.mock("../../../services/presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertPresenceForApproval: async () => undefined,
}));
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => ({ id: randomUUID() }),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock(
  "../../../services/focus-sessions/ensure-session-channel.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ensureSessionChannel: async () => null,
  })
);
// The app a tap comes from: signed in and trusted.
vi.mock("../../oauth/app-client.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadPersonTokenApp: async () => ({
    mode: "oauth",
    oauthClientId: "https://app.test/client.json",
    ownerUserId: MAKER,
    name: "App",
  }),
  podAppTrusted: async () => true,
}));

import { db, eq, runWithGrant } from "@synap/database";
import { proposals } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { ordinaryApprovalVerdict } from "../../../services/proposals/ordinary-approval.js";
import { proposalsRouter } from "../../proposals.js";
import { completeProposalApproval } from "../apply-approval.js";
import {
  computeCanReviewApproval,
  resolveViewerReviewVerdicts,
} from "../review-authority.js";
import { assertMayWriteInSpace, writtenSpaceOf } from "../written-space.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const [MAKER, MANAGER, ADMIN, AGENT] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
/** A space of the manager's, and what the maker holds there. */
const [NO_SEAT, SEAT, OTHER_SEAT, NAMED, WITH_PROJECT] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
const [PROJECT, READ_ONLY_PROJECT, ARCHIVED_PROJECT] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
/** A space open to the whole pod, where the maker holds no seat. */
const OPEN = randomUUID();

const seat = (space: string, person: string, role: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
    [randomUUID(), space, person, role]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const person of [MAKER, MANAGER, ADMIN])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      person,
      `${person}@test.test`,
    ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, `${AGENT}@test.test`, MAKER]
  );
  for (const [space, owner] of [
    [NO_SEAT, MANAGER],
    [SEAT, MANAGER],
    [OTHER_SEAT, MANAGER],
    [WITH_PROJECT, MANAGER],
    // The maker owns it by name, with no member's row.
    [NAMED, MAKER],
  ] as const) {
    await q(
      `insert into workspaces (id, owner_id, name, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [space, owner, `Space ${space}`]
    );
    if (owner === MANAGER) await seat(space, MANAGER, "owner");
  }
  await seat(SEAT, MAKER, "editor");
  await seat(OTHER_SEAT, MAKER, "editor");
  const podAdmin = randomUUID();
  await q(
    `insert into workspaces (id, owner_id, name, system_slug, settings) values ($1,$2,'Pod admin','pod-admin','{}'::jsonb)`,
    [podAdmin, ADMIN]
  );
  await seat(podAdmin, ADMIN, "owner");
  for (const [project, role, status] of [
    [PROJECT, "editor", "active"],
    [READ_ONLY_PROJECT, "viewer", "active"],
    [ARCHIVED_PROJECT, "editor", "archived"],
  ] as const) {
    await q(
      `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,$3,'Project',$4)`,
      [project, MANAGER, WITH_PROJECT, status]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), project, MAKER, role]
    );
  }
});

const PLAYBOOK = randomUUID();
beforeAll(async () => {
  // An index the table builder leaves out, and an automation's save leans on.
  await q(
    `create unique index on playbook_automations (playbook_id, automation_id)`
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
    [randomUUID(), MAKER]
  );
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1,$2,'Open','{"workspaceVisibility":"pod_visible"}'::jsonb)`,
    [OPEN, MANAGER]
  );
  await seat(OPEN, MANAGER, "owner");
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status) values ($1,$2,$3,'Weekly','Do it','active')`,
    [PLAYBOOK, OPEN, MANAGER]
  );
});

/** A flow with one step, and what it declares it reads and does. */
const AUTOMATION = {
  triggerType: "manual",
  triggerConfig: {},
  flowDefinition: {
    nodes: [
      {
        id: "n1",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { triggerType: "manual", label: "Manual", config: {} },
      },
    ],
    edges: [],
  },
  metadata: {
    dataContract: {
      version: 1,
      mode: "react",
      gets: [
        {
          id: "manual-input",
          label: "Manual request",
          origin: "manual",
          event: "The person starts it",
          nodeIds: ["n1"],
        },
      ],
      stores: [],
      reacts: [
        {
          id: "run",
          label: "Run the process",
          kind: "process",
          nodeIds: ["n1"],
        },
      ],
    },
  },
};

type Kind = {
  type: string;
  verb: string;
  /** What is asked for, named by `mark`; `space` is where it would land. */
  data: (mark: string, space: string | null) => Promise<object> | object;
  /** The rows written with that mark, and their space. */
  written: (mark: string) => Promise<Array<Record<string, unknown>>>;
};
const rowsNamed = (table: string, column: string) => async (mark: string) =>
  (await q(`select workspace_id from ${table} where ${column} = $1`, [mark]))
    .rows;

const KINDS = {
  document: {
    type: "document",
    verb: "create",
    data: (mark) => ({ title: mark, url: "https://example.test/a" }),
    written: rowsNamed("documents", "title"),
  },
  automation: {
    type: "automation",
    verb: "create",
    data: (mark) => ({ name: mark, ...AUTOMATION }),
    written: rowsNamed("automations", "name"),
  },
  session: {
    type: "focus_session",
    verb: "create",
    data: (mark) => ({ goal: mark }),
    written: rowsNamed("focus_sessions", "goal"),
  },
  tool: {
    type: "tool",
    verb: "create",
    data: (mark, space) => ({ name: mark, kind: "mcp", workspaceId: space }),
    written: rowsNamed("tools", "name"),
  },
  artifact: {
    type: "artifact",
    verb: "create",
    data: (mark, space) => ({ title: mark, kind: "text", workspaceId: space }),
    written: rowsNamed("artifacts", "title"),
  },
  cell: {
    type: "cell",
    verb: "update",
    data: async (mark, space) => {
      const id = randomUUID();
      await q(
        `insert into cell_instances (id, workspace_id, user_id, cell_type, config) values ($1,$2,$3,'chart','{}'::jsonb)`,
        [id, space, MANAGER]
      );
      return { id, config: { mark }, workspaceId: space };
    },
    written: async (mark) =>
      (
        await q(
          `select workspace_id from cell_instances where config->>'mark' = $1`,
          [mark]
        )
      ).rows,
  },
} satisfies Record<string, Kind>;
type KindName = keyof typeof KINDS;

/** The maker's request (or their agent's), filed in `space`. */
async function filed(
  name: KindName,
  space: string | null,
  over: {
    by?: "person" | "agent";
    writesIn?: string;
    projectId?: string;
  } = {}
) {
  const kind: Kind = KINDS[name];
  const [id, mark] = [randomUUID(), randomUUID()];
  const byAgent = over.by === "agent";
  const data = await kind.data(mark, over.writesIn ?? space);
  // A change is about the thing it changes.
  const targetId = "id" in data ? String(data.id) : randomUUID();
  await q(
    `insert into proposals (id, workspace_id, project_id, target_type, target_id, proposal_type, data, status, revision_history, created_by, subject_user_id, agent_user_id)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,'pending','[]'::jsonb,$8,$8,$9)`,
    [
      id,
      space,
      over.projectId ?? null,
      kind.type,
      targetId,
      kind.verb,
      JSON.stringify({
        requestId: randomUUID(),
        targetType: kind.type,
        targetId,
        changeType: kind.verb,
        sourceId: byAgent ? AGENT : MAKER,
        data,
      }),
      MAKER,
      byAgent ? AGENT : null,
    ]
  );
  return {
    id,
    written: async () =>
      (await kind.written(mark)).map((r) => r.workspace_id as string | null),
  };
}
const as = (userId: string) =>
  proposalsRouter.createCaller({
    db,
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const approve = (userId: string, proposalId: string) =>
  as(userId).approve({ proposalId, expectedRevision: 0 });
const statusOf = async (id: string) =>
  (await q(`select status from proposals where id = $1`, [id])).rows[0]!.status;
const rowOf = async (id: string) =>
  (await db.query.proposals.findFirst({ where: eq(proposals.id, id) }))!;

const NAMES = Object.keys(KINDS) as KindName[];
const NAMED_IN_PAYLOAD = ["tool", "artifact", "cell"] as const;

describe("whoever asked for it approves it where they hold a seat", () => {
  it.each(NAMES)(
    "%s: refused without one, and nothing is written",
    async (name) => {
      for (const by of ["person", "agent"] as const) {
        const request = await filed(name, NO_SEAT, { by });
        await expect(approve(MAKER, request.id)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(await request.written()).toEqual([]);
        expect(await statusOf(request.id)).toBe("pending");
      }
    }
  );

  it.each(NAMES)("%s: applied with one", async (name) => {
    const request = await filed(name, SEAT);
    await expect(approve(MAKER, request.id)).resolves.toMatchObject({
      success: true,
    });
    expect(await request.written()).toEqual([SEAT]);
    expect(await statusOf(request.id)).toBe("approved");
  });

  it("among several, each is answered on its own", async () => {
    const [none, held] = [
      await filed("document", NO_SEAT),
      await filed("document", SEAT),
    ];
    const { results } = await as(MAKER).batchApprove({
      proposalIds: [none.id, held.id],
      expectedRevisions: { [none.id]: 0, [held.id]: 0 },
    });
    expect(
      results.map((r) => [r.proposalId, (r as { success: boolean }).success])
    ).toEqual([
      [none.id, false],
      [held.id, true],
    ]);
    expect(await none.written()).toEqual([]);
    expect(await held.written()).toEqual([SEAT]);
  });

  it("in an app, a tap decides the same", async () => {
    const verdict = async (space: string) => {
      const { id } = await filed("document", space);
      // Plain words only: what an app may approve with a tap.
      await q(
        `update proposals set data = jsonb_set(data, '{data}', '{"title":"Plan","content":"Words"}'::jsonb) where id = $1`,
        [id]
      );
      const row = await rowOf(id);
      return runWithGrant(
        {
          clientId: "app_test",
          scopes: [
            {
              permissions: ["proposal.approve_ordinary"],
              workspaceIds: [space],
            },
          ],
        } as never,
        () =>
          ordinaryApprovalVerdict({
            proposal: row as never,
            userId: MAKER,
            ctx: { agentUserId: null },
            roster: true,
          })
      );
    };
    expect(await verdict(NO_SEAT)).toMatchObject({
      ok: false,
      why: "not_yours_to_decide",
    });
    expect(await verdict(SEAT)).not.toMatchObject({
      why: "not_yours_to_decide",
    });
  });

  it("they refuse their own without one", async () => {
    const request = await filed("document", NO_SEAT);
    await expect(
      as(MAKER).reject({ proposalId: request.id })
    ).resolves.toMatchObject({ success: true });
    expect(await statusOf(request.id)).toBe("rejected");
  });
});

describe("the space an approval writes in is the one that is judged", () => {
  it.each(NAMED_IN_PAYLOAD)(
    "%s: filed where they hold a seat, for a space where they hold none",
    async (name) => {
      const request = await filed(name, SEAT, { writesIn: NO_SEAT });
      await expect(approve(MAKER, request.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await request.written()).toEqual([]);
      expect(await statusOf(request.id)).toBe("pending");
      // With a seat in both, it lands where it says.
      const both = await filed(name, SEAT, { writesIn: OTHER_SEAT });
      await expect(approve(MAKER, both.id)).resolves.toMatchObject({
        success: true,
      });
      expect(await both.written()).toEqual([OTHER_SEAT]);
    }
  );

  it.each(NAMES)(
    "%s: an approval applied later asks for the seat again",
    async (name) => {
      const later = async (space: string) => {
        const request = await filed(name, space);
        const applied = completeProposalApproval(
          {
            proposal: await rowOf(request.id),
            userId: MAKER,
            input: { proposalId: request.id },
            ctx: {
              db,
              authenticated: true,
              userId: MAKER,
              workspaceId: space,
            } as never,
          },
          null
        );
        return { request, applied };
      };
      const none = await later(NO_SEAT);
      await expect(none.applied).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await none.request.written()).toEqual([]);
      const held = await later(SEAT);
      await expect(held.applied).resolves.toMatchObject({ success: true });
      expect(await held.request.written()).toEqual([SEAT]);
    }
  );
});

describe("an automation filed in no space", () => {
  /** It starts a playbook of a space the maker reads, and holds no seat in. */
  const startsThePlaybook = async () => {
    const request = await filed("automation", null);
    await q(
      `update proposals set data = jsonb_set(data, '{data,flowDefinition}', $2::jsonb) where id = $1`,
      [
        request.id,
        JSON.stringify({
          nodes: [
            ...AUTOMATION.flowDefinition.nodes,
            {
              id: "pb",
              type: "playbook_run",
              position: { x: 0, y: 100 },
              data: { label: "Run it", playbookId: PLAYBOOK },
            },
          ],
          edges: [{ id: "e1", source: "n1", target: "pb" }],
        }),
      ]
    );
    return request;
  };

  it("lands where its playbook runs only with a seat there", async () => {
    const none = await startsThePlaybook();
    await expect(approve(MAKER, none.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await none.written()).toEqual([]);

    await seat(OPEN, MAKER, "editor");
    const held = await startsThePlaybook();
    await expect(approve(MAKER, held.id)).resolves.toMatchObject({
      success: true,
    });
    expect(await held.written()).toEqual([OPEN]);
  });
});

describe("who decides without a member's row", () => {
  it("whoever asked, a request in no space", async () => {
    const request = await filed("document", null);
    await expect(approve(MAKER, request.id)).resolves.toMatchObject({
      success: true,
    });
    expect(await request.written()).toEqual([null]);
  });

  it("whoever owns the space by name", async () => {
    const request = await filed("document", NAMED);
    await expect(approve(MAKER, request.id)).resolves.toMatchObject({
      success: true,
    });
    expect(await request.written()).toEqual([NAMED]);
  });

  it("whoever writes in the project of that space it is filed for", async () => {
    const request = await filed("document", WITH_PROJECT, {
      projectId: PROJECT,
    });
    await expect(approve(MAKER, request.id)).resolves.toMatchObject({
      success: true,
    });
    expect(await request.written()).toEqual([WITH_PROJECT]);
    // Reading that project, writing in an archived one, in one of another
    // space, or in none at all.
    for (const [space, projectId] of [
      [WITH_PROJECT, READ_ONLY_PROJECT],
      [WITH_PROJECT, ARCHIVED_PROJECT],
      [NO_SEAT, PROJECT],
      [WITH_PROJECT, undefined],
    ] as const) {
      const other = await filed("document", space, { projectId });
      await expect(approve(MAKER, other.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await other.written()).toEqual([]);
    }
  });

  it.each(["document", "session", "artifact"] as const)(
    "%s: filed into the project, it is its writer's to approve",
    async (name) => {
      const request = await filed(name, WITH_PROJECT, { projectId: PROJECT });
      await expect(approve(MAKER, request.id)).resolves.toMatchObject({
        success: true,
      });
      expect(await request.written()).toEqual([WITH_PROJECT]);
    }
  );

  it.each(["automation", "tool", "cell"] as const)(
    "%s: it serves the whole space, so a seat on a project does not do",
    async (name) => {
      const request = await filed(name, WITH_PROJECT, { projectId: PROJECT });
      await expect(approve(MAKER, request.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await request.written()).toEqual([]);
    }
  );

  it("nor does it for a look, a need, a source, a capability or a key", async () => {
    for (const [targetType, proposalType] of [
      ["capability", "create"],
      ["capability", "renderer.set"],
      ["profile", "renderer.set"],
      ["workspace", "bind_need"],
      ["workspace", "declare_source"],
      ["workspace", "configure_public_projection"],
      ["knowledgeKey", "create"],
      ["playbook_run", "update"],
    ] as const) {
      const proposal = {
        id: randomUUID(),
        workspaceId: WITH_PROJECT,
        projectId: PROJECT,
        data: { sourceId: MAKER },
        agentUserId: null,
        targetType,
        targetId: randomUUID(),
        sessionId: null,
        proposalType,
      };
      const door = `${targetType}/${proposalType}`;
      expect(
        await computeCanReviewApproval({
          proposal,
          userId: MAKER,
          roster: true,
          purpose: "approve",
        }),
        door
      ).toMatchObject({ allowed: false });
      await expect(
        assertMayWriteInSpace(proposal, MAKER, WITH_PROJECT),
        door
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("a pod admin", async () => {
    const request = await filed("document", NO_SEAT);
    await expect(approve(ADMIN, request.id)).resolves.toMatchObject({
      success: true,
    });
    expect(await request.written()).toEqual([NO_SEAT]);
  });

  it("the list's answer is the door's", async () => {
    const rows = [];
    // Asked by the maker, then by their agent.
    for (const by of ["person", "agent"] as const)
      for (const [space, projectId] of [
        [NO_SEAT, undefined],
        [SEAT, undefined],
        [NAMED, undefined],
        [WITH_PROJECT, PROJECT],
        [WITH_PROJECT, READ_ONLY_PROJECT],
      ] as const)
        rows.push(
          await rowOf((await filed("document", space, { projectId, by })).id)
        );
    const listed = await resolveViewerReviewVerdicts({
      userId: MAKER,
      roster: true,
      rows: rows as never,
    });
    const answers = [];
    for (const row of rows) {
      const { allowed } = await computeCanReviewApproval({
        proposal: row as never,
        userId: MAKER,
        roster: true,
        purpose: "approve",
      });
      expect(listed.get(row.id)?.viewerCanReview).toBe(allowed);
      answers.push(allowed);
    }
    const each = [false, true, true, true, false];
    expect(answers).toEqual([...each, ...each]);
  });

  it("whoever owns the record it is about, which that space does not hold", async () => {
    const [record, id] = [randomUUID(), randomUUID()];
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,null,'note','Mine','{}'::jsonb)`,
      [record, MAKER]
    );
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, revision_history, created_by, subject_user_id)
       values ($1,$2,'entity',$3,'update',$4::jsonb,'pending','[]'::jsonb,$5,$5)`,
      [
        id,
        NO_SEAT,
        record,
        JSON.stringify({
          targetType: "entity",
          targetId: record,
          changeType: "update",
          sourceId: MANAGER,
          data: { id: record, title: "Renamed" },
        }),
        MANAGER,
      ]
    );
    expect(
      await computeCanReviewApproval({
        proposal: (await rowOf(id)) as never,
        userId: MAKER,
        roster: true,
        purpose: "approve",
      })
    ).toEqual({ allowed: true, reason: "record-owner" });
  });

  it("the person of a message from their own account, or of their Library", async () => {
    const decides = async (targetType: string, proposalType: string) =>
      (
        await computeCanReviewApproval({
          proposal: {
            id: randomUUID(),
            workspaceId: NO_SEAT,
            data: { sourceId: MAKER },
            agentUserId: null,
            targetType,
            targetId: randomUUID(),
            sessionId: null,
            proposalType,
          },
          userId: MAKER,
          roster: true,
          purpose: "approve",
        })
      ).allowed;
    expect(await decides("messaging", "messaging.external.send")).toBe(true);
    expect(await decides("library", "organize")).toBe(true);
    expect(await decides("document", "create")).toBe(false);
  });
});

/** What an approval may do to a session, asked for by the maker. */
const SESSION_CHANGES = [
  ["update", { title: "Renamed" }],
  ["update", { holds: null }],
  ["assign_agent", { addAgentId: AGENT }],
  ["remove_agent", { removeAgentId: AGENT }],
  ["dev.plan_approval", { repo: "r", branch: "b", gateCommand: "g" }],
  [
    "dev.deploy_approval",
    { repo: "r", branch: "b", commitSha: "c", targetHost: "h" },
  ],
  ["playbook.stage_gate", { stageKey: "review" }],
] as const;

describe("a change to a session is judged where the session is kept", () => {
  /** Two spaces of the manager's, open to the pod; the maker is in neither. */
  const [ELSEWHERE, OF_PROJECT] = [randomUUID(), randomUUID()];
  const [WRITES_IN, OTHER_OF_SPACE] = [randomUUID(), randomUUID()];

  beforeAll(async () => {
    for (const space of [ELSEWHERE, OF_PROJECT]) {
      await q(
        `insert into workspaces (id, owner_id, name, settings) values ($1,$2,$3,'{"workspaceVisibility":"pod_visible"}'::jsonb)`,
        [space, MANAGER, `Open ${space}`]
      );
      await seat(space, MANAGER, "owner");
    }
    for (const project of [WRITES_IN, OTHER_OF_SPACE])
      await q(
        `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,$3,'Project','active')`,
        [project, MANAGER, OF_PROJECT]
      );
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), WRITES_IN, MAKER]
    );
  });

  /** A session with its room, where the maker has a chair: they read it. */
  async function session(over: {
    person: string;
    space: string | null;
    projectId?: string;
  }): Promise<string> {
    const [id, room] = [randomUUID(), randomUUID()];
    await q(
      `insert into channels (id, user_id, channel_type, context_object_type, context_object_id, created_at, updated_at)
       values ($1,$2,'group','focus_session',$3,now(),now())`,
      [room, over.person, id]
    );
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1,$2,$3,'human','member')`,
      [randomUUID(), room, MAKER]
    );
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, project_id, channel_id, goal, title, status, agent_ids)
       values ($1,$2,$3,$4,$5,'Do it','As it was','active',$6::text[])`,
      [id, over.person, over.space, over.projectId ?? null, room, `{${AGENT}}`]
    );
    return id;
  }
  const kept = async (id: string) => {
    const row = (
      await q(
        `select title, status, agent_ids, metadata, current_stage from focus_sessions where id = $1`,
        [id]
      )
    ).rows[0];
    return JSON.stringify(row);
  };
  /** The maker's agent asks for a change to that session. */
  async function change(
    sessionId: string,
    filedIn: { space: string | null; projectId?: string },
    [verb, data]: readonly [string, object] = SESSION_CHANGES[0]
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, project_id, target_type, target_id, proposal_type, data, status, revision_history, created_by, subject_user_id, agent_user_id)
       values ($1,$2,$3,'focus_session',$4,$5,$6::jsonb,'pending','[]'::jsonb,$7,$7,$8)`,
      [
        id,
        filedIn.space,
        filedIn.projectId ?? null,
        sessionId,
        verb,
        JSON.stringify({
          targetType: "focus_session",
          targetId: sessionId,
          changeType: "update",
          sourceId: MAKER,
          data: { id: sessionId, ...data },
        }),
        MAKER,
        AGENT,
      ]
    );
    return id;
  }
  /** Theirs to approve as filed, and refused where the session is kept. */
  const refusedWhereItIsKept = async (sessionId: string, request: string) => {
    const before = await kept(sessionId);
    expect(
      await computeCanReviewApproval({
        proposal: (await rowOf(request)) as never,
        userId: MAKER,
        roster: true,
        purpose: "approve",
      })
    ).toMatchObject({ allowed: true });
    await expect(approve(MAKER, request)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/Nothing was changed/),
    });
    expect(await kept(sessionId)).toBe(before);
  };

  it.each(SESSION_CHANGES)(
    "%s %j: filed where they hold a seat, about a session of another space",
    async (verb, data) => {
      const id = await session({ person: MANAGER, space: ELSEWHERE });
      await refusedWhereItIsKept(
        id,
        await change(id, { space: SEAT }, [verb, data])
      );
    }
  );

  it("filed in no space, about a session of a space", async () => {
    const id = await session({ person: MANAGER, space: ELSEWHERE });
    await refusedWhereItIsKept(id, await change(id, { space: null }));
  });

  it("naming a project the session is not in", async () => {
    const [other, none] = [
      await session({
        person: MANAGER,
        space: OF_PROJECT,
        projectId: OTHER_OF_SPACE,
      }),
      await session({ person: MANAGER, space: OF_PROJECT }),
    ];
    for (const id of [other, none])
      await refusedWhereItIsKept(
        id,
        await change(id, { space: OF_PROJECT, projectId: WRITES_IN })
      );
  });

  it("somebody else's session, in no space", async () => {
    const id = await session({ person: MANAGER, space: null });
    for (const space of [null, SEAT])
      await refusedWhereItIsKept(id, await change(id, { space }));
  });

  it("a session of the project where they write", async () => {
    const id = await session({
      person: MANAGER,
      space: OF_PROJECT,
      projectId: WRITES_IN,
    });
    const request = await change(id, {
      space: OF_PROJECT,
      projectId: WRITES_IN,
    });
    await expect(approve(MAKER, request)).resolves.toMatchObject({
      success: true,
    });
    expect(await kept(id)).toContain("Renamed");
  });

  it.each([
    ["in no space", null, null],
    ["in a space where they hold no seat", ELSEWHERE, ELSEWHERE],
    ["of a space, filed in none", ELSEWHERE, null],
    ["of a space, filed in another", ELSEWHERE, SEAT],
    ["of a private space where they hold no seat", NO_SEAT, NO_SEAT],
  ] as const)("their own session, %s", async (_where, space, filedIn) => {
    for (const person of [MAKER, AGENT]) {
      // An agent's session is read through its space.
      if (person === AGENT && space === NO_SEAT) continue;
      const id = await session({ person, space });
      const request = await change(id, { space: filedIn });
      await expect(approve(MAKER, request)).resolves.toMatchObject({
        success: true,
      });
      expect(await kept(id)).toContain("Renamed");
    }
  });

  it("the manager of its space approves what the maker asked", async () => {
    const id = await session({ person: MAKER, space: SEAT });
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role)
       select $1, channel_id, $2, 'human', 'member' from focus_sessions where id = $3`,
      [randomUUID(), MANAGER, id]
    );
    await expect(
      approve(MANAGER, await change(id, { space: SEAT }))
    ).resolves.toMatchObject({ success: true });
    expect(await kept(id)).toContain("Renamed");
  });
});

describe("a goal's stage gate is judged where the goal's project is", () => {
  const gated = async (space: string | null, person: string) => {
    const [project, track, request] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await q(
      `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,$3,'Project','active')`,
      [project, person, space]
    );
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1,$2,$3,'viewer')`,
      [randomUUID(), project, MAKER]
    );
    await q(
      `insert into project_tracks (id, project_id, name, status, user_id) values ($1,$2,'Goal','paused',$3)`,
      [track, project, person]
    );
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, revision_history, created_by, subject_user_id, agent_user_id)
       values ($1,$2,'track',$3,'playbook.stage_gate',$4::jsonb,'pending','[]'::jsonb,$5,$5,$6)`,
      [
        request,
        SEAT,
        track,
        JSON.stringify({ sourceId: AGENT, trackId: track }),
        MAKER,
        AGENT,
      ]
    );
    return {
      request,
      status: async () =>
        (await q(`select status from project_tracks where id = $1`, [track]))
          .rows[0]!.status,
    };
  };

  it("refused where its project is not theirs to open", async () => {
    for (const space of [NO_SEAT, null]) {
      const goal = await gated(space, MANAGER);
      await expect(approve(MAKER, goal.request)).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Goal not found",
      });
      expect(await goal.status()).toBe("paused");
    }
  });

  it("refused in a space they only read", async () => {
    const open = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name, settings) values ($1,$2,'Open too','{"workspaceVisibility":"pod_visible"}'::jsonb)`,
      [open, MANAGER]
    );
    const goal = await gated(open, MANAGER);
    await expect(approve(MAKER, goal.request)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/you hold no seat in the space/),
    });
    expect(await goal.status()).toBe("paused");
  });

  it("applied in a space where they hold a seat, or for their own", async () => {
    for (const [space, person] of [
      [OTHER_SEAT, MANAGER],
      [null, MAKER],
    ] as const) {
      const goal = await gated(space, person);
      await expect(approve(MAKER, goal.request)).resolves.toMatchObject({
        success: true,
      });
      expect(await goal.status()).toBe("active");
    }
  });
});

/** Of the manager's, open to the pod: the maker reads its records. */
const READ_ONLY = randomUUID();
const inserted = async (sql: string, params: unknown[]) => {
  const id = randomUUID();
  await q(sql, [id, ...params]);
  return id;
};
/** One value of a row, before and after. */
const valueOf = (table: string, column: string, id: string) => async () =>
  (await q(`select ${column} as value from ${table} where id = $1`, [id]))
    .rows[0]!.value;

/** A thing kept in `space`, what is asked of it, and what it then reads. */
const CHANGED_THINGS = {
  "playbook_run/update": async (space: string) => {
    const id = await inserted(
      `insert into playbook_runs (id, workspace_id, status, summary) values ($1,$2,'running','Before')`,
      [space]
    );
    return {
      targetId: id,
      data: { runId: id, summary: "After" },
      after: "After",
      read: valueOf("playbook_runs", "summary", id),
    };
  },
  "knowledgeKey/update": async (space: string) => {
    const key = `notes:${randomUUID()}`;
    const id = await inserted(
      `insert into knowledge_keys (id, key, namespace, slug, value, workspace_id, version, status) values ($1,$2,'notes','a','Before',$3,1,'active')`,
      [key, space]
    );
    return {
      targetId: id,
      data: { key, value: "After", before: "Before" },
      after: "After",
      read: valueOf("knowledge_keys", "value", id),
    };
  },
  "knowledgeKey/archive": async (space: string) => {
    const key = `notes:${randomUUID()}`;
    const id = await inserted(
      `insert into knowledge_keys (id, key, namespace, slug, value, workspace_id, version, status) values ($1,$2,'notes','a','Before',$3,1,'active')`,
      [key, space]
    );
    return {
      targetId: id,
      data: { key, before: "Before" },
      after: "archived",
      read: valueOf("knowledge_keys", "status", id),
    };
  },
  "entity/renderer.set": async (space: string) => {
    const id = await inserted(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data) values ($1,$2,$3,'note','Kept','{}'::jsonb,'{"renderer":{"kind":"cell","cellKey":"chart"}}'::jsonb)`,
      [MANAGER, space]
    );
    return {
      targetId: id,
      data: { entityId: id, ref: null },
      after: null,
      read: valueOf("entities", "system_data->>'renderer'", id),
    };
  },
};

describe("a change to a thing is judged where the thing is kept", () => {
  beforeAll(async () => {
    await q(
      `insert into workspaces (id, owner_id, name, settings) values ($1,$2,'Read','{"workspaceVisibility":"pod_visible"}'::jsonb)`,
      [READ_ONLY, MANAGER]
    );
    await seat(READ_ONLY, MANAGER, "owner");
  });

  const asked = async (
    door: string,
    targetId: string,
    data: object
  ): Promise<string> => {
    const [targetType, proposalType] = door.split("/");
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, revision_history, created_by, subject_user_id)
       values ($1,$2,$3,$4,$5,$6::jsonb,'pending','[]'::jsonb,$7,$7)`,
      [
        id,
        SEAT,
        targetType,
        targetId,
        proposalType,
        JSON.stringify({ targetType, targetId, sourceId: MAKER, data }),
        MAKER,
      ]
    );
    return id;
  };

  it.each(Object.keys(CHANGED_THINGS) as (keyof typeof CHANGED_THINGS)[])(
    "%s: filed where they hold a seat",
    async (door) => {
      const elsewhere = await CHANGED_THINGS[door](READ_ONLY);
      const before = await elsewhere.read();
      expect(before).not.toEqual(elsewhere.after);
      const refused = await asked(door, elsewhere.targetId, elsewhere.data);
      await expect(approve(MAKER, refused)).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/you hold no seat in the space/),
      });
      expect(await elsewhere.read()).toEqual(before);

      const held = await CHANGED_THINGS[door](OTHER_SEAT);
      const applied = await asked(door, held.targetId, held.data);
      await expect(approve(MAKER, applied)).resolves.toMatchObject({
        success: true,
      });
      expect(await held.read()).toEqual(held.after);
    }
  );

  it.each(["capability/run"])(
    "%s: the space its payload names",
    async (door) => {
      const later = async (space: string) =>
        rowOf(await asked(door, randomUUID(), { workspaceId: space }));
      const none = await later(NO_SEAT);
      await expect(
        completeProposalApproval(
          {
            proposal: none,
            userId: MAKER,
            input: { proposalId: none.id },
            ctx: { db, authenticated: true, userId: MAKER } as never,
          },
          null
        )
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/you hold no seat in the space/),
      });
      expect(await statusOf(none.id)).toBe("pending");
      const held = await later(OTHER_SEAT);
      expect(writtenSpaceOf(held)).toBe(OTHER_SEAT);
      await expect(
        assertMayWriteInSpace(held, MAKER, writtenSpaceOf(held))
      ).resolves.toBeUndefined();
    }
  );

  it("cell/create: its row's space, whatever its payload names", async () => {
    const row = await rowOf(
      await asked("cell/create", randomUUID(), { workspaceId: NO_SEAT })
    );
    expect(writtenSpaceOf(row)).toBe(SEAT);
  });
});
