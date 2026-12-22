/**
 * READ time — a stored `playbook/update` summary of just "Update Template"
 * (filed before `resolveProposalTargetName` read the playbook's name) is
 * re-derived to name the template, through `enrichProposalsForDisplay`: the
 * playbook id is batch-joined (`referencedNameIds` → `playbookById`, floored by
 * the playbook VisibilityRule) and feeds the `targetName` chain, and
 * `proposalDisplaySummary` swaps a summary that names no object for one that
 * does.
 *
 * Driven on PGlite with the real access predicates compiled to SQL. A playbook
 * the viewer cannot read keeps the bare title — the join never becomes an
 * oracle for a name.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";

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
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { enrichProposalsForDisplay } from "./display.js";
import { readClusterTargets } from "../../services/proposals/cluster-targets.js";

const VIEWER = "viewer-1";
const OTHER = "other-1";
const WS_SEEN = randomUUID();
const WS_HIDDEN = randomUUID();
const PB_SEEN = randomUUID();
const PB_HIDDEN = randomUUID();
const HIDDEN_NAME = "Other's secret template";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Foundation',$3),($2,'Hidden WS',$4)`,
    [WS_SEEN, WS_HIDDEN, VIEWER, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$5,$6,'owner')`,
    [randomUUID(), WS_SEEN, VIEWER, randomUUID(), WS_HIDDEN, OTHER]
  );
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status) values ($1,$2,$3,'Business Model (GRP)','g','active'),($4,$5,$6,$7,'g','active')`,
    [PB_SEEN, WS_SEEN, VIEWER, PB_HIDDEN, WS_HIDDEN, OTHER, HIDDEN_NAME]
  );
});

function updateRow(playbookId: string, summary: string) {
  const now = new Date();
  return {
    id: randomUUID(),
    status: "pending",
    proposalType: "update",
    targetType: "playbook",
    targetId: playbookId,
    data: {
      requestId: randomUUID(),
      source: "intelligence",
      sourceId: VIEWER,
      workspaceId: WS_SEEN,
      targetType: "playbook",
      targetId: playbookId,
      changeType: "update",
      data: { id: playbookId, criteria: [] },
      summary,
    },
    workspaceId: WS_SEEN,
    projectId: null,
    threadId: null,
    sessionId: null,
    correlationId: null,
    agentUserId: null,
    subjectUserId: null,
    createdBy: VIEWER,
    reviewedBy: null,
    createdAt: now,
    updatedAt: now,
  } as never;
}

async function reviewSummary(row: never) {
  const [out] = await enrichProposalsForDisplay([row], VIEWER);
  return out as unknown as { review: { summary?: string } };
}

describe('read time — a stored "Update Template" names its playbook', () => {
  it("a playbook the viewer can read is named (a pre-rename summary too)", async () => {
    // Filed before D1: the stored summary spells the playbook's OLD noun.
    const out = await reviewSummary(updateRow(PB_SEEN, "Update Template"));
    // The row's payload sets `criteria`: the title says so.
    expect(out.review.summary).toBe('Set criteria on "Business Model (GRP)"');
    // Filed today: the same bare title in the current noun.
    const now = await reviewSummary(
      updateRow(PB_SEEN, `Update ${resolveObjectNoun("playbook")}`)
    );
    expect(now.review.summary).toBe(out.review.summary);
  });

  it("a playbook the viewer cannot read is never named", async () => {
    const out = await reviewSummary(updateRow(PB_HIDDEN, "Update Template"));
    expect(out.review.summary).toBe("Update Template");
    expect(JSON.stringify(out)).not.toContain(HIDDEN_NAME);
  });
});

describe('read time — a stored "Update Space" names its space', () => {
  function spaceRow(spaceId: string) {
    const row = updateRow(PB_SEEN, "Update Space") as unknown as Record<
      string,
      unknown
    >;
    return {
      ...row,
      targetType: "workspace",
      targetId: spaceId,
      data: {
        ...(row.data as Record<string, unknown>),
        targetType: "workspace",
        targetId: spaceId,
        data: {
          id: spaceId,
          operation: "set_primary_surface",
          primarySurface: { kind: "document" },
        },
      },
    } as never;
  }

  it("a space the viewer is in is named, with what the change sets", async () => {
    const out = await reviewSummary(spaceRow(WS_SEEN));
    expect(out.review.summary).toBe('Set primary surface on "Foundation"');
  });

  it("a space the viewer is not in is never named", async () => {
    const out = await reviewSummary(spaceRow(WS_HIDDEN));
    expect(out.review.summary).toBe("Update Space");
    expect(JSON.stringify(out)).not.toContain("Hidden WS");
  });

  it("the changes-to-review row reads the name under the same floor", async () => {
    const row = (id: string, targetId: string) => ({
      id,
      proposalType: "update",
      targetType: "workspace",
      targetId,
    });
    const targets = await readClusterTargets(
      [row("seen", WS_SEEN), row("hidden", WS_HIDDEN)],
      VIEWER
    );
    expect(targets.get("seen")?.name).toBe("Foundation");
    expect(targets.has("hidden")).toBe(false);
  });
});

/**
 * A playbook RUN proposal filed on the engine's plain default carries no
 * reason code (dogfood e3c39721 §1: d95014db had no `governanceReason`), so
 * the card said only "Run Playbook". It now reads the default ask's sentence
 * from the one sentences home. A row WITH a reason code keeps the engine's.
 */
describe("a run proposal says why it waits", () => {
  function runRow(governanceReason: string | null) {
    const row = updateRow(PB_SEEN, "Run Playbook") as unknown as Record<
      string,
      unknown
    >;
    return {
      ...row,
      proposalType: "run",
      governanceReason,
      data: {
        ...(row.data as Record<string, unknown>),
        changeType: "run",
        data: { playbookId: PB_SEEN, name: "Business Model (GRP)" },
      },
    } as never;
  }

  it("on the plain default: the default ask's sentence", async () => {
    const [out] = await enrichProposalsForDisplay([runRow(null)], VIEWER);
    expect((out as { policyReason?: string }).policyReason).toBe(
      "Running a playbook starts work that carries on by itself, so it waits for you."
    );
  });

  it("with an engine reason: the engine's sentence, not the default's", async () => {
    const [out] = await enrichProposalsForDisplay(
      [runRow("WRITES_REQUIRE_PROPOSAL")],
      VIEWER
    );
    expect((out as { policyReason?: string }).policyReason).toBe(
      "This agent asks before every change."
    );
  });
});
