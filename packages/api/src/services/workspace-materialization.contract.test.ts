/**
 * Contract tests — "green must mean works" net for the shared workspace
 * install core.
 * ============================================================================
 *
 * Drives the REAL entry points BOTH install doors converge on:
 *   1. `materializeWorkspaceCore` (Hub `POST /api/hub/packages/apply` +
 *      tRPC `workspaces.createFromDefinition` share this ONE resolve/create/
 *      compose step — see workspace-materialization-service.ts's own header).
 *   2. `applyPackagePostWorkspace` (the ONE post-workspace door — capabilities/
 *      automations/playbooks/loops — both doors' "phase 2").
 *
 * In-process, REAL Postgres, NO live Control Plane: a capability template is
 * seeded directly into the pod-local `cp_catalog_cache` table under the
 * official catalog's source (the SAME rows `loadCapabilityTemplate` →
 * `fetchCPCapabilityTemplate` reads — see cp-template-client.ts), so
 * resolution is fully deterministic offline. (Until 2026-10-21 the fixture
 * seeded `capability_template_cache`, retired in July: every install threw
 * "not found", the error was caught into the result, and A–C read 0 rows —
 * which is why every apply below now asserts no capability errored.) The fixture mirrors the REAL "the-arch" grant
 * capability (a grant-ops capability: 4 automations / 1 skill / 1 playbook /
 * 0 tools) that shipped with its automations/playbooks silently dropped this
 * session — this is the exact bug class these tests are a net for.
 *
 * Requires a live Postgres (see packages/api/vitest.config.ts DATABASE_URL;
 * prefer `synap_test`). Run: `DATABASE_URL=postgresql://postgres:synap_dev_password@localhost:5432/synap_test pnpm --filter @synap/api test workspace-materialization.contract`
 *
 * ── ANTI-SKIP GUARDRAIL ─────────────────────────────────────────────────────
 * `describe.skipIf` renders identically to a pass in most CI summaries — a
 * silently-false `SCHEMA_LOADS` (or a beforeAll that no-ops) would make this
 * whole net vanish without a single red line. Two independent defenses:
 *   1. `SCHEMA_LOADS_SANITY` below is a plain (never-skipped) `it` — if the
 *      schema import gate ever flips false, THIS fails loudly instead of the
 *      whole suite quietly disappearing.
 *   2. Every contract test asserts a SENTINEL (the seeded cache row is
 *      actually readable back, count === 1) BEFORE its real assertions — a
 *      test body that never ran can't satisfy either.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { sql } from "@synap/database";
import { cpCatalogCache } from "@synap/database/schema";
import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { materializeWorkspaceCore } from "./workspace-materialization-service.js";
import { applyPackagePostWorkspace } from "./package-apply-post-workspace.js";
import { createWorkspaceFromDefinition } from "@synap/database";
import type { WorkspaceDefinitionInput } from "@synap/database";

// Same circular-import defense as
// `packages/database/src/__tests__/reconcile-workspace-from-definition.test.ts`:
// guard on a real schema export actually being bound, so a broken SSR
// transform skips cleanly instead of throwing "table X is undefined" deep
// inside a repository. See SCHEMA_LOADS_SANITY below for why a false here is
// never silent.
const SCHEMA_LOADS = !!cpCatalogCache;

const suf = randomUUID().slice(0, 8);
const userId = `test-matcore-${suf}`;

/** A CapabilityDefinition fixture shaped exactly like the real
 * grant-ops capability template that shipped with 4 automations / 1 skill /
 * 1 playbook silently dropped — the bug this net exists for. */
function grantCapabilityFixture(key: string, tag: string) {
  return {
    key,
    name: `Contract Grant Capability ${tag}`,
    description: "contract-test fixture mirroring a grant-ops capability",
    params: [],
    vault: [],
    tools: [],
    skills: [
      {
        name: `grant-advisor-skill-${tag}`,
        kind: "instruction",
        scope: "pod",
        description: "Advisor skill fixture",
        code: "When asked about a grant, advise on scope/abstract/build stages.",
      },
    ],
    automations: [
      {
        name: `grant-automation-1-${tag}`,
        triggerType: "cron",
        triggerConfig: { expression: "0 9 * * *" },
        flowDefinition: { nodes: [], edges: [] },
      },
      {
        name: `grant-automation-2-${tag}`,
        triggerType: "cron",
        triggerConfig: { expression: "0 10 * * *" },
        flowDefinition: { nodes: [], edges: [] },
      },
      {
        name: `grant-automation-3-${tag}`,
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: { nodes: [], edges: [] },
      },
      {
        name: `grant-automation-4-${tag}`,
        triggerType: "event",
        triggerConfig: { eventPattern: "entity.create.*" },
        flowDefinition: { nodes: [], edges: [] },
      },
    ],
    playbooks: [
      {
        name: `grant-playbook-${tag}`,
        description: "Grant client playbook fixture",
        goalTemplate: `Advance the grant client through the pipeline (${tag}).`,
        executor: "is-agent",
        status: "draft",
      },
    ],
  };
}

