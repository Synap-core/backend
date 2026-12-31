/**
 * TRIPWIRE — `settings.exposurePolicy` has ONE writer (Sites W2 S3).
 *
 * The exposure policy decides what a workspace lets its owner share with
 * guests, link holders and the public. It is server-owned: only
 * `shares.setPolicy` (owner, signed-in human) may write it, through
 * `WorkspaceRepository.setExposurePolicy`. The repository's generic writers
 * (create / update / mergeSettings — the doors every package / template
 * applier and settings router uses) strip it; that BEHAVIOUR is proven on
 * PGlite in `services/sharing/__tests__/share-doors.pglite.test.ts`
 * ("generic settings writes and package appliers can neither set nor erase
 * it").
 *
 * This file guards the part a behavioural test cannot see: a NEW writer of the
 * `workspaces` row that bypasses the repository. It DERIVES the set of every
 * `.update(workspaces)` / `.insert(workspaces)` call site in every
 * `packages/*\/src` and `apps/*\/src` file (tests excluded) and requires each
 * file's site COUNT to be classified below with the reason it cannot plant the
 * key. A new call site — in a new file or an already-classified one — fails
 * until someone decides it.
 *
 * Second scan: the literal `exposurePolicy` may appear only in the files that
 * own the key. A writer that names it anywhere else is either a second door or
 * a planted value.
 *
 * WHAT THIS DOES NOT SEE (measured by reading the scan, not assumed): a writer
 * through a raw SQL string (`UPDATE workspaces SET …` in a template — zero exist
 * today, checked by grep 2026-09-26), a table alias (`const t = workspaces;
 * db.update(t)`), or a writer that builds the key name dynamically. The
 * classification is per FILE + COUNT, not per call site: moving a site within
 * a file is invisible.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(__dirname, "../../../..");

function sourceRoots(): string[] {
  const roots: string[] = [];
  for (const group of ["packages", "apps"]) {
    const dir = path.join(REPO, group);
    if (!fs.existsSync(dir)) continue;
    for (const pkg of fs.readdirSync(dir)) {
      const src = path.join(dir, pkg, "src");
      if (fs.existsSync(src)) roots.push(src);
    }
  }
  return roots;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (
      entry.name.endsWith(".ts") &&
      !entry.name.includes(".test.") &&
      !full.includes("__tests__") &&
      !full.includes("__tripwires__")
    ) {
      out.push(full);
    }
  }
  return out;
}

const WRITER = /\.(?:update|insert)\(\s*(?:schema\.)?workspaces\s*\)/g;

/**
 * Every file that writes the `workspaces` row, with its call-site count and
 * WHY it cannot plant `exposurePolicy`.
 */
