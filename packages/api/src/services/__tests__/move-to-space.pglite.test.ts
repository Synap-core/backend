/**
 * The move and share doors (`services/move-to-space.ts`) on PGlite, through
 * the real floor (`assertWorkspaceWrite`) and the real readers of "usable
 * here": the run door's refusal (`playbookRunRefusal`) and the skill floor
 * (`visibleSkillsWhere`), and the access registry's playbook rule. The
 * governance gate is a seam: that an agent's `workspace.update` always proposes
 * is the ADMIN floor's (governance-policy), not this door's.
 *
 *   - a playbook moves with the automations linked to it at its home; one
 *     linked from elsewhere stays; its grant to the new home is dropped;
 *   - a person moves or shares only into a space they write, and an agent
 *     only through its person's membership: refused before anything is filed;
 *   - an agent's move is filed on the destination as the agent, and the door
 *     writes nothing while the gate holds it;
 *   - a name the destination already has is a conflict, nothing moves;
 *   - an automation moves with what it listens to: its webhook source is
 *     rebound to the destination's source of that name, or the move is
 *     refused naming it; a trigger scoped to a project or channel of another
 *     space is refused naming each; the owner's approval carries over only
 *     when the owner moves it, otherwise the reply says it lapsed; a pod-wide
 *     automation is not moved into one space (B1, report d492b66a);
 *   - a share makes a playbook runnable and a skill visible in that space,
 *     and readable by a member of only that space, who still cannot edit it;
 *     revoking it takes that back.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  checkPermission: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: (...a: unknown[]) => h.checkPermission(...a),
}));

import { and, automationDefinitionHash, db, eq } from "@synap/database";
import { playbooks, skills } from "@synap/database/schema";
import type { Context } from "../../context.js";
import { AccessContext, scopedDb } from "../../access/index.js";
import { playbooksRouter } from "../../routers/playbooks.js";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";
import { moveToSpace, shareWithSpace } from "../move-to-space.js";
import { playbookRunRefusal } from "../playbooks/playbook-lifecycle.js";
import { visibleSkillsWhere } from "../skills/visibility.js";

const PERSON = randomUUID();
const AGENT = randomUUID();
const OUTSIDER = randomUUID();
/** A member of the target space only. */
const READER = randomUUID();
let A = "";
let B = "";
let C = "";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function space(name: string, members: string[]): Promise<string> {
  const id = randomUUID();
  await q(`insert into workspaces (id, name, owner_id) values ($1,$2,$3)`, [
    id,
    name,
    members[0] ?? OUTSIDER,
  ]);
  for (const m of members) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
      [randomUUID(), id, m]
    );
  }
  return id;
}

async function playbook(
  name: string,
  workspaceId: string | null,
  opts: { owner?: string; stages?: unknown[] } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, stages) values ($1,$2,$3,$4,'g','active',$5::jsonb)`,
    [
      id,
      workspaceId,
      opts.owner ?? PERSON,
      name,
      JSON.stringify(opts.stages ?? []),
    ]
  );
  return id;
}

async function automation(
  name: string,
  workspaceId: string | null,
  playbookId?: string,
  opts: { owner?: string; flow?: unknown } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, status, flow_definition) values ($1,$2,$3,$4,'cron','active',$5::jsonb)`,
    [
      id,
      workspaceId,
      opts.owner ?? PERSON,
      name,
      JSON.stringify(opts.flow ?? { nodes: [], edges: [] }),
    ]
  );
  if (playbookId) {
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'activator')`,
      [playbookId, id]
    );
  }
  return id;
}

const homeOf = async (table: string, id: string) =>
  (
    await q<{ workspace_id: string | null }>(
      `select workspace_id from ${table} where id = $1`,
      [id]
    )
  ).rows[0]!.workspace_id;

const grants = async (objectId: string) =>
  (
    await q<{ workspace_id: string; granted_by: string | null }>(
      `select workspace_id, granted_by from space_access where object_id = $1 order by workspace_id`,
      [objectId]
    )
  ).rows;

const runRefusal = async (id: string, workspaceId: string) => {
  const [row] = (
    await q<{
      id: string;
      name: string;
      workspace_id: string;
      status: "draft" | "active" | "paused" | "archived";
    }>(`select id, name, workspace_id, status from playbooks where id = $1`, [
      id,
    ])
  ).rows;
  return playbookRunRefusal(
    {
      id: row!.id,
      name: row!.name,
      workspaceId: row!.workspace_id,
      status: row!.status,
    },
    workspaceId,
    db
  );
};

beforeEach(async () => {
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  for (const id of [PERSON, OUTSIDER, READER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@x.test','agent',$2)`,
    [AGENT, PERSON]
  );
  A = await space("Ecosystem", [PERSON]);
  B = await space("Reprise", [PERSON, READER]);
  C = await space("Theirs", [OUTSIDER]);
  h.checkPermission.mockReset().mockResolvedValue({ granted: true });
});

