/**
 * W3 (report dab078, 7 Dec 2026): a key limited to spaces files a whole PLAN
 * as one request, like any key. Before, its capture graph was refused every
 * step but records and links, and the free-form proposal door took only an
 * entity update, so the keys that most need a plan filed one proposal per
 * step.
 *
 * Now each step is checked with the gate's rung 0 (`grantWriteDenial`) on
 * the door its arm performs, in the space it lands in; a step outside the
 * key's spaces is refused AT FILING with its position and the `permission`
 * failure class, and nothing is filed. Also here, the plan's arms closed in
 * the same slice: records of a kind the same plan defines resolve against the
 * plan (678f3b), and an applied plan's receipt maps every step's ref to the
 * id it got (251a3e).
 *
 * Driven through the REAL hub auth door (W1 fence + `runWithGrant`), the real
 * capture route and the real capture core, each key's grant a real `grants`
 * row, on PGlite. Mocked: the key lookup, the guest check, the sub-token
 * mapping, the audit and event logs, the two proposal writers (observed), the
 * agent-governance verdict, graph placement (abstains), and the doors behind
 * the materializer (stub callers: the REAL `materializeCompositeGraph` runs
 * over them). Cannot see: production Postgres, a real minted app token, the
 * real session and document doors an approval calls.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

interface Filed {
  terminal: "pending" | "auto";
  workspaceId: string | null;
  proposalType: string;
  data: Record<string, unknown>;
}

const h = vi.hoisted(() => {
  const uuid = () => globalThis.crypto.randomUUID();
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    getApiKeyStatus: vi.fn(),
    decision: "propose" as "propose" | "execute",
    filed: [] as Array<{
      terminal: "pending" | "auto";
      workspaceId: string | null;
      proposalType: string;
      data: Record<string, unknown>;
    }>,
    /** What the stub doors behind the materializer were asked to make. */
    made: [] as string[],
    /** A no-op event log (it appends over its own connection). Never thenable. */
    noopEvents: () =>
      new Proxy(
        {},
        {
          get: (_t, prop) =>
            prop === "then" ? undefined : async () => ({ id: uuid() }),
        }
      ),
    /** The doors an approval calls, as stubs that record what they made. */
    stubDoors(made: string[]) {
      return {
        entityCaller: {
          create: async (input: { title?: string }) => {
            made.push(`entity:${input.title}`);
            return { id: uuid() };
          },
        },
        relationCaller: { create: async () => ({ id: uuid() }) },
        planCallers: {
          projectCaller: {
            create: async () => ({ id: uuid(), linked: false }),
            setSubject: async () => undefined,
          },
          sessionCaller: {
            create: async (input: { goal: string }) => {
              made.push(`session:${input.goal}`);
              return { id: uuid() };
            },
            update: async () => ({ before: {}, after: {} }),
          },
          linkCaller: {
            create: async () => ({ linkId: uuid(), preExisting: false }),
            createCrossKind: async () => ({
              linkId: uuid(),
              preExisting: false,
            }),
            remove: async () => ({ removed: true }),
          },
          documentCaller: {
            create: async (input: { title: string }) => {
              made.push(`document:${input.title}`);
              return { id: uuid() };
            },
          },
          trackCaller: {
            create: async () => ({ id: uuid(), linked: false }),
            addBlockers: async () => ({ linkIds: [] }),
          },
          compensate: async () => ({ undone: {}, notCompensated: [] }),
        },
      };
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: h.noopEvents(),
    EventRepository: class {
      constructor() {
        return h.noopEvents();
      }
    },
    // Placement abstains: a graph with no space stays pod-wide.
    resolveGraphWorkspaceFromSlugs: vi.fn(async () => ({
      workspaceId: null,
      rung: 6,
      reason: "pod-wide",
      confidence: 1,
      candidates: [],
      ask: false,
    })),
  };
});
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/database/agent-governance")
  >()),
  resolveAgentGovernanceDecision: vi.fn(async () => ({
    decision: h.decision,
  })),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: globalThis.crypto.randomUUID() })),
}));
vi.mock(
  "../../../services/agent-identity-service.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getAgentFocusProjectId: vi.fn(async () => null),
  })
);
// The two terminals a door files through: observed, never written.
vi.mock("../../../utils/event-backed-proposal.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const record =
    (terminal: "pending" | "auto") =>
    async (input: {
      id?: string;
      workspaceId?: string | null;
      proposalType: string;
      data?: Record<string, unknown>;
    }) => {
      const id = input.id ?? globalThis.crypto.randomUUID();
      h.filed.push({
        terminal,
        workspaceId: input.workspaceId ?? null,
        proposalType: input.proposalType,
        data: input.data ?? {},
      });
      return {
        proposal: {
          id,
          status: terminal === "auto" ? "auto_approved" : "pending",
          data: input.data ?? {},
          workspaceId: input.workspaceId ?? null,
        },
        requestedEvent: null,
        completedEvent: null,
        correlationId: "c",
      };
    };
  return {
    ...actual,
    createEventBackedProposal: record("pending"),
    createAutoApprovedProposal: record("auto"),
  };
});
// The REAL materializer, over stub doors (the session and document doors are
// not what this file is about).
vi.mock("../../../utils/materialize-composite.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../utils/materialize-composite.js")
    >();
  return {
    ...actual,
    materializeCompositeGraph: vi.fn(
      async (
        ops: Parameters<typeof actual.materializeCompositeGraph>[0],
        _entityCaller: unknown,
        _relationCaller: unknown,
        onRelationError: Parameters<typeof actual.materializeCompositeGraph>[3],
        options: Parameters<typeof actual.materializeCompositeGraph>[4]
      ) => {
        const doors = h.stubDoors(h.made);
        return actual.materializeCompositeGraph(
          ops,
          doors.entityCaller,
          doors.relationCaller,
          onRelationError,
          {
            ...options,
            // The re-submit store writes through an ON CONFLICT the PGlite
            // tables (built from the Drizzle columns) have no index for.
            idempotency: undefined,
            facetCaller: undefined,
            planCallers: doors.planCallers as never,
          }
        );
      }
    ),
  };
});
vi.mock("../../../utils/pending-capture-dedup.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  findPriorCaptureGraphProposal: vi.fn(async () => null),
}));
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  ProfileResolutionService,
  db,
  findUserDefaultWorkspaceId,
  runWithGrant,
} from "@synap/database";
// Registers the grant read provider the database floors call (as the API does
// at load) — otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { NotificationService } from "../../../notifications/NotificationService.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { grantDenialCodeMiddleware } from "../_middleware/grant-denial-code.js";
import { registerCaptureRoutes } from "./capture.js";
import { registerProjectsRoutes } from "./projects.js";
import { registerTracksRoutes } from "./tracks.js";
import { getObjectGraph } from "../../../services/object-graph/graph-service.js";
import { createProjectGoverned } from "../../../services/projects/create-project.js";
import {
  resolveTrackFiling,
  startTrack,
} from "../../../services/tracks/tracks-service.js";
import { materializeCompositeGraph } from "../../../utils/materialize-composite.js";
import { dryRunCaptureGraph } from "../../../services/capture-agent/submit-capture-graph.js";
import { fenceCaptureGraphOperations } from "../../../services/capture-agent/fenced-capture-graph.js";
import type { HubHono, HubVariables } from "./_shared.js";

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