const CLASSIFIED: Record<string, { sites: number; why: string }> = {
  "packages/database/src/repositories/workspace-repository.ts": {
    sites: 10,
    why: "THE door: create/update/mergeSettings strip the key (update carries the stored value over); setExposurePolicy is the one writer; dropPrimarySurfaceMirror is a jsonb_set that removes the layout `primarySurface` key; setHealthIgnore is a jsonb_set on the fixed `healthIgnores` key; setIdentityIcon is a jsonb_set on the fixed `identity` key; replaceSpaceBrief is `settings || {onboarding, onboardingSeed}` (fixed code-literal keys, never the policy); mergeDelivery is `settings || {deliveryPreferences, deliveryTargets}` and claimFirstDeliveryPost `settings || {deliveryFirstPosts}` (fixed keys).",
  },
  // Key-targeted SQL: `settings || '{<fixed key>: …}'` or jsonb_set on a
  // fixed path — the key written is a code literal, never the policy.
  "packages/api/src/routers/connectors-trpc.ts": {
    sites: 1,
    why: "settings || {enrichment}",
  },
  "packages/api/src/routers/devplane.ts": {
    sites: 1,
    why: "settings || {devplane}",
  },
  "packages/api/src/routers/intelligence.ts": {
    sites: 2,
    why: "jsonb_set on serviceCommands / intelligenceServiceId",
  },
  "packages/api/src/routers/proactive.ts": {
    sites: 1,
    why: "settings || {proactiveAi}",
  },
  "packages/api/src/routers/system.ts": {
    sites: 1,
    why: "settings || {corsAllowedOrigins}",
  },
  "packages/api/src/routers/workspaces/mcp-servers.ts": {
    sites: 1,
    why: "settings || {mcpServers}",
  },
  "apps/api/src/startup-hooks.ts": {
    sites: 1,
    why: "settings || {corsAllowedOrigins}",
  },
  // Stored-spread: read the STORED settings, spread them, add/remove a fixed
  // code key. They carry an existing policy over unchanged and cannot add one.
  "packages/api/src/services/package-apply-post-workspace.ts": {
    sites: 1,
    why: "{...stored, actionPlacements}",
  },
  // One template apply (W1/W2): the idempotency key and the template state
  // are written key-only (`settings || {…}` of code-literal keys).
  // The tRPC template doors (W3): fills code-literal keys only where absent.
  "packages/api/src/routers/workspaces/template-door.ts": {
    sites: 1,
    why: "{appId/composedFrom} || settings",
  },
  "packages/api/src/services/template-apply/layer-one.ts": {
    sites: 1,
    why: "settings || {proposalId}",
  },
  "packages/database/src/utils/template-state.ts": {
    sites: 1,
    why: "settings || {template + its legacy mirror keys} (minus retired mirror keys)",
  },
  "packages/api/src/services/package-updates/update-halves.ts": {
    sites: 3,
    why: "jsonb_set on updateParts, in one statement; keys of updateParts and updateNotices removed; and one key of updateNotices removed (tellAnew)",
  },
  "packages/api/src/services/package-updates/space-update-notices.ts": {
    sites: 1,
    why: "jsonb_set on updateNotices, in one statement (two syncs at once both keep theirs)",
  },
  "packages/database/src/utils/template-given.ts": {
    sites: 1,
    why: "jsonb_set on templateGiven, under the row's lock (the record is computed from the stored one, so mergeSettings would lose a concurrent pass)",
  },
  "packages/api/src/services/package-updates/space-template-choice.ts": {
    sites: 1,
    why: "no settings (provisioning_proposal_id column only)",
  },
  "packages/api/src/services/template-apply/base-defaults.ts": {
    sites: 1,
    why: "settings || {baseDefaults}",
  },
  "packages/database/src/utils/create-default-whiteboard.ts": {
    sites: 2,
    why: "{...stored, mainWhiteboardId}",
  },
  "packages/database/src/utils/preferences.ts": {
    sites: 1,
    why: "setNestedValue(stored, typed WorkspacePreferenceKey)",
  },
  "packages/database/src/services/user-provisioning.ts": {
    sites: 2,
    why: "system-created pod-admin workspace: literal settings / {...stored, systemSlug, surfaceClass}",
  },
  "packages/database/src/utils/space-owner.ts": {
    sites: 1,
    why: "no settings (owner_id column only: the name follows the owner's seat)",
  },
  "packages/database/src/utils/ensure-general-space.ts": {
    sites: 1,
    why: "a fresh pod's system-created general space: literal settings {workspaceVisibility}",
  },
  "apps/api/src/routers/provision.ts": {
    sites: 2,
    why: "{...stored, intelligenceServiceId} / stored minus intelligenceServiceId",
  },
  // The legacy Control Plane record's one-time cleanup (cp-link): removes a
  // code-literal key, never adds one.
  "packages/database/src/utils/control-plane-link.ts": {
    sites: 1,
    why: "settings - 'controlPlane'",
  },
  // Writes that do not touch settings at all.
  // R8a moved the archive column write out of routers/workspaces.ts into the
  // archive helper (it now pauses automations in the same transaction).
  "packages/api/src/utils/workspace-archive.ts": {
    sites: 1,
    why: "no settings (archived_at/updated_at column write only); the settings door is WorkspaceRepository",
  },
  "packages/database/src/utils/create-workspace-from-definition.ts": {
    sites: 1,
    why: "no settings (name column); settings go through WorkspaceRepository.create/mergeSettings",
  },
  // "Change the owner": owner_id follows the hand-over, inside its one
  // transaction (WorkspaceRepository.update cannot join it, and announces an
  // update the hand-over's own audit line already records).
  "packages/database/src/services/pod-ownership-handover.ts": {
    sites: 2,
    why: "no settings (owner_id column only, in the ownership hand-over's transaction)",
  },
  // Operator bootstrap script, never reachable from a request.
  "packages/api/src/scripts/create-admin-user.ts": {
    sites: 3,
    why: "CLI bootstrap: literal settings for a fresh admin workspace",
  },
  // Replication of the owner's OWN rows between their devices/pods: it copies
  // the stored settings verbatim (including a policy the owner set), it does
  // not originate one.
  "packages/api/src/routers/sync.ts": {
    sites: 1,
    why: "replica upsert of a synced row",
  },
  // Key-targeted SQL too: the agent-preset re-provision MERGES two fixed
  // code keys into the stored blob (`settings || {…}`), so every other key,
  // controlPlane and exposurePolicy included, survives it. It used to REPLACE
  // the whole blob, which silently reset the owner's policy to the default.
  "packages/api/src/utils/agent-workspace-preset.ts": {
    sites: 1,
    why: "settings || {workspaceType, linkedAgentId}",
  },
};