/** The playbook as `userId` reads it through the access registry, or undefined. */
const readAs = (userId: string, id: string) =>
  scopedDb(AccessContext.operator({ userId })).findFirst<{ id: string }>(
    playbooks,
    { where: eq(playbooks.id, id) }
  );

describe("moveToSpace — a playbook carries its automations", () => {
  it("moves the playbook and its automations at its home; a pod-wide one linked to it stays", async () => {
    const pb = await playbook("Dossier de reprise", A);
    const own = await automation("Dossier: retenue", A, pb);
    const podWide = await automation("Weekly digest", null, pb);
    await q(
      `insert into space_access (object_type, object_id, workspace_id) values ('playbook',$1,$2)`,
      [pb, B]
    );

    const out = await moveToSpace({
      userId: PERSON,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
    });

    expect(out).toMatchObject({ status: "moved", carriedAutomationIds: [own] });
    expect(await homeOf("playbooks", pb)).toBe(B);
    expect(await homeOf("automations", own)).toBe(B);
    expect(await homeOf("automations", podWide)).toBeNull();
    expect(await grants(pb)).toEqual([]);
    expect(h.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "workspace",
        action: "update",
        workspaceId: B,
        data: expect.objectContaining({
          id: B,
          operation: "move_in",
          objectType: "playbook",
          objectId: pb,
        }),
      })
    );
    expect(await runRefusal(pb, B)).toBeNull();
  });

  it("a person cannot move into a space they are not a member of: refused before any request", async () => {
    const pb = await playbook("Dossier de reprise", A);
    await expect(
      moveToSpace({
        userId: PERSON,
        objectType: "playbook",
        objectId: pb,
        workspaceId: C,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.checkPermission).not.toHaveBeenCalled();
    expect(await homeOf("playbooks", pb)).toBe(A);
  });

  it("a person who writes the destination but not the object's home is refused before any request", async () => {
    const pb = await playbook("Their playbook", C, { owner: OUTSIDER });
    await expect(
      moveToSpace({
        userId: PERSON,
        objectType: "playbook",
        objectId: pb,
        workspaceId: B,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/do not write the space it lives in/),
    });
    expect(h.checkPermission).not.toHaveBeenCalled();
    expect(await homeOf("playbooks", pb)).toBe(C);
  });

  it("a pod-wide playbook does not carry someone else's pod-wide automation", async () => {
    const pb = await playbook("Pod-wide digest", null);
    const theirs = await automation("Their digest", null, pb, {
      owner: OUTSIDER,
    });
    await expect(
      moveToSpace({
        userId: PERSON,
        objectType: "playbook",
        objectId: pb,
        workspaceId: B,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/Their digest/),
    });
    expect(await homeOf("playbooks", pb)).toBeNull();
    expect(await homeOf("automations", theirs)).toBeNull();
  });

  it("a move that would break what stays behind is refused, naming each one", async () => {
    const pb = await playbook("Dossier de reprise", A);
    await playbook("Suivi", A, {
      stages: [{ key: "dossier", uses: { playbookId: pb, version: 1 } }],
    });
    await automation("Weekly run", A, undefined, {
      flow: { nodes: [{ id: "n1", type: "playbook_run", playbookId: pb }] },
    });
    const other = await playbook("Autre", A);
    await automation("Shared schedule", A, pb);
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) select $1, id, 'activator' from automations where name = 'Shared schedule'`,
      [other]
    );
    const err = await moveToSpace({
      userId: PERSON,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
    }).catch((e: unknown) => e as { code: string; message: string });
    expect(err).toMatchObject({ code: "PRECONDITION_FAILED" });
    const message = (err as { message: string }).message;
    expect(message).toMatch(/playbook "Suivi" \(uses it\)/);
    expect(message).toMatch(/automation "Weekly run" \(runs it\)/);
    expect(message).toMatch(
      /automation "Shared schedule" \(it also runs another playbook\)/
    );
    expect(h.checkPermission).not.toHaveBeenCalled();
    expect(await homeOf("playbooks", pb)).toBe(A);
  });

  it("an automation that only starts it (role starter) is not carried: it is checked as a runner", async () => {
    const pb = await playbook("Collecter les soirées", A);
    const starter = await automation("Collecte du lundi", A, undefined, {
      flow: {
        nodes: [{ id: "n1", type: "playbook_run", data: { playbookId: pb } }],
      },
    });
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'starter')`,
      [pb, starter]
    );
    const err = await moveToSpace({
      userId: PERSON,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
    }).catch((e: unknown) => e as { code: string; message: string });
    expect(err).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect((err as { message: string }).message).toMatch(
      /automation "Collecte du lundi" \(runs it\)/
    );
    expect(await homeOf("automations", starter)).toBe(A);
    expect(await homeOf("playbooks", pb)).toBe(A);
  });

  it("a carried automation that also STARTS another playbook moves with it: a starter row is no reason to stay", async () => {
    const pb = await playbook("Dossier de reprise", A);
    const other = await playbook("Annonce", null);
    const own = await automation("Dossier: retenue", A, pb, {
      flow: {
        nodes: [
          { id: "n1", type: "playbook_run", data: { playbookId: other } },
        ],
      },
    });
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'starter')`,
      [other, own]
    );
    const out = await moveToSpace({
      userId: PERSON,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
    });
    expect(out).toMatchObject({ status: "moved", carriedAutomationIds: [own] });
    expect(await homeOf("automations", own)).toBe(B);
  });

  it("a move to where it already lives changes nothing and files nothing", async () => {
    const pb = await playbook("Dossier de reprise", A);
    await expect(
      moveToSpace({
        userId: PERSON,
        agentUserId: AGENT,
        objectType: "playbook",
        objectId: pb,
        workspaceId: A,
      })
    ).resolves.toMatchObject({ status: "unchanged" });
    expect(h.checkPermission).not.toHaveBeenCalled();
  });

  it("an agent acts through its person's membership: outside it, refused before any request", async () => {
    const pb = await playbook("Dossier de reprise", A);
    await expect(
      moveToSpace({
        userId: AGENT,
        agentUserId: AGENT,
        objectType: "playbook",
        objectId: pb,
        workspaceId: C,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.checkPermission).not.toHaveBeenCalled();
  });

  it("an agent's move into its person's space is filed on that space, as the agent; nothing moves until approved", async () => {
    const pb = await playbook("Dossier de reprise", A);
    h.checkPermission.mockResolvedValue({
      granted: false,
      proposalId: "p-1",
      reviewUrl: "https://pod.test/open/p-1",
    });
    const out = await moveToSpace({
      userId: AGENT,
      agentUserId: AGENT,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
    });
    expect(out).toEqual({
      status: "proposed",
      proposalId: "p-1",
      reviewUrl: "https://pod.test/open/p-1",
    });
    expect(h.checkPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        agentUserId: AGENT,
        subjectType: "workspace",
        action: "update",
        workspaceId: B,
        data: expect.objectContaining({ operation: "move_in", objectId: pb }),
      })
    );
    expect(await homeOf("playbooks", pb)).toBe(A);
  });

  it("a name the destination already has is a conflict; nothing moves", async () => {
    const pb = await playbook("Dossier de reprise", A);
    const own = await automation("Dossier: retenue", A, pb);
    await automation("dossier: RETENUE", B);
    await expect(
      moveToSpace({
        userId: PERSON,
        objectType: "playbook",
        objectId: pb,
        workspaceId: B,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await homeOf("playbooks", pb)).toBe(A);
    expect(await homeOf("automations", own)).toBe(A);
  });
});

describe("shareWithSpace — usable there, home unchanged", () => {
  it("a shared playbook runs in the space it is shared with, and not once revoked", async () => {
    const pb = await playbook("Valider une source", A);
    expect(await runRefusal(pb, B)).toMatch(/lives in space/);

    await expect(
      shareWithSpace({
        userId: PERSON,
        objectType: "playbook",
        objectId: pb,
        workspaceId: B,
      })
    ).resolves.toMatchObject({ status: "shared" });
    expect(await grants(pb)).toEqual([{ workspace_id: B, granted_by: PERSON }]);
    expect(await homeOf("playbooks", pb)).toBe(A);
    expect(await runRefusal(pb, B)).toBeNull();

    await shareWithSpace({
      userId: PERSON,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
      revoke: true,
    });
    expect(await runRefusal(pb, B)).toMatch(/lives in space/);
  });

  it("a member of only the target space reads and runs a shared playbook, never edits it; revoking removes it", async () => {
    const pb = await playbook("Valider une source", A);
    expect(await readAs(READER, pb)).toBeUndefined();

    await shareWithSpace({
      userId: PERSON,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
    });
    expect(await readAs(READER, pb)).toMatchObject({ id: pb });
    expect(await runRefusal(pb, B)).toBeNull();
    const asReader = playbooksRouter.createCaller({
      db,
      authenticated: true,
      userId: READER,
      workspaceId: B,
    } as unknown as Context);
    await expect(
      asReader.update({ id: pb, description: "edited from Reprise" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await shareWithSpace({
      userId: PERSON,
      objectType: "playbook",
      objectId: pb,
      workspaceId: B,
      revoke: true,
    });
    expect(await readAs(READER, pb)).toBeUndefined();
  });

  it("a person cannot share into a space they are not a member of", async () => {
    const pb = await playbook("Valider une source", A);
    await expect(
      shareWithSpace({
        userId: PERSON,
        agentUserId: AGENT,
        objectType: "playbook",
        objectId: pb,
        workspaceId: C,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.checkPermission).not.toHaveBeenCalled();
    expect(await grants(pb)).toEqual([]);
  });

  it("a shared skill is one of the space's skills, for a member of only that space too", async () => {
    const skill = randomUUID();
    await q(
      `insert into skills (id, user_id, workspace_id, scope, name, slug, kind) values ($1,$2,$3,'workspace','Cession checklist','cession-checklist','instruction')`,
      [skill, PERSON, A]
    );
    const inB = async (userId: string) =>
      (
        await db
          .select({ id: skills.id })
          .from(skills)
          .where(and(visibleSkillsWhere(userId, B)))
      ).map((r) => r.id);
    expect(await inB(PERSON)).toEqual([]);
    expect(await inB(READER)).toEqual([]);

    await shareWithSpace({
      userId: PERSON,
      objectType: "skill",
      objectId: skill,
      workspaceId: B,
    });
    expect(await inB(PERSON)).toEqual([skill]);
    expect(await inB(READER)).toEqual([skill]);

    await shareWithSpace({
      userId: PERSON,
      objectType: "skill",
      objectId: skill,
      workspaceId: B,
      revoke: true,
    });
    expect(await inB(READER)).toEqual([]);
  });
});

/** An automation with the trigger, author and approval a test needs. */
async function rule(
  name: string,
  workspaceId: string | null,
  opts: {
    owner?: string;
    triggerType?: string;
    triggerConfig?: Record<string, unknown>;
    agent?: string;
    approvedBy?: string;
  } = {}
): Promise<string> {
  const id = randomUUID();
  const owner = opts.owner ?? PERSON;
  const triggerType = opts.triggerType ?? "cron";
  const triggerConfig = opts.triggerConfig ?? {};
  const flow = { nodes: [], edges: [] };
  const hash = opts.approvedBy
    ? automationDefinitionHash({
        flowDefinition: flow,
        triggerType,
        triggerConfig,
        workspaceId,
      })
    : null;
  await q(
    `insert into automations (id, workspace_id, created_by, agent_user_id, name, trigger_type, trigger_config, status, flow_definition, approved_by_user_id, approved_definition_hash) values ($1,$2,$3,$4,$5,$6,$7::jsonb,'active',$8::jsonb,$9,$10)`,
    [
      id,
      workspaceId,
      owner,
      opts.agent ?? null,
      name,
      triggerType,
      JSON.stringify(triggerConfig),
      JSON.stringify(flow),
      opts.approvedBy ?? null,
      hash,
    ]
  );
  return id;
}

async function source(name: string, workspaceId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into webhook_subscriptions (id, user_id, workspace_id, name, direction, event_types, secret) values ($1,$2,$3,$4,'inbound','{}','s')`,
    [id, PERSON, workspaceId, name]
  );
  return id;
}

