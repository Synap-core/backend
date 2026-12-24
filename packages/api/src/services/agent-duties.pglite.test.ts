/**
 * The duty catalog door (founder decisions of 30 Nov 2026 on proposal
 * 76e083c6) on PGlite with every @synap/database table and the official
 * catalog — pod-wide personalities since 0506 (duties and personalities are
 * one object; a duty row below is a `personalities` row):
 *
 *   - the pod's duties: the official ones in catalog order, then this pod's;
 *   - D5: a door accepts a duty's exact slug, or the name an older CLI sent
 *     beside the slug it derived from free text; anything else is REFUSED
 *     with the list, and nothing is created;
 *   - a person adds a pod-local duty at once;
 *   - an AGENT's add is a proposal: nothing is written until the person
 *     approves it (`agentDuty/create`), a second ask joins the pending one,
 *     and approving it twice writes one duty;
 *   - a name the pod already has is refused.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const d = drizzle(client, { schema });
  return {
    ...actual,
    db: d,
    getDb: async () => d,
    // `insertPendingProposal` binds @synap/database's OWN postgres.js client,
    // which the barrel `db` swap never reaches — stubbed to the same INSERT on
    // PGlite (the lifecycle and pod-hygiene suites' shim).
    insertPendingProposal: async (input: {
      workspaceId: string | null;
      targetType: string;
      targetId: string;
      proposalType: string;
      data: Record<string, unknown>;
      createdBy: string | null;
      proposedByUserId?: string | null;
      subjectUserId?: string | null;
      agentUserId?: string | null;
    }) => {
      const id = randomUUID();
      const { rows } = await client.query(
        `insert into proposals (id, status, workspace_id, target_type, target_id, proposal_type, data,
           created_by, proposed_by_user_id, subject_user_id, agent_user_id, created_at, updated_at)
         values ($1,'pending',$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,now(),now()) returning *`,
        [
          id,
          input.workspaceId,
          input.targetType,
          input.targetId,
          input.proposalType,
          JSON.stringify(input.data),
          input.createdBy,
          input.proposedByUserId ?? null,
          input.subjectUserId ?? null,
          input.agentUserId ?? null,
        ]
      );
      return { proposal: { ...(rows[0] as object), id }, deduped: false };
    },
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  officialAgentDutiesSeedSql,
  podDutySql,
} from "../__tests__/agent-duties-seed.js";
import {
  UnknownAgentDutyError,
  addAgentDuty,
  listAgentDuties,
  resolveAgentDuty,
} from "./agent-duties.js";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import { registerAgentDutyExecutors } from "../routers/proposals/executors/agent-duty.js";

const PERSON = "human-duties";
const AGENT = "agent-duties-cc";

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const dutyRow = async (slug: string) =>
  (
    await q<{
      label: string;
      sentence: string | null;
      skills: string[];
      write_mode: string | null;
      worker: boolean;
      source: string;
      created_by_user_id: string | null;
    }>(
      `select name as label, description as sentence, skills, write_mode, worker,
              case when origin = 'system' then 'official' else 'pod' end as source,
              updated_by_user_id as created_by_user_id
         from personalities where slug = $1 and scope = 'pod'`,
      [slug]
    )
  )[0];

async function approve(proposalId: string) {
  const [row] = await q<{
    data: unknown;
    workspace_id: string | null;
    target_id: string;
    agent_user_id: string | null;
  }>(
    `select data, workspace_id, target_id, agent_user_id from proposals where id = $1`,
    [proposalId]
  );
  return proposalExecRegistry.resolveExact("agentDuty/create")!.execute({
    proposal: {
      id: proposalId,
      targetType: "agentDuty",
      targetId: row!.target_id,
      proposalType: "create",
      workspaceId: row!.workspace_id,
      subjectUserId: PERSON,
      agentUserId: row!.agent_user_id,
      data: row!.data,
    },
    payload: row!.data,
    userId: PERSON,
    input: { proposalId },
    ctx: {},
    deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
  } as never);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(officialAgentDutiesSeedSql());
  // A value an agent already held, as 0469 backfills it.
  await h.client!.exec(podDutySql("dev-worker", "Dev worker"));
  await q(
    `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
     values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
    [PERSON]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, email_verified, timezone, locale, is_personal_agent)
     values ($1, $1 || '@x', 'Claude Code', 'agent', 'claude-code', $2, true, 'UTC', 'en', false)`,
    [AGENT, PERSON]
  );
  registerAgentDutyExecutors();
}, 120_000);

describe("the pod's duties", () => {
  it("lists the official duties in catalog order, then this pod's by name", async () => {
    const duties = await listAgentDuties();
    expect(duties.map((d) => [d.slug, d.source])).toEqual([
      ["developer", "official"],
      ["reviewer", "official"],
      ["crm-worker", "official"],
      ["researcher", "official"],
      ["editor", "official"],
      ["video-render", "official"],
      ["orchestrator", "official"],
      ["dev-worker", "pod"],
    ]);
    expect(duties.find((d) => d.slug === "dev-worker")).toMatchObject({
      label: "Dev worker",
      sentence: null,
      skills: [],
      writeMode: null,
      worker: false,
    });
  });
});

describe("D5: only a duty the pod lists", () => {
  it("accepts the exact slug, and the name an older CLI sent beside a slug it derived", async () => {
    expect((await resolveAgentDuty({ role: "reviewer" }))?.slug).toBe(
      "reviewer"
    );
    // `--as "CRM keeper"` on an older CLI: role "crm-keeper", the name beside it.
    expect(
      (await resolveAgentDuty({ role: "crm-keeper", label: "CRM keeper" }))
        ?.slug
    ).toBe("crm-worker");
    expect(await resolveAgentDuty({ role: null })).toBeNull();
  });

  it("refuses anything else with the list, and creates nothing", async () => {
    const before = (await listAgentDuties()).length;
    const err = await resolveAgentDuty({
      role: "sound-mixer",
      label: "Sound mixer",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnknownAgentDutyError);
    expect((err as UnknownAgentDutyError).reasonCode).toBe(
      "UNKNOWN_AGENT_DUTY"
    );
    expect((err as Error).message).toContain('"sound-mixer" is not a duty');
    expect((err as Error).message).toContain("crm-worker (CRM keeper)");
    expect((err as Error).message).toContain(
      'synap agents duties add "<name>"'
    );
    expect((await listAgentDuties()).length).toBe(before);
  });
});

describe("adding a pod-local duty", () => {
  it("a person adds it at once", async () => {
    const res = await addAgentDuty({
      userId: PERSON,
      draft: {
        label: "Sound mixer",
        sentence: "Mixes and masters audio for your videos.",
        skills: ["system/synap/creative-loop"],
        writeMode: "create-with-undo",
        worker: true,
      },
    });
    expect(res).toMatchObject({
      status: "added",
      duty: { slug: "sound-mixer", source: "pod", worker: true },
    });
    expect(await dutyRow("sound-mixer")).toEqual({
      label: "Sound mixer",
      sentence: "Mixes and masters audio for your videos.",
      skills: ["system/synap/creative-loop"],
      write_mode: "create-with-undo",
      worker: true,
      source: "pod",
      created_by_user_id: PERSON,
    });
  });

  it("an AGENT's add is a proposal: nothing is written until the person approves it", async () => {
    const draft = {
      label: "Support desk",
      sentence: "Answers customer questions from your inbox.",
      writeMode: "ask-first" as const,
    };
    const res = await addAgentDuty({
      userId: PERSON,
      agentUserId: AGENT,
      draft,
    });
    expect(res).toMatchObject({ status: "proposed", slug: "support-desk" });
    const proposalId = (res as { proposalId: string }).proposalId;
    expect(await dutyRow("support-desk")).toBeUndefined();
    const [filed] = await q<{
      status: string;
      target_type: string;
      proposal_type: string;
      agent_user_id: string;
      subject_user_id: string;
    }>(
      `select status, target_type, proposal_type, agent_user_id, subject_user_id from proposals where id = $1`,
      [proposalId]
    );
    expect(filed).toEqual({
      status: "pending",
      target_type: "agentDuty",
      proposal_type: "create",
      agent_user_id: AGENT,
      subject_user_id: PERSON,
    });

    // Asking again joins the pending ask.
    expect(
      await addAgentDuty({ userId: PERSON, agentUserId: AGENT, draft })
    ).toEqual({ status: "already_pending", proposalId, slug: "support-desk" });

    // The person approves it: the duty lands, added by the approver.
    expect(await approve(proposalId)).toMatchObject({
      success: true,
      effect: { applied: "verified", rows: 1 },
    });
    expect(await dutyRow("support-desk")).toMatchObject({
      label: "Support desk",
      source: "pod",
      created_by_user_id: PERSON,
    });
    const [after] = await q<{ status: string }>(
      `select status from proposals where id = $1`,
      [proposalId]
    );
    expect(after!.status).toBe("approved");
    // Approving twice writes one duty.
    expect(await approve(proposalId)).toMatchObject({ alreadyApproved: true });
    expect(
      await q(`select 1 from personalities where slug = 'support-desk'`)
    ).toHaveLength(1);
  });

  it("a name the pod already has is refused, official or its own", async () => {
    for (const label of ["Reviewer", "crm keeper", "Dev worker"])
      await expect(
        addAgentDuty({
          userId: PERSON,
          draft: { label, sentence: "Something it does." },
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("a draft without a sentence is refused, naming what is missing", async () => {
    await expect(
      addAgentDuty({
        userId: PERSON,
        draft: { label: "Planner", sentence: "" },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await dutyRow("planner")).toBeUndefined();
  });
});