const OWNER = randomUUID(); // the person who connected the app (pod owner)
const AGENT = randomUUID(); // the app's own agent
const CRM = randomUUID();
const BRAND = randomUUID(); // the owner's other space, never granted to the app
const PERSON_KIND = randomUUID();
const SESSION_BRAND = randomUUID();
/** Existing projects of the owner, one in each space. */
const PROJECT_BRAND = randomUUID();
const PROJECT_CRM = randomUUID();
/** Their goals, and one of a person the owner shares nothing with. */
const GOAL_BRAND = randomUUID();
const GOAL_CRM = randomUUID();
const GOAL_STRANGER = randomUUID();

interface Key {
  id: string;
  permissions: string[];
  workspaceIds: string[] | null;
}
/** Records, sessions, notes and links, whatever the place. */
const PLANNER = [
  "entity.*.read",
  "entity.*.create",
  "entity.*.update",
  "relation.create",
  "document.create",
  "session.create",
  "link.create",
  "project.read",
];
const KEYS = {
  /** The CRM app's agent: records, sessions, their notes and kinds — in CRM only. */
  crm: {
    id: randomUUID(),
    permissions: [
      "entity.*.read",
      "entity.*.create",
      "entity.*.update",
      "relation.create",
      "document.create",
      "session.create",
      "session.update",
      "link.create",
      "view.create",
      "profile.create",
    ],
    workspaceIds: [CRM],
  },
  /** The CRM app, records and notes only: no session. */
  crmRecords: {
    id: randomUUID(),
    permissions: ["entity.*.read", "entity.*.create", "document.create"],
    workspaceIds: [CRM],
  },
  /** "Full access" ticked in CRM: a `*` pinned to one space is still fenced. */
  crmStar: { id: randomUUID(), permissions: ["*"], workspaceIds: [CRM] },
  /**
   * A connected AI's key: limited by its verbs, not to a space (the AI
   * preset's shape). Fenced all the same: it files nothing pod-wide.
   */
  verbsOnly: {
    id: randomUUID(),
    permissions: [
      "entity.*.read",
      "entity.*.create",
      "relation.create",
      "document.create",
    ],
    workspaceIds: null,
  },
  /** The AI preset's shape again, with projects and goals in it. */
  planner: {
    id: randomUUID(),
    permissions: [...PLANNER, "project.create", "track.create"],
    workspaceIds: null,
  },
  /** The same, projects only. */
  plannerNoGoals: {
    id: randomUUID(),
    permissions: [...PLANNER, "project.create"],
    workspaceIds: null,
  },
  /** Everything `planner` holds, limited to CRM. */
  plannerCrm: {
    id: randomUUID(),
    permissions: [...PLANNER, "project.create", "track.create"],
    workspaceIds: [CRM],
  },
  /** Limited to CRM, and no project or goal either. */
  plannerCrmNoGoals: {
    id: randomUUID(),
    permissions: PLANNER,
    workspaceIds: [CRM],
  },
} satisfies Record<string, Key>;
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    OWNER,
    "owner@example.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, "app-agent@example.test", OWNER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  for (const [ws, name] of [
    [CRM, "CRM"],
    [BRAND, "Brand"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
    // The app's agent is a member of both: this file is about the GRANT.
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), ws, AGENT]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id) values
       ($1,'person','Person','kind','system','pod',true,'{}'::jsonb,null)`,
    [PERSON_KIND]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status) values ($1,$2,$3,'Brand launch','active')`,
    [SESSION_BRAND, OWNER, BRAND]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1,$3,$4,'Brand book','active'), ($2,$3,$5,'CRM move','active')`,
    [PROJECT_BRAND, PROJECT_CRM, OWNER, BRAND, CRM]
  );
  const strangersProject = randomUUID();
  const stranger = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,null,'Private','active')`,
    [strangersProject, stranger]
  );
  for (const [id, projectId, userId] of [
    [GOAL_BRAND, PROJECT_BRAND, OWNER],
    [GOAL_CRM, PROJECT_CRM, OWNER],
    [GOAL_STRANGER, strangersProject, stranger],
  ])
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status) values ($1,$2,$3,'A goal','active')`,
      [id, projectId, userId]
    );
  for (const k of Object.values(KEYS)) {
    // The act-as link a minted key carries: the app's agent acts for its person.
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,$3,true)`,
      [k.id, AGENT, OWNER]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        AGENT,
        OWNER,
        `{${k.permissions.join(",")}}`,
        k.workspaceIds ? `{${k.workspaceIds.join(",")}}` : null,
      ]
    );
  }
  // No kind overlay to validate against: the preflight stays advisory.
  vi.spyOn(
    ProfileResolutionService.prototype,
    "resolveProfile"
  ).mockResolvedValue(null as never);
  vi.spyOn(NotificationService, "create").mockResolvedValue(undefined as never);
}, 120_000);