const automationRow = async (id: string) =>
  (
    await q<{
      workspace_id: string | null;
      trigger_config: Record<string, unknown>;
      version: number;
      approved_definition_hash: string | null;
    }>(
      `select workspace_id, trigger_config, version, approved_definition_hash from automations where id = $1`,
      [id]
    )
  ).rows[0]!;

const moveAutomation = (id: string, workspaceId: string, userId = PERSON) =>
  moveToSpace({
    userId,
    objectType: "automation",
    objectId: id,
    workspaceId,
  });

describe("moveToSpace — an automation keeps what it listens to", () => {
  it("a webhook automation listens to the destination's source of the same name", async () => {
    const inA = await source("Stripe", A);
    const inB = await source("stripe", B);
    const id = await rule("Paiement reçu", A, {
      triggerType: "webhook",
      triggerConfig: {
        webhookSource: { name: "Stripe" },
        webhookSubscriptionId: inA,
      },
    });
    const before = await automationRow(id);

    await expect(moveAutomation(id, B)).resolves.toMatchObject({
      status: "moved",
      warnings: [],
    });

    const after = await automationRow(id);
    expect(after.workspace_id).toBe(B);
    expect(after.trigger_config).toEqual({
      webhookSource: { name: "Stripe" },
      webhookSubscriptionId: inB,
    });
    expect(after.version).toBe(before.version + 1);
  });

  it("a webhook automation bound to a source the destination lacks is refused, naming it; nothing moves", async () => {
    const inA = await source("Typeform", A);
    const id = await rule("Nouveau dossier", A, {
      triggerType: "webhook",
      triggerConfig: { webhookSubscriptionId: inA },
    });

    const err = await moveAutomation(id, B).catch(
      (e: unknown) => e as { code: string; message: string }
    );
    expect(err).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect((err as { message: string }).message).toMatch(
      /automation "Nouveau dossier" \(it listens to the webhook source "Typeform"/
    );
    expect(h.checkPermission).not.toHaveBeenCalled();
    expect((await automationRow(id)).workspace_id).toBe(A);
  });

  it("a playbook does not carry an automation whose webhook source the destination lacks", async () => {
    const pb = await playbook("Dossier de reprise", A);
    const id = await rule("Relance", A, {
      triggerType: "webhook",
      triggerConfig: { webhookSource: { name: "Calendly" } },
    });
    await q(
      `insert into playbook_automations (playbook_id, automation_id, role) values ($1,$2,'activator')`,
      [pb, id]
    );
    await expect(
      moveToSpace({
        userId: PERSON,
        objectType: "playbook",
        objectId: pb,
        workspaceId: B,
      })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(/webhook source "Calendly"/),
    });
    expect(await homeOf("playbooks", pb)).toBe(A);
    expect((await automationRow(id)).workspace_id).toBe(A);
  });

  it("a trigger scoped to a project or a channel kept in another space is refused, naming each; a pod-wide project goes anywhere", async () => {
    const project = randomUUID();
    const podWide = randomUUID();
    const channel = randomUUID();
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Cession Martin'), ($4,$2,null,'Partout')`,
      [project, PERSON, A, podWide]
    );
    await q(
      `insert into channels (id, user_id, workspace_id, title) values ($1,$2,$3,'Salle du deal')`,
      [channel, PERSON, A]
    );
    const scoped = await rule("Suivi du deal", A, {
      triggerType: "event",
      triggerConfig: { projectId: project, channelId: channel },
    });
    const err = await moveAutomation(scoped, B).catch(
      (e: unknown) => e as { code: string; message: string }
    );
    expect(err).toMatchObject({ code: "PRECONDITION_FAILED" });
    const message = (err as { message: string }).message;
    expect(message).toMatch(/project "Cession Martin"/);
    expect(message).toMatch(/channel "Salle du deal"/);
    expect((await automationRow(scoped)).workspace_id).toBe(A);

    const anywhere = await rule("Suivi global", A, {
      triggerType: "event",
      triggerConfig: { projectId: podWide },
    });
    await expect(moveAutomation(anywhere, B)).resolves.toMatchObject({
      status: "moved",
    });
  });

  it("the owner moving an agent's approved automation carries the approval to the new space", async () => {
    const id = await rule("Digest du lundi", A, {
      agent: AGENT,
      approvedBy: PERSON,
    });
    await expect(moveAutomation(id, B)).resolves.toMatchObject({
      status: "moved",
      warnings: [],
    });
    expect((await automationRow(id)).approved_definition_hash).toBe(
      automationDefinitionHash({
        flowDefinition: { nodes: [], edges: [] },
        triggerType: "cron",
        triggerConfig: {},
        workspaceId: B,
      })
    );
  });

  it("someone else moving it lets the owner's approval lapse, and the reply says so", async () => {
    const id = await rule("Digest du lundi", A, {
      owner: READER,
      agent: AGENT,
      approvedBy: READER,
    });
    const before = (await automationRow(id)).approved_definition_hash;
    const out = await moveAutomation(id, B);
    expect(out).toMatchObject({ status: "moved" });
    expect((out as { warnings: string[] }).warnings).toEqual([
      expect.stringMatching(
        /"Digest du lundi" runs under its agent's rules until its owner saves it again/
      ),
    ]);
    expect((await automationRow(id)).approved_definition_hash).toBe(before);
  });

  it("a pod-wide automation is not moved into one space", async () => {
    const id = await rule("Partout", null);
    await expect(moveAutomation(id, B)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/pod-wide/),
    });
    expect(h.checkPermission).not.toHaveBeenCalled();
    expect((await automationRow(id)).workspace_id).toBeNull();
  });
});