/** Insert (or refresh) the official catalog's cache row for a capability —
 * the ONE fixture door these tests need; mirrors cp-catalog-sync. Uses
 * JSON.stringify + ::jsonb (NOT postgres.js sql.json()) — sql.json() crashes
 * on this driver version (known repo gotcha). */
async function seedCapabilityTemplate(
  key: string,
  def: ReturnType<typeof grantCapabilityFixture>
): Promise<void> {
  const defJson = JSON.stringify(def);
  await sql`
    INSERT INTO cp_catalog_cache (source, kind, slug, name, description, definition, synced_at)
    VALUES (${officialCatalogUrl()}, 'capability', ${key}, ${def.name}, ${def.description}, ${defJson}::jsonb, now())
    ON CONFLICT (source, kind, slug) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      definition = excluded.definition,
      retired_at = NULL,
      synced_at = now()
  `;
}

/** Apply, and fail on any capability the install reported as an error — the
 * result is where a "template not found" lands; reading only row counts made
 * that failure look like "0 automations". */
async function applyAndExpectNoCapabilityError(
  input: Parameters<typeof applyPackagePostWorkspace>[0]
): Promise<void> {
  const result = await applyPackagePostWorkspace(input);
  const caps = (result.capabilities ?? []) as Array<{
    status: string;
    message?: string;
  }>;
  expect(caps.filter((c) => c.status === "error")).toEqual([]);
}

async function insertTestUser(id: string): Promise<void> {
  await sql`
    INSERT INTO users (id, email, name)
    VALUES (${id}, ${`${id}@test.local`}, 'Contract Test')
    ON CONFLICT (id) DO NOTHING
  `;
}

function minimalDefinition(tag: string): WorkspaceDefinitionInput {
  return {
    workspaceName: `Contract WS ${tag}`,
    profiles: [
      {
        slug: `cwsprofile-${tag}`,
        displayName: "Item",
        properties: [{ slug: "status", label: "Status", valueType: "text" }],
      },
    ],
  };
}

async function countAutomations(
  workspaceId: string,
  namePrefix: string
): Promise<number> {
  const rows = await sql`
    SELECT id, name FROM automations
    WHERE workspace_id = ${workspaceId} AND name LIKE ${namePrefix + "%"}
  `;
  return rows.length;
}

async function countSkills(name: string): Promise<number> {
  const rows = await sql`
    SELECT id FROM skills WHERE name = ${name}
  `;
  return rows.length;
}

async function countPlaybooks(
  workspaceId: string,
  name: string
): Promise<number> {
  const rows = await sql`
    SELECT id FROM playbooks WHERE workspace_id = ${workspaceId} AND name = ${name}
  `;
  return rows.length;
}

async function cleanupWorkspace(workspaceId: string | undefined) {
  if (!workspaceId) return;
  await sql`DELETE FROM playbooks WHERE workspace_id = ${workspaceId}`;
  await sql`DELETE FROM automations WHERE workspace_id = ${workspaceId}`;
  await sql`DELETE FROM capabilities WHERE workspace_id = ${workspaceId}`;
  await sql`DELETE FROM property_defs WHERE profile_id IN (SELECT id FROM profiles WHERE workspace_id = ${workspaceId})`;
  await sql`DELETE FROM profiles WHERE workspace_id = ${workspaceId}`;
  await sql`DELETE FROM views WHERE workspace_id = ${workspaceId}`;
  await sql`DELETE FROM workspace_members WHERE workspace_id = ${workspaceId}`;
  await sql`DELETE FROM workspaces WHERE id = ${workspaceId}`;
}