afterAll(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  h.filed.length = 0;
  h.made.length = 0;
  h.decision = "propose";
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key: Key = KEYS[bearer.replace(/^synap_/, "") as KeyName];
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: AGENT,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read", "hub-protocol.write"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  // As mounted in production: outside auth, so a grant refusal gains its code.
  hub.use("/*", grantDenialCodeMiddleware as never);
  hub.use("/*", hubAuthMiddleware as never);
  registerCaptureRoutes(hub);
  registerProjectsRoutes(hub);
  registerTracksRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const post = (
  key: KeyName,
  body: Record<string, unknown>,
  path = "/capture/graph"
) => {
  const json = JSON.stringify(body);
  return app().request(`/api/hub${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer synap_${key}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(json)),
    },
    body: json,
  });
};

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

type Op = Record<string, unknown> & { op: string };
const opsOf = (f: Filed | undefined): Op[] =>
  ((f?.data.operations as Op[] | undefined) ?? []).filter(Boolean);

/** A record, the session that works it, and the note that session keeps. */
const threeStepPlan = {
  workspaceId: CRM,
  entities: [{ ref: "ada", profileSlug: "person", title: "Ada Lovelace" }],
  sessions: [
    { ref: "call", goal: "Call Ada about the renewal", subjectRef: "ada" },
  ],
  documents: [
    {
      ref: "notes",
      title: "Call notes",
      content: "What Ada said about the renewal.",
      sessionRef: "call",
    },
  ],
};

describe("a key limited to CRM files a whole plan inside CRM", () => {
  it("one request holds the 3 steps; approved once, all 3 land", async () => {
    const res = await post("crm", threeStepPlan);
    const body = await json(res);
    expect(res.status, JSON.stringify(body)).toBe(200);
    // ONE proposal, pending, in CRM, carrying every step.
    expect(h.filed).toHaveLength(1);
    expect(h.filed[0]!.terminal).toBe("pending");
    expect(h.filed[0]!.workspaceId).toBe(CRM);
    const ops = opsOf(h.filed[0]);
    expect(ops.map((o) => o.op).sort()).toEqual([
      "create_document",
      "create_entity",
      "create_session",
    ]);
    // The record lands in CRM, never pod-wide.
    expect(ops.find((o) => o.op === "create_entity")!.targetWorkspaceId).toBe(
      CRM
    );

    // The person's ONE approval runs the materializer once over the filed
    // operations: every step lands.
    const result = await materializeCompositeGraph(
      ops as never,
      {} as never,
      {} as never
    );
    expect(h.made.sort()).toEqual([
      "document:Call notes",
      "entity:Ada Lovelace",
      "session:Call Ada about the renewal",
    ]);
    expect(result.sessions).toHaveLength(1);
    expect(result.documents).toHaveLength(1);
  });

  it("applied at once, the receipt maps every step's ref to the id it got", async () => {
    h.decision = "execute";
    const res = await post("crm", threeStepPlan);
    const body = await json(res);
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(h.filed[0]!.terminal).toBe("auto");
    const plan = body.plan as {
      materializedIds?: Record<string, { op: string; id: string }>;
    };
    expect(Object.keys(plan.materializedIds ?? {}).sort()).toEqual([
      "ada",
      "call",
      "notes",
    ]);
    expect(plan.materializedIds!.call!.op).toBe("create_session");
    expect(plan.materializedIds!.notes!.op).toBe("create_document");
  });
});

describe("a graph no space was named or inferred for (finding 86b0b2c3)", () => {
  it("from a fenced key lands in the person's default space, said on the receipt, never refused", async () => {
    // Before: 403 "A key limited to spaces captures into one of its spaces"
    // on every linked capture, even on a pod with one space to file into.
    const fallback = await findUserDefaultWorkspaceId(db, OWNER);
    expect(fallback).not.toBeNull();
    const res = await post("verbsOnly", {
      entities: [
        { ref: "ada", profileSlug: "person", title: "Ada Lovelace" },
        { ref: "bob", profileSlug: "person", title: "Bob Byron" },
      ],
    });
    const body = await json(res);
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(h.filed).toHaveLength(1);
    expect(h.filed[0]!.workspaceId).toBe(fallback);
    for (const op of opsOf(h.filed[0]).filter((o) => o.op === "create_entity"))
      expect(op.targetWorkspaceId).toBe(fallback);
    expect((body.placement as { workspaceId?: string }).workspaceId).toBe(
      fallback
    );
  });
});

describe("a step outside CRM is refused at filing, named, with its class", () => {
  const expectRefused = async (
    key: KeyName,
    body: Record<string, unknown>,
    op: string
  ) => {
    const res = await post(key, body);
    const out = await json(res);
    expect(res.status, JSON.stringify(out)).toBe(403);
    expect(out.errorClass).toBe("permission");
    expect((out.step as { op: string }).op).toBe(op);
    expect(String(out.error)).toContain("Nothing was filed");
    expect(h.filed).toEqual([]);
    return out;
  };

  it("a session spawned from a session in Brand", async () => {
    const out = await expectRefused(
      "crm",
      {
        ...threeStepPlan,
        sessions: [
          { ...threeStepPlan.sessions[0], parentSessionId: SESSION_BRAND },
        ],
      },
      "create_session"
    );
    expect((out.step as { ref: string }).ref).toBe("call");
    // A grant refusal: the code a client reads beside the class.
    expect(out.code).toBe("GRANT_DENIED");
  });

  it("a list in Brand, even for a `*` pinned to CRM", async () => {
    await expectRefused(
      "crmStar",
      {
        workspaceId: CRM,
        entities: [{ ref: "ada", profileSlug: "person", title: "Ada" }],
        views: [
          {
            ref: "leads",
            name: "Leads",
            viewType: "table",
            workspaceId: BRAND,
            scopeProfileSlugs: ["person"],
          },
        ],
      },
      "create_view"
    );
  });

  it("a project, which no space holds", async () => {
    await expectRefused(
      "crmStar",
      {
        workspaceId: CRM,
        entities: [{ ref: "ada", profileSlug: "person", title: "Ada" }],
        projects: [{ ref: "p1", name: "Ada renewal", evidenceRefs: ["ada"] }],
      },
      "create_project"
    );
  });

  it("a skill, an automation or a new playbook, even in CRM for a `*` pinned to CRM: it would run as the person (decision 15d8816a)", async () => {
    const out = await expectRefused(
      "crmStar",
      {
        workspaceId: CRM,
        entities: [{ ref: "ada", profileSlug: "person", title: "Ada" }],
        skills: [
          {
            ref: "style",
            name: "Call style",
            slug: "crm/call-style",
            body: "Keep calls short.",
            scope: "workspace",
          },
        ],
      },
      "create_skill"
    );
    expect(String(out.error)).toContain("cannot file a skill");
    const grant = {
      scopes: [{ permissions: ["*"], workspaceIds: [CRM] }],
      clientId: null,
    } as unknown as Parameters<typeof fenceCaptureGraphOperations>[2];
    for (const op of [
      "create_automation",
      "update_automation",
      "create_playbook",
      "update_skill",
    ])
      await expect(
        fenceCaptureGraphOperations(
          [{ op, ref: "x", automationId: randomUUID() } as never],
          { workspaceId: CRM, bindingCount: 0 },
          grant
        ),
        op
      ).rejects.toMatchObject({ code: "FORBIDDEN", step: { op } });
  });

  // Review 8a3cf0d7: the plan and the direct doors read ONE rule for these
  // six acts (the gate's rung 0, `FENCED_KEY_NEVER_FILES`). Rules out a fork
  // in either direction: a plan filing what the door refuses, or refusing
  // the playbook step edit the CRM and Content Studio make through the door.
  it("files a skill, automation or playbook step exactly when its direct door would (one rule, six acts)", async () => {
    const pbCrm = randomUUID();
    const pbBrand = randomUUID();
    await q(
      `insert into playbooks (id, created_by, workspace_id, name, goal_template) values ($1, $3, $4, 'Follow up', 'Follow up'), ($2, $3, $5, 'Brand review', 'Brand review')`,
      [pbCrm, pbBrand, OWNER, CRM, BRAND]
    );
    const grant = {
      scopes: [
        {
          permissions: [
            "skill.create",
            "skill.update",
            "automation.create",
            "automation.update",
            "playbook.create",
            "playbook.update",
          ],
          workspaceIds: [CRM],
        },
      ],
      clientId: null,
    } as unknown as Parameters<typeof fenceCaptureGraphOperations>[2];
    const { grantWriteDenial } =
      await import("../../../utils/grant-write-check.js");
    const acts = [
      {
        op: "create_skill",
        subjectType: "skill",
        action: "create",
        where: CRM,
      },
      {
        op: "update_skill",
        subjectType: "skill",
        action: "update",
        where: CRM,
        skillId: randomUUID(),
      },
      {
        op: "create_automation",
        subjectType: "automation",
        action: "create",
        where: CRM,
      },
      {
        op: "update_automation",
        subjectType: "automation",
        action: "update",
        where: CRM,
        automationId: randomUUID(),
      },
      {
        op: "create_playbook",
        subjectType: "playbook",
        action: "create",
        where: CRM,
      },
      {
        op: "update_playbook",
        subjectType: "playbook",
        action: "update",
        where: CRM,
        playbookId: pbCrm,
      },
      {
        op: "update_playbook",
        subjectType: "playbook",
        action: "update",
        where: BRAND,
        playbookId: pbBrand,
      },
    ] as const;
    const verdicts: string[] = [];
    for (const { subjectType, action, where, ...step } of acts) {
      const door =
        (await grantWriteDenial(
          { subjectType, action, workspaceId: where },
          grant as never
        )) === null;
      const plan = await fenceCaptureGraphOperations(
        [{ ...step, ref: "x", patch: { name: "Renamed" } } as never],
        { workspaceId: CRM, bindingCount: 0 },
        grant
      ).then(
        () => true,
        () => false
      );
      expect(plan, `${step.op} in ${where === CRM ? "CRM" : "BRAND"}`).toBe(
        door
      );
      verdicts.push(`${step.op}:${plan ? "files" : "refused"}`);
    }
    // And the rule itself: only a playbook's change, where the key may write.
    expect(verdicts).toEqual([
      "create_skill:refused",
      "update_skill:refused",
      "create_automation:refused",
      "update_automation:refused",
      "create_playbook:refused",
      "update_playbook:files",
      "update_playbook:refused",
    ]);
  });

  // Founder, 22 Dec 2026: a key NOT limited to spaces (the AI preset's shape)
  // files these steps in a plan exactly when its direct door would. Before,
  // the plan refused them for any fenced key ("A key limited to spaces cannot
  // file a playbook") while `synap_create_playbook` filed the same playbook.
  it("a key not limited to spaces files them as its direct door does (pod-wide grant)", async () => {
    const pbBrand = randomUUID();
    await q(
      `insert into playbooks (id, created_by, workspace_id, name, goal_template) values ($1, $2, $3, 'Brand review', 'Brand review')`,
      [pbBrand, OWNER, BRAND]
    );
    const grant = {
      scopes: [
        {
          permissions: [
            "skill.create",
            "skill.update",
            "automation.create",
            "automation.update",
            "playbook.create",
            "playbook.update",
          ],
          workspaceIds: null,
        },
      ],
      clientId: null,
    } as unknown as Parameters<typeof fenceCaptureGraphOperations>[2];
    const { grantWriteDenial } =
      await import("../../../utils/grant-write-check.js");
    const acts = [
      { op: "create_skill", subjectType: "skill", action: "create" },
      {
        op: "update_skill",
        subjectType: "skill",
        action: "update",
        skillId: randomUUID(),
      },
      { op: "create_automation", subjectType: "automation", action: "create" },
      {
        op: "update_automation",
        subjectType: "automation",
        action: "update",
        automationId: randomUUID(),
      },
      { op: "create_playbook", subjectType: "playbook", action: "create" },
      {
        op: "update_playbook",
        subjectType: "playbook",
        action: "update",
        playbookId: pbBrand,
      },
    ] as const;
    for (const { subjectType, action, ...step } of acts) {
      const door =
        (await grantWriteDenial(
          { subjectType, action, workspaceId: CRM },
          grant as never
        )) === null;
      expect(door, `${step.op}: its direct door files it`).toBe(true);
      await expect(
        fenceCaptureGraphOperations(
          [{ ...step, ref: "x", patch: { name: "Renamed" } } as never],
          { workspaceId: CRM, bindingCount: 0 },
          grant
        ),
        step.op
      ).resolves.toBeUndefined();
    }
  });

  it("a session the key's grant does not allow, in CRM", async () => {
    const out = await expectRefused(
      "crmRecords",
      threeStepPlan,
      "create_session"
    );
    expect(String(out.error)).toContain("session.create");
  });
});

describe("a project and a goal: limited to spaces or not, scope held or not", () => {
  /** A thing, its project, its goal, and the first session. */
  const plan = {
    workspaceId: CRM,
    entities: [{ ref: "ada", profileSlug: "person", title: "Ada Lovelace" }],
    projects: [{ ref: "p", name: "Ada renewal", subjectRef: "ada" }],
    tracks: [{ ref: "g", name: "Ada renews", projectRef: "p" }],
    sessions: [{ ref: "s", goal: "Call Ada", projectRef: "p", trackRef: "g" }],
  };
  const onlyProject = {
    workspaceId: CRM,
    entities: plan.entities,
    projects: plan.projects,
  };
  const LIMITED = /limited to spaces/;
  const NOT_ALLOWED = (key: string) =>
    new RegExp(`grant does not allow "${key.replace(".", "\\.")}"`);

  it("a plan: filed for review by a key with no space limit that holds both", async () => {
    // Applied at once is governance's call: here it asks, as by default.
    const res = await post("planner", plan);
    const body = await json(res);
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(h.filed).toHaveLength(1);
    expect(h.filed[0]!.terminal).toBe("pending");
    expect(
      opsOf(h.filed[0])
        .map((o) => o.op)
        .sort()
    ).toEqual([
      "create_entity",
      "create_project",
      "create_session",
      "create_track",
    ]);
  });

  it.each<[string, KeyName, Record<string, unknown>, string, RegExp]>([
    [
      "no limit, no goal scope: the whole plan, for its one goal step",
      "plannerNoGoals",
      plan,
      "create_track",
      NOT_ALLOWED("track.create"),
    ],
    [
      "no limit, neither scope",
      "verbsOnly",
      onlyProject,
      "create_project",
      NOT_ALLOWED("project.create"),
    ],
    [
      "limited, both scopes",
      "plannerCrm",
      onlyProject,
      "create_project",
      LIMITED,
    ],
    [
      "limited, both scopes, a goal in a project that exists",
      "plannerCrm",
      {
        workspaceId: CRM,
        tracks: [{ ref: "g", name: "Goal", projectId: PROJECT_BRAND }],
      },
      "create_track",
      LIMITED,
    ],
    ["limited, a `*`", "crmStar", onlyProject, "create_project", LIMITED],
    [
      "limited, neither scope",
      "plannerCrmNoGoals",
      onlyProject,
      "create_project",
      LIMITED,
    ],
  ])(
    "a plan: %s, is refused whole, with the true reason",
    async (_what, key, body, op, why) => {
      const res = await post(key, body);
      const out = await json(res);
      expect(res.status, JSON.stringify(out)).toBe(403);
      expect((out.step as { op: string }).op).toBe(op);
      expect(String(out.error)).toMatch(why);
      if (why !== LIMITED) expect(String(out.error)).not.toMatch(LIMITED);
      expect(h.filed).toEqual([]);
    }
  );

  it("a plan: a session that names an existing goal's project step is refused to a limited key", async () => {
    const res = await post("plannerCrm", {
      workspaceId: CRM,
      sessions: [{ ref: "s", goal: "Call Ada", trackId: randomUUID() }],
    });
    expect(res.status).toBe(403);
    expect(String((await json(res)).error)).toMatch(LIMITED);
    expect(h.filed).toEqual([]);
  });

  it("other steps outside one space stay refused to a key with no limit, without saying it has one", async () => {
    const res = await post("planner", {
      workspaceId: CRM,
      entities: plan.entities,
      workspaces: [{ ref: "w", name: "New space" }],
    });
    const out = await json(res);
    expect(res.status, JSON.stringify(out)).toBe(403);
    expect((out.step as { op: string }).op).toBe("create_workspace");
    expect(String(out.error)).toContain("without full access");
    expect(String(out.error)).not.toMatch(LIMITED);
  });

  it("two scopes never add up: reaching everywhere with one, creating projects in CRM with the other", async () => {
    const grant = {
      scopes: [
        {
          permissions: ["entity.*.read", "entity.*.create"],
          workspaceIds: null,
        },
        {
          permissions: ["project.create", "track.create"],
          workspaceIds: [CRM],
        },
      ],
      clientId: null,
    } as unknown as Parameters<typeof fenceCaptureGraphOperations>[2];
    for (const op of [
      { op: "create_project", ref: "p", name: "P" },
      { op: "create_track", ref: "g", name: "G", projectId: PROJECT_BRAND },
    ])
      await expect(
        fenceCaptureGraphOperations(
          [op as never],
          { workspaceId: CRM, bindingCount: 0 },
          grant
        ),
        op.op
      ).rejects.toThrow(
        /outside the spaces, projects or records it is limited/
      );
  });

  it("the dry run says what filing does", async () => {
    const problems = async (key: KeyName) => {
      const { permissions, workspaceIds } = KEYS[key] as Key;
      const checked = await runWithGrant(
        { scopes: [{ permissions, workspaceIds }], clientId: null } as never,
        () =>
          dryRunCaptureGraph(db as never, {
            userId: OWNER,
            workspaceId: CRM,
            entities: plan.entities as never,
            relations: [],
            plan: { projects: plan.projects, tracks: plan.tracks } as never,
          })
      );
      expect(checked.fenceRefusal).toBeUndefined();
      return checked.planProblems.map((p) => p.op);
    };
    expect(await problems("planner")).toEqual([]);
    expect(await problems("plannerNoGoals")).toEqual(["create_track"]);
    expect(await problems("plannerCrm")).toEqual(["create_project"]);
  });

  // The two single acts, by their own REST door and as the MCP tools call it.
  const project = (workspaceId?: string) => ({
    path: "/projects",
    body: { name: "Solo project", ...(workspaceId ? { workspaceId } : {}) },
    call: () =>
      createProjectGoverned({
        userId: OWNER,
        agentUserId: AGENT,
        door: "mcp",
        name: "Solo project",
        ...(workspaceId ? { workspaceId } : {}),
      }),
  });
  const goal = (projectId: string) => ({
    path: "/tracks",
    body: { name: "Solo goal", projectId },
    call: () =>
      startTrack({
        name: "Solo goal",
        projectId,
        actor: { userId: OWNER, agentUserId: AGENT, source: "mcp" },
      }),
  });
  const both = async (
    key: KeyName,
    act: ReturnType<typeof project> | ReturnType<typeof goal>
  ) => {
    const res = await post(key, act.body, act.path);
    const { permissions, workspaceIds } = KEYS[key] as Key;
    const tool = await runWithGrant(
      { scopes: [{ permissions, workspaceIds }], clientId: null } as never,
      act.call as () => Promise<{ status: string }>
    ).then(
      (r) => r.status,
      (err: Error) => err.message
    );
    return { status: res.status, out: await json(res), tool };
  };

  it.each<
    [string, KeyName, ReturnType<typeof project> | ReturnType<typeof goal>]
  >([
    ["a project, no limit", "planner", project()],
    ["a goal, no limit", "planner", goal(PROJECT_BRAND)],
    // As before: the row is asked for inside the space the key is limited to.
    ["a project in CRM, limited to CRM", "plannerCrm", project(CRM)],
    [
      "a goal of a CRM project, limited to CRM",
      "plannerCrm",
      goal(PROJECT_CRM),
    ],
  ])("on its own door, asked for: %s", async (_what, key, act) => {
    const { status, out, tool } = await both(key, act);
    expect(status, JSON.stringify(out)).toBeLessThan(300);
    expect(out.status).toBe("proposed");
    expect(tool).toBe("proposed");
  });

  it.each<
    [
      string,
      KeyName,
      ReturnType<typeof project> | ReturnType<typeof goal>,
      RegExp,
      number,
    ]
  >([
    [
      "a project, no limit, no scope",
      "verbsOnly",
      project(),
      NOT_ALLOWED("project.create"),
      403,
    ],
    [
      "a goal, no limit, no scope",
      "plannerNoGoals",
      goal(PROJECT_BRAND),
      NOT_ALLOWED("track.create"),
      403,
    ],
    // The permission is there: the place refuses it, and it says so.
    [
      "a project in no space, limited",
      "plannerCrm",
      project(),
      /"project\.create" outside the spaces, projects or records it is limited to/,
      403,
    ],
    [
      "a project in Brand, limited to CRM",
      "plannerCrm",
      project(BRAND),
      /"project\.create" in workspace/,
      403,
    ],
    [
      "a goal of a Brand project, limited to CRM: it reads no such project",
      "plannerCrm",
      goal(PROJECT_BRAND),
      /Project not found/,
      404,
    ],
    [
      "a project in CRM, limited, no scope",
      "plannerCrmNoGoals",
      project(CRM),
      NOT_ALLOWED("project.create"),
      403,
    ],
    [
      "a goal of a CRM project, limited, no scope",
      "plannerCrmNoGoals",
      goal(PROJECT_CRM),
      NOT_ALLOWED("track.create"),
      403,
    ],
  ])("on its own door, refused: %s", async (_what, key, act, refusal, code) => {
    const { status, out, tool } = await both(key, act);
    expect(status, JSON.stringify(out)).toBe(code);
    expect(String(out.error)).toMatch(refusal);
    expect(tool).toMatch(refusal);
    expect(h.filed).toEqual([]);
  });
});

describe("a plan that names an existing goal asks what the key may read, as the other doors do", () => {
  type Grant = Parameters<typeof fenceCaptureGraphOperations>[2];
  const grantOf = (...scopes: Array<Record<string, unknown>>) =>
    ({ scopes, clientId: null }) as unknown as Grant;
  const WRITES = [...PLANNER, "project.create", "track.create"];
  const everywhere = (permissions: string[]) => ({
    permissions,
    workspaceIds: null,
  });
  const ref = { ref: "x" };
  /** Every step of a plan that takes the id of an existing goal. */
  const NAMES_A_GOAL: Array<[string, (id: string) => object]> = [
    [
      "a session that works toward it",
      (trackId) => ({ sessions: [{ ...ref, goal: "Do it", trackId }] }),
    ],
    [
      "a session that waits on it",
      (toTrackId) => ({
        sessions: [{ ...ref, goal: "Do it" }],
        links: [{ type: "blocked_by", fromRef: "x", toTrackId }],
      }),
    ],
    [
      "a goal that serves it",
      (parentGoalId) => ({
        tracks: [
          { ...ref, name: "Part", projectId: PROJECT_BRAND, parentGoalId },
        ],
      }),
    ],
    [
      "a goal that waits on it",
      (id) => ({
        tracks: [
          {
            ...ref,
            name: "Next",
            projectId: PROJECT_BRAND,
            blockedByTrackIds: [id],
          },
        ],
      }),
    ],
  ];
  const problemsOf = async (grant: Grant | null, plan: object) => {
    const run = () =>
      dryRunCaptureGraph(db as never, {
        userId: OWNER,
        workspaceId: CRM,
        entities: [],
        relations: [],
        plan: plan as never,
      });
    const checked = await (grant ? runWithGrant(grant, run) : run());
    expect(checked.fenceRefusal).toBeUndefined();
    return checked.planProblems.map((p) => p.message);
  };
  /** The single door's own answer: may a session be filed into this goal? */
  const singleDoor = (grant: Grant | null, trackId: string) => {
    const run = () =>
      resolveTrackFiling({ trackId, actor: { userId: OWNER } }).then(
        () => true,
        () => false
      );
    return grant ? runWithGrant(grant, run) : run();
  };

  const GRANTS: Array<[string, Grant | null, boolean]> = [
    ["no key: the person", null, true],
    ["full access", grantOf(everywhere(["*"])), true],
    [
      "no limit, may read goals",
      grantOf(everywhere([...WRITES, "track.read"])),
      true,
    ],
    ["no limit, may not read goals", grantOf(everywhere(WRITES)), false],
    [
      "no limit on its writes, reads the goals of the CRM project only",
      grantOf(everywhere(WRITES), {
        permissions: ["track.read"],
        workspaceIds: null,
        projectIds: [PROJECT_CRM],
      }),
      false,
    ],
  ];
  describe.each(GRANTS)("%s", (_key, grant, allowed) => {
    it.each(NAMES_A_GOAL)("%s", async (_step, plan) => {
      expect(await singleDoor(grant, GOAL_BRAND)).toBe(allowed);
      expect(await problemsOf(grant, plan(GOAL_BRAND))).toEqual(
        allowed ? [] : [`goal ${GOAL_BRAND} was not found`]
      );
    });

    it.each(NAMES_A_GOAL)(
      "%s: never one the person cannot see",
      async (_step, plan) => {
        expect(await singleDoor(grant, GOAL_STRANGER)).toBe(false);
        expect(await problemsOf(grant, plan(GOAL_STRANGER))).toEqual([
          `goal ${GOAL_STRANGER} was not found`,
        ]);
      }
    );
  });

  it.each(GRANTS)(
    "the graph of a goal names it to the same keys: %s",
    async (_key, grant, allowed) => {
      const read = () => getObjectGraph(OWNER, "track", GOAL_BRAND);
      const graph = await (grant ? runWithGrant(grant, read) : read());
      expect(graph.object.name === "A goal").toBe(allowed);
      expect(graph.found).toBe(allowed);
    }
  );

  it("one that reads the goals of a project names those", async () => {
    const grant = GRANTS.at(-1)![1];
    expect(await singleDoor(grant, GOAL_CRM)).toBe(true);
    for (const [, plan] of NAMES_A_GOAL.slice(0, 2))
      expect(await problemsOf(grant, plan(GOAL_CRM))).toEqual([]);
  });

  it("filing says what the dry run says, and files nothing", async () => {
    const res = await post("planner", {
      workspaceId: CRM,
      sessions: [{ ref: "s", goal: "Do it", trackId: GOAL_BRAND }],
    });
    const out = await json(res);
    expect(res.status, JSON.stringify(out)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(out)).toContain(`goal ${GOAL_BRAND} was not found`);
    expect(h.filed).toEqual([]);
  });
});

describe("the dry run runs the fence filing runs (22 Dec 2026)", () => {
  // Before, `validate: true` answered `valid` for a plan whose real send was
  // refused by the fence: the dry run never ran it.
  const skillPlan = {
    skills: [
      {
        ref: "style",
        name: "Call style",
        slug: "crm/call-style",
        body: "Keep calls short.",
        scope: "workspace",
      },
    ],
  };
  it("names the step a key limited to spaces may not file", async () => {
    const grant = {
      scopes: [{ permissions: ["*"], workspaceIds: [CRM] }],
      clientId: null,
    } as never;
    const checked = await runWithGrant(grant, () =>
      dryRunCaptureGraph(db as never, {
        userId: OWNER,
        workspaceId: CRM,
        entities: [],
        relations: [],
        plan: skillPlan as never,
      })
    );
    expect(checked.planProblems).toEqual([
      expect.objectContaining({
        op: "create_skill",
        ref: "style",
        message: expect.stringContaining("cannot file a skill"),
      }),
    ]);
  });

  it("finds nothing to refuse for a key not limited to spaces", async () => {
    const grant = {
      scopes: [{ permissions: ["skill.create"], workspaceIds: null }],
      clientId: null,
    } as never;
    const checked = await runWithGrant(grant, () =>
      dryRunCaptureGraph(db as never, {
        userId: OWNER,
        workspaceId: CRM,
        entities: [],
        relations: [],
        plan: skillPlan as never,
      })
    );
    expect(
      checked.planProblems.filter((p) => /limited to spaces/.test(p.message))
    ).toEqual([]);
    expect(checked.fenceRefusal).toBeUndefined();
  });
});

describe("records of a kind the same plan defines (678f3b)", () => {
  it("resolve against the plan, and its required fields are checked", async () => {
    const checked = await dryRunCaptureGraph(db as never, {
      userId: OWNER,
      workspaceId: CRM,
      entities: [
        {
          ref: "l1",
          profileSlug: "lead",
          title: "Lead one",
          properties: { stage: "new" },
        },
        { ref: "l2", profileSlug: "lead", title: "Lead two" },
      ] as never,
      relations: [],
      plan: {
        kinds: [
          {
            ref: "k1",
            slug: "lead",
            displayName: "Lead",
            fields: [{ slug: "stage", valueType: "string", required: true }],
          },
        ],
      },
    });
    expect(
      checked.unresolvedProfiles.filter((u) => u.profileSlug === "lead")
    ).toEqual([]);
    expect(checked.invalidEntities).toEqual([
      expect.objectContaining({
        label: "Lead two",
        errors: [expect.stringContaining('"stage" is required')],
      }),
    ]);
  });

  it("a key limited to CRM files the kind and its records as one plan", async () => {
    const res = await post("crm", {
      workspaceId: CRM,
      entities: [
        {
          ref: "l1",
          profileSlug: "lead",
          title: "Lead one",
          properties: { stage: "new" },
        },
      ],
      kinds: [
        {
          ref: "k1",
          slug: "lead",
          displayName: "Lead",
          fields: [{ slug: "stage", valueType: "string", required: true }],
        },
      ],
    });
    const body = await json(res);
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(h.filed).toHaveLength(1);
    const kind = opsOf(h.filed[0]).find((o) => o.op === "define_kind")!;
    // Pinned to CRM: its home is a space the key may write in.
    expect(kind.workspaceId).toBe(CRM);
  });
});
