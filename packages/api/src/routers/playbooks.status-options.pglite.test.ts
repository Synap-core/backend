/**
 * A playbook may not be SAVED naming a status its kind does not declare
 * (findings beb84658, 91ffc231): a stage's `subjectStatus` / `onApproved` and
 * an activator's `status` (`enters_status`, `count`, `schedule`) must be an
 * option of the kind's declared lifecycle. Through the REAL `playbooks.create`
 * / `playbooks.update` procedures, the REAL Hub / MCP door
 * (`createPlaybookDoor`) and the REAL revision check
 * (`assertRevisedPlaybookPayload`), on PGlite. Only governance, audit and
 * side effects are stubbed.
 *
 * Every door reaches the one check in `assertPlaybookDefinitionWritable`
 * (`services/playbooks/assert-status-options.ts`); the tests below pin it at
 * each door that matters, then the rules it keeps:
 *  - refused BEFORE the governance gate and before a row exists, with the real
 *    options listed;
 *  - the SAME-PLAN case: a status the plan's lifecycle declares is judged after
 *    it exists (refused before the option is declared, accepted once it is:
 *    a capture plan declares lifecycles in pass D, before its playbooks);
 *  - a kind with no declared lifecycle, and a playbook with no kind, keep
 *    working as before;
 *  - a stored playbook with an OLD wrong status stays editable: only what the
 *    edit brings is judged.
 *
 * NOT driven here: the proposal-approval replay (it calls the same
 * `playbooks.create` / `update` procedures) and the capture plan's own
 * materialiser (it calls `playbooks.create` after its lifecycle pass).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  gate: vi.fn(async () => ({ granted: true })),
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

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
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: h.gate,
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { assertRevisedPlaybookPayload, playbooksRouter } from "./playbooks.js";
import { createPlaybookDoor } from "./hub-protocol/playbook-doors.js";

const OWNER = randomUUID();
const WS = randomUUID();
const STORED = randomUUID();
const FINDING = randomUUID();
const NOTE = randomUUID();
const STATUS_DEF = randomUUID();

const OPTIONS = [
  { key: "open", category: "open" },
  { key: "fixing", category: "active" },
  { key: "in-review", category: "active" },
  { key: "fixed", category: "done" },
];

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const caller = () =>
  playbooksRouter.createCaller({
    authenticated: true,
    userId: OWNER,
    workspaceId: WS,
    workspaceRole: "owner",
  } as never);

async function declareOptions(options: unknown[]) {
  await q(`update property_defs set constraints = $1::jsonb where id = $2`, [
    JSON.stringify({ enumOptions: options }),
    STATUS_DEF,
  ]);
}

async function refusal(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e as { code?: string; message?: string }
  );
  expect(err, "expected the door to refuse").not.toBeNull();
  expect(err!.code).toBe("BAD_REQUEST");
  return err!.message ?? "";
}

async function playbookCount(): Promise<number> {
  const { rows } = await q(`select count(*)::int as n from playbooks`);
  return (rows[0] as { n: number }).n;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Builder',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
  for (const [id, slug] of [
    [FINDING, "finding"],
    [NOTE, "note"],
  ] as const) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, $2, $2, 'kind', 'workspace')`,
      [id, slug]
    );
  }
  // `finding` declares a lifecycle; `note` declares none.
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, 'finding-status', 'enum', $2::jsonb)`,
    [STATUS_DEF, JSON.stringify({ enumOptions: OPTIONS })]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
    [FINDING, STATUS_DEF]
  );
}, 120_000);

beforeEach(async () => {
  h.gate.mockClear();
  await declareOptions(OPTIONS);
  await h.client!.exec(`delete from playbooks;`);
  // A playbook stored BEFORE the rule, with an old wrong status on a stage
  // and on an activator.
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, params, input_strategy, channel_spec, expected_outputs, stages, criteria, status, executor, metadata, subject_profile, version)
     values ($1,$2,$3,'Old process','Work a finding','[]'::jsonb,'{"kind":"none"}'::jsonb,'{}'::jsonb,'[]'::jsonb,$4::jsonb,'[]'::jsonb,'draft','is-agent','{}'::jsonb,$5::jsonb,1)`,
    [
      STORED,
      WS,
      OWNER,
      JSON.stringify([
        {
          key: "triage",
          name: "Triage",
          category: "started",
          subjectStatus: "legacy",
        },
      ]),
      JSON.stringify({
        profileSlug: "finding",
        activators: [{ on: "enters_status", status: "gone", mode: "propose" }],
      }),
    ]
  );
});

const stage = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  name: key,
  category: "started",
  ...extra,
});

const create = (
  body: Record<string, unknown>,
  name = `P-${randomUUID().slice(0, 6)}`
) =>
  caller().create({
    workspaceId: WS,
    name,
    goalTemplate: "Work a finding",
    executor: "is-agent",
    status: "active",
    subjectProfile: { profileSlug: "finding" },
    ...body,
  } as never);

describe("playbooks.create refuses a status its kind does not declare", () => {
  it("a stage's subjectStatus: refused before the gate, no row, the real options listed", async () => {
    const before = await playbookCount();
    const msg = await refusal(
      create({ stages: [stage("design", { subjectStatus: "designing" })] })
    );
    expect(msg).toContain('stage "design" subjectStatus "designing"');
    expect(msg).toContain("open, fixing, in-review, fixed");
    expect(h.gate).not.toHaveBeenCalled();
    expect(await playbookCount()).toBe(before);
  });

  it("a stage's onApproved: refused, naming it", async () => {
    const msg = await refusal(
      create({ stages: [stage("plan", { onApproved: "planned" })] })
    );
    expect(msg).toContain('stage "plan" onApproved "planned"');
  });

  it("an activator's status (enters_status, count, schedule list): refused, naming only the wrong ones", async () => {
    for (const activator of [
      { on: "enters_status", status: "bogus", mode: "propose" },
      { on: "count", status: "bogus", min: 3, mode: "propose" },
    ]) {
      const msg = await refusal(create({ activators: [activator] }));
      expect(msg, activator.on).toContain(
        `${activator.on} activator status "bogus"`
      );
    }
    const msg = await refusal(
      create({
        activators: [
          {
            on: "schedule",
            cron: "0 9 * * 1",
            status: ["open", "bogus"],
            mode: "propose",
          },
        ],
      })
    );
    expect(msg).toContain('"bogus"');
    expect(msg).not.toContain('"open"');
  });

  it("real options are accepted, on every field", async () => {
    const ok = (await create({
      stages: [stage("a", { subjectStatus: "fixing", onApproved: "fixed" })],
      activators: [{ on: "enters_status", status: "open", mode: "propose" }],
      status: "draft",
    })) as { status: string };
    expect(ok.status).toBe("created");
  });

  it("matches as the status door does: a stage accepts a case/separator fold, an activator needs the exact key", async () => {
    const ok = (await create({
      stages: [stage("r", { subjectStatus: "in_review" })],
    })) as { status: string };
    expect(ok.status).toBe("created");
    const msg = await refusal(
      create({
        activators: [
          { on: "enters_status", status: "in_review", mode: "propose" },
        ],
      })
    );
    expect(msg).toContain('"in_review"');
  });

  it("SAME PLAN: refused before the plan's lifecycle option exists, accepted once it is declared", async () => {
    const body = { stages: [stage("design", { subjectStatus: "designing" })] };
    await refusal(create(body));
    // What the plan's `declare_lifecycle` step does before its playbooks.
    await declareOptions([
      ...OPTIONS,
      { key: "designing", category: "active" },
    ]);
    const ok = (await create(body)) as { status: string };
    expect(ok.status).toBe("created");
  });

  it("a kind with no declared lifecycle keeps working: any status is saved as before", async () => {
    const ok = (await create({
      subjectProfile: { profileSlug: "note" },
      stages: [stage("a", { subjectStatus: "whatever" })],
      activators: [
        { on: "enters_status", status: "anything", mode: "propose" },
      ],
      status: "draft",
    })) as { status: string };
    expect(ok.status).toBe("created");
  });

  it("a playbook naming a status property other than the lifecycle's is not judged against the lifecycle", async () => {
    const other = (await create({
      subjectProfile: { profileSlug: "finding", statusProperty: "triage" },
      stages: [stage("a", { subjectStatus: "whatever" })],
    })) as { status: string };
    expect(other.status).toBe("created");
    // Naming the lifecycle's own property is judged as if it named none.
    await refusal(
      create({
        subjectProfile: {
          profileSlug: "finding",
          statusProperty: "finding-status",
        },
        stages: [stage("a", { subjectStatus: "whatever" })],
      })
    );
  });

  it("a playbook with no kind names no status to judge", async () => {
    const ok = (await caller().create({
      workspaceId: WS,
      name: "No kind",
      goalTemplate: "Do it",
      executor: "is-agent",
      status: "active",
      stages: [stage("a", { subjectStatus: "whatever" })],
    } as never)) as { status: string };
    expect(ok.status).toBe("created");
  });
});

describe("the Hub REST / MCP door (synap_create_playbook) refuses the same way", () => {
  it("createPlaybookDoor surfaces the refusal; a real status is created", async () => {
    const identity = { userId: OWNER, scopes: ["mcp.read", "mcp.write"] };
    const msg = await refusal(
      createPlaybookDoor(identity, {
        workspaceId: WS,
        name: "Via the door",
        goalTemplate: "Work a finding",
        subjectProfile: { profileSlug: "finding" },
        stages: [stage("design", { subjectStatus: "designing" })],
      } as never)
    );
    expect(msg).toContain('"designing"');
    expect(msg).toContain("open, fixing, in-review, fixed");
    const ok = await createPlaybookDoor(identity, {
      workspaceId: WS,
      name: "Via the door, fixed",
      goalTemplate: "Work a finding",
      subjectProfile: { profileSlug: "finding" },
      stages: [stage("fix", { subjectStatus: "fixing" })],
    } as never);
    expect(ok.kind).toBe("result");
  });
});

describe("playbooks.update judges only what the edit brings", () => {
  it("a stored playbook with an old wrong status stays editable: other fields, and a stage list that restates it", async () => {
    for (const patch of [
      { description: "tidy" },
      {
        stages: [
          {
            key: "triage",
            name: "Triage",
            category: "started",
            subjectStatus: "legacy",
          },
          stage("fix", { subjectStatus: "fixing" }),
        ],
      },
      {
        activators: [{ on: "enters_status", status: "gone", mode: "propose" }],
      },
    ]) {
      const r = (await caller().update({ id: STORED, ...patch } as never)) as {
        status: string;
      };
      expect(r.status, JSON.stringify(patch)).toBe("updated");
    }
  });

  it("a NEW wrong status in the patch is refused, naming only it", async () => {
    const msg = await refusal(
      caller().update({
        id: STORED,
        stages: [
          {
            key: "triage",
            name: "Triage",
            category: "started",
            subjectStatus: "legacy",
          },
          stage("plan", { onApproved: "planned" }),
        ],
      } as never)
    );
    expect(msg).toContain('"planned"');
    expect(msg).not.toContain('"legacy"');
    expect(h.gate).not.toHaveBeenCalled();
  });

  it("an edit may FIX the old value", async () => {
    const r = (await caller().update({
      id: STORED,
      stages: [stage("triage", { subjectStatus: "open" })],
    } as never)) as { status: string };
    expect(r.status).toBe("updated");
  });

  it("an edit that changes the stage's status to another wrong one is refused", async () => {
    await refusal(
      caller().update({
        id: STORED,
        stages: [stage("triage", { subjectStatus: "legacy-2" })],
      } as never)
    );
  });
});

describe("a revision of a pending playbook proposal is judged the same way", () => {
  it("playbook/create: a wrong stage status is refused at revise time", async () => {
    const msg = await refusal(
      assertRevisedPlaybookPayload("create", {
        workspaceId: WS,
        name: "Revised",
        goalTemplate: "Work a finding",
        subjectProfile: { profileSlug: "finding" },
        stages: [stage("design", { subjectStatus: "designing" })],
      })
    );
    expect(msg).toContain('"designing"');
  });

  it("playbook/update: only the status the revision brings is judged", async () => {
    await expect(
      assertRevisedPlaybookPayload("update", {
        id: STORED,
        stages: [
          {
            key: "triage",
            name: "Triage",
            category: "started",
            subjectStatus: "legacy",
          },
        ],
      })
    ).resolves.toBeUndefined();
    await refusal(
      assertRevisedPlaybookPayload("update", {
        id: STORED,
        stages: [stage("plan", { subjectStatus: "planned" })],
      })
    );
  });
});