/** The grant capability's container is POD-SCOPED (workspace_id NULL — see
 * `isPodScoped` in create-from-definition.ts, driven by the fixture's
 * `scope: "pod"` skill), so it is NOT covered by `cleanupWorkspace`'s
 * workspace-scoped deletes. Cleaned separately, keyed by its unique name. */
async function cleanupPodCapabilityContainer(name: string) {
  await sql`DELETE FROM capabilities WHERE workspace_id IS NULL AND name = ${name}`;
}

// ── Anti-skip sanity — NEVER gated by skipIf. If this fails, the schema
// import gate flipped false and the whole contract suite below silently
// skipped — a red failure here, not a quiet green no-op. ─────────────────────
describe("SCHEMA_LOADS sanity (never skipped)", () => {
  it("the schema module resolved a real table binding", () => {
    expect(SCHEMA_LOADS).toBe(true);
  });
});

describe.skipIf(!SCHEMA_LOADS)(
  "materializeWorkspaceCore + applyPackagePostWorkspace — contract tests",
  () => {
    beforeAll(async () => {
      await insertTestUser(userId);
    });

    afterAll(async () => {
      await sql`DELETE FROM users WHERE id = ${userId}`;
    });

    // ── A. exact capability materialization (the shipped bug) ───────────────
    it("A: install a grant capability → materializes exactly 4 automations / 1 skill / 1 playbook", async () => {
      const tag = `a-${suf}`;
      const capKey = `contract-grant-${tag}`;
      const def = grantCapabilityFixture(capKey, tag);
      let workspaceId: string | undefined;

      try {
        await seedCapabilityTemplate(capKey, def);

        // SENTINEL — prove the fixture seed actually executed (anti-skip
        // guardrail #2): if this were 0, the test body did not really run
        // the setup and every assertion below would be vacuous.
        const [seeded] = await sql`
          SELECT count(*)::int AS count FROM cp_catalog_cache WHERE kind = 'capability' AND slug = ${capKey}
        `;
        expect(seeded.count).toBe(1);

        const created = await materializeWorkspaceCore({
          definition: minimalDefinition(tag),
          userId,
          deferCreate: false,
          workspaceName: `Contract WS ${tag}`,
          createdBy: "provisioning",
        });
        expect(created.status).toBe("created");
        if (created.status !== "created") throw new Error("unreachable");
        workspaceId = created.workspaceId;

        await applyAndExpectNoCapabilityError({
          workspaceId,
          userId,
          body: { capabilities: [{ templateKey: capKey }] },
        });

        // ── The exact bug: automations/playbooks silently dropped. ─────────
        const automationCount = await countAutomations(
          workspaceId,
          `grant-automation-`
        );
        expect(automationCount).toBe(4);

        const skillCount = await countSkills(`grant-advisor-skill-${tag}`);
        expect(skillCount).toBe(1);

        const playbookCount = await countPlaybooks(
          workspaceId,
          `grant-playbook-${tag}`
        );
        expect(playbookCount).toBe(1);
      } finally {
        await cleanupWorkspace(workspaceId);
        await cleanupPodCapabilityContainer(def.name);
        await sql`DELETE FROM skills WHERE name = ${`grant-advisor-skill-${tag}`}`;
        await sql`DELETE FROM cp_catalog_cache WHERE kind = 'capability' AND slug = ${capKey}`;
      }
    });

    // ── B. two-door parity (Hub non-deferred vs tRPC deferCreate:true) ──────
    it("B: Hub's non-deferred create and tRPC's deferCreate:true produce IDENTICAL capability sets", async () => {
      const tag = `b-${suf}`;
      const capKey = `contract-grant-${tag}`;
      const def = grantCapabilityFixture(capKey, tag);
      let hubWorkspaceId: string | undefined;
      let trpcWorkspaceId: string | undefined;

      try {
        await seedCapabilityTemplate(capKey, def);

        // SENTINEL — same anti-skip proof as test A.
        const [seeded] = await sql`
          SELECT count(*)::int AS count FROM cp_catalog_cache WHERE kind = 'capability' AND slug = ${capKey}
        `;
        expect(seeded.count).toBe(1);

        // ── Door 1: Hub's call-shape — materializeWorkspaceCore creates directly. ──
        const hubResult = await materializeWorkspaceCore({
          definition: minimalDefinition(`${tag}-hub`),
          userId,
          deferCreate: false,
          workspaceName: `Contract WS ${tag}-hub`,
          createdBy: "provisioning",
        });
        expect(hubResult.status).toBe("created");
        if (hubResult.status !== "created") throw new Error("unreachable");
        hubWorkspaceId = hubResult.workspaceId;

        // ── Door 2: tRPC's call-shape — materializeWorkspaceCore defers, the
        // caller performs its own (richer) create afterwards. ──────────────
        const trpcResolve = await materializeWorkspaceCore({
          definition: minimalDefinition(`${tag}-trpc`),
          userId,
          deferCreate: true,
        });
        expect(trpcResolve.status).toBe("resolved");
        const trpcCreated = await createWorkspaceFromDefinition({
          definition: minimalDefinition(`${tag}-trpc`),
          userId,
          createdBy: "user",
        });
        trpcWorkspaceId = trpcCreated.workspaceId;

        // Same capability body applied on both doors' resulting workspace.
        await applyAndExpectNoCapabilityError({
          workspaceId: hubWorkspaceId,
          userId,
          body: { capabilities: [{ templateKey: capKey }] },
        });
        await applyAndExpectNoCapabilityError({
          workspaceId: trpcWorkspaceId,
          userId,
          body: { capabilities: [{ templateKey: capKey }] },
        });

        const hubAutomationRows = await sql`
          SELECT name FROM automations WHERE workspace_id = ${hubWorkspaceId} AND name LIKE ${"grant-automation-%"} ORDER BY name
        `;
        const trpcAutomationRows = await sql`
          SELECT name FROM automations WHERE workspace_id = ${trpcWorkspaceId} AND name LIKE ${"grant-automation-%"} ORDER BY name
        `;
        expect(hubAutomationRows.length).toBe(4);
        expect(trpcAutomationRows.length).toBe(4);
        expect(hubAutomationRows.map((r) => r.name)).toEqual(
          trpcAutomationRows.map((r) => r.name)
        );

        const hubPlaybookCount = await countPlaybooks(
          hubWorkspaceId,
          `grant-playbook-${tag}`
        );
        const trpcPlaybookCount = await countPlaybooks(
          trpcWorkspaceId,
          `grant-playbook-${tag}`
        );
        expect(hubPlaybookCount).toBe(1);
        expect(trpcPlaybookCount).toBe(1);

        // The skill is pod-scoped (workspace_id NULL) — created once, REUSED
        // (idempotent, by name) on the second door's apply, never duplicated.
        const skillCount = await countSkills(`grant-advisor-skill-${tag}`);
        expect(skillCount).toBe(1);
      } finally {
        await cleanupWorkspace(hubWorkspaceId);
        await cleanupWorkspace(trpcWorkspaceId);
        await cleanupPodCapabilityContainer(def.name);
        await sql`DELETE FROM skills WHERE name = ${`grant-advisor-skill-${tag}`}`;
        await sql`DELETE FROM cp_catalog_cache WHERE kind = 'capability' AND slug = ${capKey}`;
      }
    });

    // ── C. reconcile applies drift, then is a no-op when already current ────
    it("C: re-applying a capability leaves an automation a person deleted away, makes one that was never made, then no-ops when current", async () => {
      const tag = `c-${suf}`;
      const capKey = `contract-grant-${tag}`;
      const def = grantCapabilityFixture(capKey, tag);
      let workspaceId: string | undefined;

      try {
        await seedCapabilityTemplate(capKey, def);

        // SENTINEL — same anti-skip proof as tests A/B.
        const [seeded] = await sql`
          SELECT count(*)::int AS count FROM cp_catalog_cache WHERE kind = 'capability' AND slug = ${capKey}
        `;
        expect(seeded.count).toBe(1);

        const created = await materializeWorkspaceCore({
          definition: minimalDefinition(tag),
          userId,
          deferCreate: false,
          workspaceName: `Contract WS ${tag}`,
          createdBy: "provisioning",
        });
        expect(created.status).toBe("created");
        if (created.status !== "created") throw new Error("unreachable");
        workspaceId = created.workspaceId;

        // Initial install — the full 4/1/1 set.
        await applyAndExpectNoCapabilityError({
          workspaceId,
          userId,
          body: { capabilities: [{ templateKey: capKey }] },
        });
        expect(await countAutomations(workspaceId, "grant-automation-")).toBe(
          4
        );

        // One automation is gone: the capability made it, so it was deleted.
        await sql`
          DELETE FROM automations
          WHERE workspace_id = ${workspaceId} AND name = ${`grant-automation-2-${tag}`}
        `;
        expect(await countAutomations(workspaceId, "grant-automation-")).toBe(
          3
        );

        // Re-install: what a person removed wins, so it stays away.
        await applyAndExpectNoCapabilityError({
          workspaceId,
          userId,
          body: { capabilities: [{ templateKey: capKey }] },
        });
        expect(await countAutomations(workspaceId, "grant-automation-")).toBe(
          3
        );

        // Not on the record of what was made (an earlier install stopped
        // before it, or the person ticked it): it is made, and the existing
        // ones are reused, not duplicated.
        const rows = await sql`
          SELECT id, metadata -> 'automationsGiven' AS given FROM capabilities WHERE template_key = ${capKey}
        `;
        expect(rows).toHaveLength(1);
        const gone = Object.keys(rows[0]!.given).filter((k) =>
          k.endsWith(`grant-automation-2-${tag}`)
        );
        expect(gone).toHaveLength(1);
        await sql`
          UPDATE capabilities SET metadata = metadata #- ARRAY['automationsGiven', ${gone[0]!}]::text[] WHERE id = ${rows[0]!.id}
        `;
        await applyAndExpectNoCapabilityError({
          workspaceId,
          userId,
          body: { capabilities: [{ templateKey: capKey }] },
        });
        expect(await countAutomations(workspaceId, "grant-automation-")).toBe(
          4
        );

        // Re-install AGAIN on an already-current workspace — a pure no-op,
        // no duplicates.
        await applyAndExpectNoCapabilityError({
          workspaceId,
          userId,
          body: { capabilities: [{ templateKey: capKey }] },
        });
        expect(await countAutomations(workspaceId, "grant-automation-")).toBe(
          4
        );
        expect(await countPlaybooks(workspaceId, `grant-playbook-${tag}`)).toBe(
          1
        );
        expect(await countSkills(`grant-advisor-skill-${tag}`)).toBe(1);
      } finally {
        await cleanupWorkspace(workspaceId);
        await cleanupPodCapabilityContainer(def.name);
        await sql`DELETE FROM skills WHERE name = ${`grant-advisor-skill-${tag}`}`;
        await sql`DELETE FROM cp_catalog_cache WHERE kind = 'capability' AND slug = ${capKey}`;
      }
    });

    it("D: a human-owned loop install creates playbooks before resolving its action placements", async () => {
      const tag = `d-${suf}`;
      const playbookName = `Human-owned template playbook ${tag}`;
      let workspaceId: string | undefined;

      try {
        const created = await materializeWorkspaceCore({
          definition: minimalDefinition(tag),
          userId,
          deferCreate: false,
          workspaceName: `Contract WS ${tag}`,
          createdBy: "provisioning",
        });
        expect(created.status).toBe("created");
        if (created.status !== "created") throw new Error("unreachable");
        workspaceId = created.workspaceId;

        await applyAndExpectNoCapabilityError({
          workspaceId,
          userId,
          body: {
            loops: [
              {
                definition: {
                  key: `human-owned-loop-${tag}`,
                  name: `Human-owned loop ${tag}`,
                  playbooks: [
                    {
                      ref: "qualify",
                      name: playbookName,
                      goalTemplate: "Qualify the selected lead.",
                      executor: "is-agent",
                    },
                  ],
                  triggers: [],
                },
              },
            ],
            actionPlacements: [
              {
                profileSlug: "person",
                surface: "entity-detail",
                kind: "playbook",
                ref: playbookName,
                label: "Qualify lead",
              },
            ],
          },
        });

        const [playbook] = await sql`
          SELECT id FROM playbooks
          WHERE workspace_id = ${workspaceId} AND name = ${playbookName}
        `;
        expect(playbook?.id).toBeTruthy();

        const [workspace] = await sql`
          SELECT settings FROM workspaces WHERE id = ${workspaceId}
        `;
        const placements = (
          workspace?.settings as {
            actionPlacements?: Array<{ ref?: string; label?: string }>;
          }
        ).actionPlacements;
        expect(placements).toContainEqual({
          profileSlug: "person",
          surface: "entity-detail",
          kind: "playbook",
          ref: playbook.id,
          label: "Qualify lead",
        });
      } finally {
        await cleanupWorkspace(workspaceId);
      }
    });
  }
);
