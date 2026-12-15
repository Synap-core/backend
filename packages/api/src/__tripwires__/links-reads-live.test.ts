import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE (a RATCHET) — a read of `links` asks whether the link still holds.
 *
 * A link is never deleted to express a change of state (decision 0180ee35):
 * a released or voided row STAYS, with who, when and why. So every read of
 * the table that means "what is linked now" must filter on
 * `liveLinkWhere()` (`@synap/database`, schema/links.ts), or derive each
 * row's `EdgeView` (`edgeViewOf`, `@synap-core/types/connections`), whose
 * `live` says it. A reader that does neither reads a released link as live
 * the day its link type starts releasing instead of deleting (L5–L8).
 *
 * WHY A RATCHET: about 110 files read `links` today, and every row is still
 * `active`, so an unfiltered read is not yet wrong. Each link type's readers
 * convert together with its writers, one PR per type (L5–L8). So today's
 * unfiltered reads stand as an EXACT per-file allowance: a new unfiltered
 * read turns this red, and so does a file whose reads were converted (lower
 * its number in the same PR, or drop the file). Never raise one.
 *
 * HOW IT COUNTS (per file, comments stripped): read sites (Drizzle
 * `.from(links)`, `*Join(links,`, `.query.links.`; raw SQL `FROM links` /
 * `JOIN links` / `FROM ${links}`) minus live filters, ONLY these: `liveLinkWhere(`,
 * an explicit active test (`state = 'active'` in SQL, `eq(links.state,
 * "active")`), `isLiveEdgeRow(`, `edgeViewOf(`; floored at 0. A bare
 * `links.state` is NOT a filter: a writer's `.set({ state })` or a lookup of
 * released rows would otherwise cancel an unfiltered read in the same file.
 * An explicit active test still counts wherever it sits, a writer's
 * compare-and-set on `active` included (the granularity below).
 *
 * What this does NOT see, measured: which read a filter belongs to (the
 * granularity is the file: a filter on one read covers another in the same
 * file), a `links` table imported under another name or aliased with
 * `alias()`, and reads through `getLinksFor` / `readEdgeViews` (they are the
 * filtered doors). A history read (an audit, a timeline) that wants released
 * rows on purpose goes through `readEdgeViews({ history: true })`.
 *
 * Ledger:
 * - 14 Dec 2026 (L4): set. `getLinksFor` filters live.
 * - 15 Dec 2026 (L4 on L2): 110 -> 108 files. `revert-creations.ts` no longer
 *   reads links (the door, #1920, writes and reads its rows);
 *   `links-service.ts` `getCapabilityMemberParts` filters live.
 */
const PACKAGES = join(__dirname, "..", "..", "..");

/** Unfiltered reads of `links`, per file (relative to `packages/`). */
const UNFILTERED_READ_ALLOWANCE: Record<string, number> = {
  "api/src/access/session-counted-spaces.ts": 2,
  "api/src/connectors/external-dispatch.ts": 3,
  "api/src/connectors/unipile-connection.ts": 1,
  "api/src/notifications/session-unblock-reactor.ts": 4,
  "api/src/routers/capabilities.ts": 1,
  "api/src/routers/capability-containers.ts": 2,
  "api/src/routers/captures.ts": 2,
  "api/src/routers/documents.ts": 2,
  "api/src/routers/hub-protocol/rest/pod-config.ts": 1,
  "api/src/routers/tools.ts": 1,
  "api/src/services/agent-dispatch/agent-assignment.ts": 3,
  "api/src/services/agent-dispatch/agent-binding.ts": 3,
  "api/src/services/agent-dispatch/hand-off-playbook.ts": 2,
  "api/src/services/agent-dispatch/route.ts": 1,
  "api/src/services/capabilities/addon.ts": 5,
  "api/src/services/capabilities/backfill-capability-emits.ts": 1,
  "api/src/services/capabilities/capability-catalog.ts": 3,
  "api/src/services/capabilities/capability-connections.ts": 1,
  "api/src/services/capabilities/capability-nango-sync.ts": 1,
  "api/src/services/capabilities/capability-provider-resolution.ts": 1,
  "api/src/services/capabilities/capability-registry.ts": 3,
  "api/src/services/capabilities/capability-shadows.ts": 3,
  "api/src/services/capabilities/create-declarative-verb.ts": 1,
  "api/src/services/capabilities/execute-capability.ts": 1,
  "api/src/services/capabilities/file-parameters.ts": 1,
  "api/src/services/capabilities/reconcile-capabilities-to-templates.ts": 3,
  "api/src/services/capabilities/set-skill-approved.ts": 1,
  "api/src/services/capabilities/uninstall-capability.ts": 2,
  "api/src/services/captures/captured-subject.ts": 1,
  "api/src/services/decisions/decision-timeout.ts": 1,
  "api/src/services/diagnose/capability-composition.ts": 2,
  "api/src/services/diagnose/global.ts": 1,
  "api/src/services/event-sync/storybook-door.ts": 1,
  "api/src/services/event-sync/sync-state-store.ts": 2,
  "api/src/services/focus-sessions/continuation-packet.ts": 5,
  "api/src/services/focus-sessions/decision-arms.ts": 2,
  "api/src/services/focus-sessions/find-open-session-twin.ts": 1,
  "api/src/services/focus-sessions/owed-outputs.ts": 1,
  "api/src/services/focus-sessions/provide-connect.ts": 1,
  "api/src/services/focus-sessions/session-blocked-by.ts": 2,
  "api/src/services/focus-sessions/session-changes.ts": 1,
  "api/src/services/focus-sessions/session-inputs.ts": 1,
  "api/src/services/focus-sessions/session-interactions.ts": 1,
  "api/src/services/focus-sessions/session-list-conditions.ts": 2,
  "api/src/services/focus-sessions/session-orchestration.ts": 1,
  "api/src/services/focus-sessions/session-output-edges.ts": 4,
  "api/src/services/focus-sessions/session-outputs.ts": 1,
  "api/src/services/focus-sessions/session-path-sections.ts": 2,
  "api/src/services/focus-sessions/session-recall.ts": 1,
  "api/src/services/focus-sessions/session-subject-where.ts": 1,
  "api/src/services/focus-sessions/session-tree-filing.ts": 1,
  "api/src/services/focus-sessions/session-usage.ts": 3,
  "api/src/services/focus-sessions/start-orchestrator.ts": 1,
  "api/src/services/health/metrics/work/link-use.ts": 1,
  "api/src/services/intake/capture-room.ts": 1,
  "api/src/services/lifecycle/left-behind.ts": 2,
  "api/src/services/lifecycle/worked-by.ts": 2,
  "api/src/services/links/dependency-links.ts": 10,
  "api/src/services/links/dependency-relation-read.ts": 1,
  "api/src/services/package-updates/capability-actions.ts": 1,
  "api/src/services/playbooks/playbook-method.ts": 1,
  "api/src/services/playbooks/playbook-skills.ts": 1,
  "api/src/services/playbooks/workers.ts": 1,
  "api/src/services/projects/admin-list.ts": 1,
  "api/src/services/projects/pillar-health.ts": 3,
  "api/src/services/proposals/outbound.ts": 1,
  "api/src/services/proposals/part-reach.ts": 1,
  "api/src/services/reversibility/safe-revert.ts": 3,
  "api/src/services/routing/match-sessions-for-entity.ts": 1,
  "api/src/services/rules/lineage.ts": 4,
  "api/src/services/runs/index.ts": 1,
  "api/src/services/runs/tool-lens.ts": 1,
  "api/src/services/sharing/published-page.ts": 1,
  "api/src/services/signal/index.ts": 1,
  "api/src/services/signals/convertible-goals.ts": 1,
  "api/src/services/signals/needs-you-context.ts": 1,
  "api/src/services/space-contract/space-contract-sources.ts": 1,
  "api/src/services/space-contract/space-health-sources.ts": 1,
  "api/src/services/status/status-facts.ts": 1,
  "api/src/services/status/status-read.ts": 1,
  "api/src/services/status/status-rollup.ts": 4,
  "api/src/services/surfaces/attach.ts": 7,
  "api/src/services/timeline/read-timeline.ts": 1,
  "api/src/services/tools/tool-capability.ts": 1,
  "api/src/services/tracks/goal-content.ts": 1,
  "api/src/services/tracks/goal-placement.ts": 2,
  "api/src/services/tracks/goal-source-entity.ts": 1,
  "api/src/services/tracks/pathway-replan.ts": 2,
  "api/src/services/tracks/tracks-service.ts": 2,
  "api/src/services/workflow-place/index.ts": 1,
  "api/src/services/workspace-admin-overview.ts": 1,
  "api/src/utils/plan-callers.ts": 2,
  "api/src/utils/project-subject.ts": 4,
  "api/src/utils/project-workspace.ts": 4,
  "database/scripts/repair-duplicate-config-rows.ts": 8,
  "database/src/conversions/engine.ts": 8,
  "database/src/services/entity-merge-service.ts": 3,
  "database/src/services/workspace-resolution-service.ts": 1,
  "database/src/utils/listable-entity.ts": 3,
  "database/src/utils/resolve-agent-governance-decision.ts": 1,
  "database/src/utils/session-spawn.ts": 3,
  "database/src/utils/stage-run-waiting.ts": 2,
  "database/src/utils/worker-enablement.ts": 1,
  "database/src/utils/worker-target-result.ts": 2,
  "jobs/src/utils/orchestrator-hold.ts": 1,
  "jobs/src/utils/playbook-scorecard.ts": 1,
  "jobs/src/workers/steps/command-skill-capability.ts": 1,
  "jobs/src/workers/steps/messages-query.ts": 1,
};

/** Block comments, then `//` comments that do not follow `:` (a URL) or a quote. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const READS = [
  /\.from\(\s*links\s*\)/g,
  /[Jj]oin\(\s*links\s*,/g,
  /\.query\.links\./g,
  /\b(?:from|join)\s+"?links"?(?=[\s;`)]|$)/gim,
  /\b(?:from|join)\s+\$\{links\}/gi,
];
const FILTERS = [
  /\bliveLinkWhere\(/g,
  /\bstate\s*=\s*'active'/g,
  /\beq\(\s*links\.state\s*,\s*"active"\s*\)/g,
  /\bisLiveEdgeRow\(/g,
  /\bedgeViewOf\(/g,
];
const count = (res: RegExp[], src: string) =>
  res.reduce((n, re) => n + [...src.matchAll(re)].length, 0);

function unfilteredIn(src: string): number {
  const code = stripComments(src);
  return Math.max(0, count(READS, code) - count(FILTERS, code));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (
      name === "node_modules" ||
      name === "dist" ||
      name === "__tests__" ||
      name === "__tripwires__" ||
      name === "migrations"
    )
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".d.ts")
    )
      out.push(p);
  }
  return out;
}

function scan(): { unfiltered: Record<string, number>; scanned: number } {
  const unfiltered: Record<string, number> = {};
  let scanned = 0;
  for (const pkg of readdirSync(PACKAGES)) {
    for (const sub of ["src", "scripts"]) {
      const dir = join(PACKAGES, pkg, sub);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      for (const file of walk(dir)) {
        scanned++;
        const n = unfilteredIn(readFileSync(file, "utf8"));
        if (n) unfiltered[relative(PACKAGES, file).replace(/\\/g, "/")] = n;
      }
    }
  }
  return { unfiltered, scanned };
}

describe("tripwire: reads of links ask whether the link still holds (a ratchet)", () => {
  it("self-check: the patterns see each read and each filter, and skip comments", () => {
    expect(unfilteredIn("db.select().from(links).where(x)")).toBe(1);
    expect(unfilteredIn(".innerJoin(links, eq(a, b))")).toBe(1);
    expect(unfilteredIn("db.query.links.findMany()")).toBe(1);
    expect(unfilteredIn("sql`SELECT id FROM links WHERE x`")).toBe(1);
    expect(unfilteredIn("sql`select 1 from ${links} l`")).toBe(1);
    expect(
      unfilteredIn("db.select().from(links).where(and(x, liveLinkWhere()))")
    ).toBe(0);
    expect(
      unfilteredIn("sql`SELECT 1 FROM links WHERE state = 'active'`")
    ).toBe(0);
    expect(unfilteredIn("// db.select().from(links)\n/* FROM links */")).toBe(
      0
    );
    expect(unfilteredIn(".from(linksArchive)")).toBe(0);
    expect(
      unfilteredIn(
        'db.select().from(links).where(and(x, eq(links.state, "active")))'
      )
    ).toBe(0);
    // A released-only lookup, or a writer naming the column, is no filter:
    // the read beside it still counts.
    expect(
      unfilteredIn('db.select().from(links).where(eq(links.state, "released"))')
    ).toBe(1);
    expect(
      unfilteredIn(
        'tx.update(links).set({ state: "released" }).where(eq(links.state, "active")); db.select().from(links)'
      )
    ).toBe(0);
    expect(
      unfilteredIn(
        'tx.update(links).set({ state: "released" }); db.select().from(links).where(w)'
      )
    ).toBe(1);
  });

  it("the scan reads the codebase, and the filtered doors filter", () => {
    const { scanned } = scan();
    expect(scanned).toBeGreaterThan(2000);
    const door = readFileSync(
      join(PACKAGES, "api/src/services/links/edge-view-read.ts"),
      "utf8"
    );
    expect(door).toMatch(/liveLinkWhere\(\)/);
    expect(door).toMatch(/edgeViewOf\(/);
    const panel = readFileSync(
      join(PACKAGES, "api/src/services/links/links-service.ts"),
      "utf8"
    );
    expect(panel).toMatch(/liveLinkWhere\(\)/);
  });

  it("unfiltered reads match the allowance exactly", () => {
    expect(
      scan().unfiltered,
      "a read of links with no live filter: add liveLinkWhere() (or derive edgeViewOf); or you converted one: lower UNFILTERED_READ_ALLOWANCE"
    ).toEqual(UNFILTERED_READ_ALLOWANCE);
  });
});