/** Files allowed to name the key. */
const KEY_OWNERS = new Set([
  "packages/database/src/utils/exposure-policy-settings.ts",
  "packages/database/src/repositories/workspace-repository.ts",
  "packages/api/src/connectors/server-owned-settings.ts",
  "packages/api/src/services/sharing/exposure-policy.ts",
  "packages/api/src/services/sharing/share-service.ts",
]);

const files = sourceRoots().flatMap((r) => walk(r));

function writerCounts(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) {
    const n = [...fs.readFileSync(file, "utf8").matchAll(WRITER)].length;
    if (n > 0) counts.set(path.relative(REPO, file), n);
  }
  return counts;
}

describe("settings.exposurePolicy — one writer", () => {
  const found = writerCounts();

  it("the scan is not vacuous", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(found.size).toBeGreaterThanOrEqual(15);
    // self-check: the regex still sees a literal sample of what it hunts
    expect([..."db.update(workspaces)".matchAll(WRITER)]).toHaveLength(1);
    expect(
      found.get("packages/database/src/repositories/workspace-repository.ts")
    ).toBe(10);
  });

  it("every workspaces-row writer is classified, with its exact site count", () => {
    const unclassified: string[] = [];
    for (const [file, n] of found) {
      const c = CLASSIFIED[file];
      if (!c || c.sites !== n) {
        unclassified.push(
          `${file}: ${n} site(s)${c ? ` (classified ${c.sites})` : ""}`
        );
      }
    }
    expect(
      unclassified,
      "A new writer of the `workspaces` row. Route settings through WorkspaceRepository (which strips `exposurePolicy`), or classify the site here with the reason it cannot plant the key."
    ).toEqual([]);
  });

  it("no classified entry is stale", () => {
    const stale = Object.keys(CLASSIFIED).filter((f) => !found.has(f));
    expect(
      stale,
      "remove the entry — the file no longer writes the row"
    ).toEqual([]);
  });

  it("only the owning files name the key", () => {
    const naming = files
      .filter((f) => fs.readFileSync(f, "utf8").includes("exposurePolicy"))
      .map((f) => path.relative(REPO, f));
    // non-vacuity: the owners are really found by this scan
    expect(naming).toContain(
      "packages/api/src/services/sharing/exposure-policy.ts"
    );
    expect(naming.filter((f) => !KEY_OWNERS.has(f))).toEqual([]);
  });
});

