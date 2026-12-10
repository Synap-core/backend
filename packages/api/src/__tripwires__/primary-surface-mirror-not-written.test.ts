/**
 * TRIPWIRE — nothing writes `settings.layout.primarySurface` any more.
 *
 * THE DEFECT THIS PINS (lane H3 follow-up, founder 9 Dec 2026): a space's
 * Home used to live in TWO stores, the surface attached in its `detail` slot
 * and a mirror in the workspace settings (`layout.primarySurface`). The mirror
 * is dropped: the Home is ONE store (`services/surfaces/scope-home.ts`), a
 * website or an app is a link document attached there
 * (`services/surfaces/home-link.ts`), and the desktop app reads the `home`
 * row of `surfaces.forObject`. A writer that comes back splits the Home in two
 * again, and the picker/desktop would show a start page the person replaced.
 * A template still DECLARES a start page; it is read from the package
 * (`services/workspace-declared-home.ts`), never copied into the settings.
 *
 * WHAT IT SCANS: every non-test `.ts` under every `packages/<pkg>/src` and
 * `apps/<app>/src`, DERIVED from the directory listing (a new package or app
 * joins by existing; tests, `__tests__`, `__tripwires__` and `.d.ts` are left
 * out), comments stripped. A violation is, in code:
 *   1. SQL that builds the key: `jsonb_build_object('primarySurface', …)` or
 *      the path `{layout,primarySurface}`;
 *   2. an object literal `layout: { … primarySurface: … }` (a settings or
 *      layout write; the `layoutConfig` of a package definition is another
 *      name and is not matched);
 *   3. a call to a repository `setPrimarySurface(` (the retired writer) or a
 *      method of that name defined with `async`;
 *   4. the retired merge, `mergeWorkspacePrimarySurface`;
 *   5. a `mergeSettings(` call whose arguments name `primarySurface`;
 *   6. a layout object built in a VARIABLE: an assignment to a name that
 *      contains `layout` (`resolvedLayout = {…}`, `settings.layout = {…}`,
 *      `const nextLayout = {…}`) whose literal names `primarySurface` as a key
 *      (`primarySurface: x`, a shorthand `primarySurface,`, or `["primarySurface"]`).
 *      This is the shape the template install used to write it in.
 *
 * WHAT IT CANNOT SEE (measured, not implied): a layout object whose variable
 * name has no `layout` in it, one built key by key (`l.primarySurface = x`), a
 * key computed from a variable (`{...live, [key]: x}`), a layout whose literal
 * and assignment are separated by a `;`, a write in a file outside the scanned roots (the
 * pod-admin `app/` tree, scripts, migrations), and the tRPC procedure
 * `workspaces.setPrimarySurface` (it is a door, not a writer: its behaviour
 * is proven below the line by `workspace-start-page.pglite.test.ts`, which
 * runs it on PGlite for a cell, a view, a website, both app kinds and null
 * and asserts the key is absent every time).
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const BACKEND = fileURLToPath(new URL("../../../..", import.meta.url));

export function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const WRITES: Array<{ name: string; re: RegExp }> = [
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
export function mirrorWrites(source: string): string[] {
  const code = stripComments(source);
  const hits: string[] = [];
  for (const { name, re } of WRITES) {
    for (const m of code.matchAll(re))
      hits.push(`${name}: ${m[0].replace(/\s+/g, " ").slice(0, 80)}`);
  }
  return hits;
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (
      name === "node_modules" ||
      name === "dist" ||
      name === "__tests__" ||
      name === "__tripwires__"
    )
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !name.includes(".test.")
    )
      yield full;
  }
}

/** Every `packages/<pkg>/src` and `apps/<app>/src`, from the listing. */
function roots(): string[] {
  return ["packages", "apps"].flatMap((top) =>
    readdirSync(join(BACKEND, top))
      .map((p) => join(BACKEND, top, p, "src"))
      .filter((p) => existsSync(p))
  );
}

let scanned: ReturnType<typeof runScan> | undefined;
const scan = () => (scanned ??= runScan());
function runScan() {
  const byFile = new Map<string, string[]>();
  const files: string[] = [];
  for (const root of roots()) {
    for (const file of walk(root)) {
      const rel = relative(BACKEND, file);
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
    const { files } = scan();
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
    const violations = [...scan().byFile].map(
      ([file, hits]) => `${file}: ${hits.join(" | ")}`
    );
    expect(violations).toEqual([]);
  });
});
