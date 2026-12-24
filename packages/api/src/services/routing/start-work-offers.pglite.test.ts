/**
 * START-WORK OFFERS (plan 1fb5ec9a §3.3, D6 "both, the match first"), through
 * the real access predicates on PGlite: an applied capture offers its
 * best-matching process, then a blank job about what it landed; an offer
 * never names a playbook or an object the viewer cannot read; a pending or
 * rejected request offers nothing; a matcher that throws says so.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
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
  return { ...actual, db: drizzle(client, { schema }) };
});

import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";
import type { RouteMatchers } from "./load-route-suggestions.js";
import {
  loadApprovedStartWorkOffers,
  loadProposalStartWorkOffers,
  loadStartWorkOffers,
} from "./start-work-offers.js";

const VIEWER = "viewer-1";
const OTHER = "other-1";
const WS_SEEN = randomUUID();
const WS_HIDDEN = randomUUID();
const PB_SEEN = randomUUID();
const PB_HIDDEN = randomUUID();
const DECISION = randomUUID();
const HIDDEN_DECISION = randomUUID();
const VIEWER_ACCESS = { userId: VIEWER, roster: true };

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  // The mock builds the PGlite client when `@synap/database` is first
  // imported: import it here, not only through the module under test.
  await import("@synap/database");
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Builder',$3),($2,'Hidden WS',$4)`,
    [WS_SEEN, WS_HIDDEN, VIEWER, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$5,$6,'owner')`,
    [randomUUID(), WS_SEEN, VIEWER, randomUUID(), WS_HIDDEN, OTHER]
  );
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status) values ($1,$2,$3,'Act on a decision','g','active'),($4,$5,$6,'Someone else''s process','g','active')`,
    [PB_SEEN, WS_SEEN, VIEWER, PB_HIDDEN, WS_HIDDEN, OTHER]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'decision','Ship offers','{}'::jsonb),($4,$5,$6,'decision','Their decision','{}'::jsonb)`,
    [DECISION, VIEWER, WS_SEEN, HIDDEN_DECISION, OTHER, WS_HIDDEN]
  );
}, 120_000);

/** A matcher that offers the given playbook, built for decisions. */
function matchers(playbookId: string, name = "Matched process") {
  const m = {
    playbooks: vi.fn(async () => [
      {
        id: playbookId,
        name,
        goalTemplate: "Act on it",
        subjectProfileSlug: "decision",
      },
    ]),
    rules: vi.fn(async () => ({
      matches: [],
      proposedPlaybookIds: new Set<string>(),
    })),
  };
  return m satisfies RouteMatchers;
}

function row(status: string) {
  return {
    id: randomUUID(),
    status,
    proposalType: "create",
    targetType: "entity",
    targetId: DECISION,
    data: { landed: [{ kind: "entity", id: DECISION, role: "created" }] },
    workspaceId: WS_SEEN,
  };
}

const SUBJECT = {
  kind: "entity",
  id: DECISION,
  profileSlug: "decision",
  name: "Ship offers",
};

describe("start-work offers — what can start from what landed", () => {
  it("an applied capture: the best-matching process first, then a blank job", async () => {
    const res = await loadProposalStartWorkOffers({
      ctx: {},
      viewer: VIEWER_ACCESS,
      proposal: row("approved"),
      matchers: matchers(PB_SEEN),
    });
    expect(res).toEqual({
      status: "ok",
      offers: [
        {
          kind: "process",
          playbookId: PB_SEEN,
          // The name the viewer reads, not the matcher's.
          name: "Act on a decision",
          reason: expect.any(String),
          subject: SUBJECT,
          start: {
            tool: "synap_start_session",
            args: { subjectEntityId: DECISION, templateId: PB_SEEN },
          },
        },
        {
          kind: "blank",
          subject: SUBJECT,
          start: {
            tool: "synap_start_session",
            args: { subjectEntityId: DECISION },
          },
        },
      ],
    });
  });

  it("a playbook the viewer cannot read is dropped: only the blank job", async () => {
    const res = await loadStartWorkOffers({
      ctx: {},
      viewer: VIEWER_ACCESS,
      landed: [{ kind: "entity", id: DECISION, role: "created" }],
      matchers: matchers(PB_HIDDEN, "Someone else's process"),
    });
    expect(res.status).toBe("ok");
    const offers = res.status === "ok" ? res.offers : [];
    expect(offers.map((o) => o.kind)).toEqual(["blank"]);
    expect(JSON.stringify(res)).not.toContain(PB_HIDDEN);
  });

  it("an object the viewer cannot read is no subject: nothing to start", async () => {
    const m = matchers(PB_SEEN);
    const res = await loadStartWorkOffers({
      ctx: {},
      viewer: VIEWER_ACCESS,
      landed: [{ kind: "entity", id: HIDDEN_DECISION, role: "created" }],
      matchers: m,
    });
    expect(res).toEqual({ status: "none", reason: "nothing_landed" });
    expect(JSON.stringify(res)).not.toContain(HIDDEN_DECISION);
    expect(m.playbooks).not.toHaveBeenCalled();
  });

  it.each(["pending", "rejected"])(
    "a %s request has no offers",
    async (status) => {
      const m = matchers(PB_SEEN);
      const res = await loadProposalStartWorkOffers({
        ctx: {},
        viewer: VIEWER_ACCESS,
        proposal: row(status),
        matchers: m,
      });
      expect(res).toEqual({ status: "none", reason: "not_applied" });
      expect(m.playbooks).not.toHaveBeenCalled();
    }
  );

  it("a matcher that throws is a failed read, never an empty one", async () => {
    const m = matchers(PB_SEEN);
    m.playbooks.mockRejectedValueOnce(new Error("matcher down"));
    const res = await loadStartWorkOffers({
      ctx: {},
      viewer: VIEWER_ACCESS,
      landed: [{ kind: "entity", id: DECISION, role: "created" }],
      matchers: m,
    });
    expect(res).toEqual({ status: "failed", error: "matcher down" });
  });

  it("after an approval: read off the stamped row", async () => {
    const approved = row("approved");
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by)
       values ($1,$2,'entity',$3,'create','approved',$4::jsonb,$5)`,
      [approved.id, WS_SEEN, DECISION, JSON.stringify(approved.data), VIEWER]
    );
    const res = await loadApprovedStartWorkOffers({
      ctx: {},
      viewer: VIEWER_ACCESS,
      proposalId: approved.id,
      matchers: matchers(PB_SEEN),
    });
    expect(res.status === "ok" ? res.offers.map((o) => o.kind) : res).toEqual([
      "process",
      "blank",
    ]);
  });
});