// ── Second guard in this file: the retired start-page mirror ─────────────
//
// It lives here, beside the other workspace-settings writer guard, rather than
// in a tripwire file of its own: a new tripwire file is priced by the shard
// planner at the median packages/api file cost until the committed shard plan
// is refreshed, and that alone pushed the smallest selection over its one-shard
// budget (ci-changes.tripwire, backend#1801). Its real cost is a static scan.
//
// TRIPWIRE — nothing writes `settings.layout.primarySurface` any more.
//
// THE DEFECT THIS PINS (lane H3 follow-up, founder 9 Dec 2026): a space's
// Home used to live in TWO stores, the surface attached in its `detail` slot
// and a mirror in the workspace settings (`layout.primarySurface`). The mirror
// is dropped: the Home is ONE store (`services/surfaces/scope-home.ts`), a
// website or an app is a link document attached there
// (`services/surfaces/home-link.ts`), and the desktop app reads the `home`
// row of `surfaces.forObject`. A writer that comes back splits the Home in two
// again, and the picker/desktop would show a start page the person replaced.
// A template still DECLARES a start page; it is read from the package
// (`services/workspace-declared-home.ts`), never copied into the settings.
//
// WHAT IT SCANS: every non-test `.ts` under every `packages/<pkg>/src` and
// `apps/<app>/src`, DERIVED from the directory listing (a new package or app
// joins by existing; tests, `__tests__`, `__tripwires__` and `.d.ts` are left
// out), comments stripped. A violation is, in code:
//   1. SQL that builds the key: `jsonb_build_object('primarySurface', …)` or
//      the path `{layout,primarySurface}`;
//   2. an object literal `layout: { … primarySurface: … }` (a settings or
//      layout write; the `layoutConfig` of a package definition is another
//      name and is not matched);
//   3. a call to a repository `setPrimarySurface(` (the retired writer) or a
//      method of that name defined with `async`;
//   4. the retired merge, `mergeWorkspacePrimarySurface`;
//   5. a `mergeSettings(` call whose arguments name `primarySurface`;
//   6. a layout object built in a VARIABLE: an assignment to a name that
//      contains `layout` (`resolvedLayout = {…}`, `settings.layout = {…}`,
//      `const nextLayout = {…}`) whose literal names `primarySurface` as a key
//      (`primarySurface: x`, a shorthand `primarySurface,`, or `["primarySurface"]`).
//      This is the shape the template install used to write it in.
//
// WHAT IT CANNOT SEE (measured, not implied): a layout object whose variable
// name has no `layout` in it, one built key by key (`l.primarySurface = x`), a
// key computed from a variable (`{...live, [key]: x}`), a layout whose literal
// and assignment are separated by a `;`, a write in a file outside the scanned roots (the
// pod-admin `app/` tree, scripts, migrations), and the tRPC procedure
// `workspaces.setPrimarySurface` (it is a door, not a writer: its behaviour
// is proven below the line by `workspace-start-page.pglite.test.ts`, which
// runs it on PGlite for a cell, a view, a website, both app kinds and null
// and asserts the key is absent every time).

const MIRROR_BACKEND = fileURLToPath(new URL("../../../..", import.meta.url));

function mirrorStripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const MIRROR_WRITES: Array<{ name: string; re: RegExp }> = [
  {
    name: "sql-key",
    re: /jsonb_build_object\(\s*['"]primarySurface['"]|\{\s*layout\s*,\s*primarySurface\s*\}/g,
  },
  {
    name: "layout-literal",
    re: /\blayout\s*:\s*\{[^{}]*\bprimarySurface\s*:/g,
  },
  {
    name: "repository-setter",
    re: /Repository\([^)]*\)\s*\.\s*setPrimarySurface\s*\(|\b\w*[rR]epo\w*\s*\.\s*setPrimarySurface\s*\(|\basync\s+setPrimarySurface\s*\(/g,
  },
  {
    name: "layout-variable",
    re: /\b\w*[lL]ayout\w*\s*=\s*\{[^;]*?(?:\bprimarySurface\b\s*[:,}]|\[\s*['"]primarySurface['"]\s*\])/g,
  },
  { name: "retired-merge", re: /\bmergeWorkspacePrimarySurface\b/g },
  {
    name: "merge-settings",
    re: /\bmergeSettings\s*\([^;]*?primarySurface/g,
  },
];

/** The writes of the mirror in one file's source (comments stripped). */
function mirrorWrites(source: string): string[] {
  const code = mirrorStripComments(source);
  const hits: string[] = [];
  for (const { name, re } of MIRROR_WRITES) {
    for (const m of code.matchAll(re))
      hits.push(`${name}: ${m[0].replace(/\s+/g, " ").slice(0, 80)}`);
  }
  return hits;
}

function* mirrorWalk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (
      name === "node_modules" ||
      name === "dist" ||
      name === "__tests__" ||
      name === "__tripwires__"
    )
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* mirrorWalk(full);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !name.includes(".test.")
    )
      yield full;
  }
}

/** Every `packages/<pkg>/src` and `apps/<app>/src`, from the listing. */
function mirrorRoots(): string[] {
  return ["packages", "apps"].flatMap((top) =>
    readdirSync(join(MIRROR_BACKEND, top))
      .map((p) => join(MIRROR_BACKEND, top, p, "src"))
      .filter((p) => existsSync(p))
  );
}

let mirrorScanned: ReturnType<typeof mirrorRunScan> | undefined;
const mirrorScan = () => (mirrorScanned ??= mirrorRunScan());
function mirrorRunScan() {
  const byFile = new Map<string, string[]>();
  const files: string[] = [];
  for (const root of mirrorRoots()) {
    for (const file of mirrorWalk(root)) {
      const rel = relative(MIRROR_BACKEND, file);
      files.push(rel);
      const hits = mirrorWrites(readFileSync(file, "utf8"));
      if (hits.length) byFile.set(rel, hits);
    }
  }
  return { byFile, files };
}

describe("settings.layout.primarySurface is never written", () => {
  it("self-check: each write shape is caught, and a reader or a package definition is not", () => {
    const caught = [
      "sql`jsonb_build_object('primarySurface', ${x}::jsonb)`",
      "sql`jsonb_set(s, '{layout,primarySurface}', v)`",
      "await ws.mergeSettings(id, { layout: { primarySurface: s } }, u)",
      "await mergeSettings(\n id,\n { layout: next, primarySurface: s },\n u)",
      "new WorkspaceRepository(db, ev).setPrimarySurface(id, s, u)",
      "await workspaceRepo.setPrimarySurface(id, s, u)",
      "async setPrimarySurface(id: string) {}",
      "import { mergeWorkspacePrimarySurface } from './x.js'",
      // The shape the template install wrote it in (a layout built in a variable).
      "resolvedLayout = {\n ...(resolvedLayout ?? {}),\n primarySurface: primarySurface!,\n };",
      "const nextLayout = { ...live, primarySurface };",
      "settings.layout = { sidebarItems, ['primarySurface']: s };",
    ];
    for (const src of caught) expect(mirrorWrites(src), src).not.toEqual([]);
    const clean = [
      "const s = settings.layout?.primarySurface;",
      "layoutConfig: { primarySurface: z.nullish() }",
      "workspacesRouter.createCaller(ctx).setPrimarySurface({ workspaceId })",
      "// layout: { primarySurface: x } is the retired mirror",
      "settings.layout.primarySurface == null",
      "const { primarySurface: _p, ...layoutRest } = layout;",
      "let resolvedLayout = settings.layout; const x = { primarySurface: 1 };",
    ];
    for (const src of clean) expect(mirrorWrites(src), src).toEqual([]);
  });

  it("non-vacuity: the scan walks the backend and sees the files that used to write it", () => {
    const { files } = mirrorScan();
    expect(files.length).toBeGreaterThan(1000);
    expect(files).toEqual(
      expect.arrayContaining([
        "packages/database/src/repositories/workspace-repository.ts",
        "packages/database/src/utils/reconcile-workspace-from-definition.ts",
        "packages/api/src/services/workspace-start-page.ts",
      ])
    );
  });

  it("no source writes the mirror", () => {
    const violations = [...mirrorScan().byFile].map(
      ([file, hits]) => `${file}: ${hits.join(" | ")}`
    );
    expect(violations).toEqual([]);
  });
});
