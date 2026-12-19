/**
 * One way to set what an AI may do (founder, 19 Dec 2026: "one way for all
 * agents, base defaults, override by exception, no clicking every box").
 *
 * The founder opened "Change what Synap AI may do" and got the kind × Read /
 * Create / Update / Delete grid with "Adds … and 54 more": Your AI, Synap
 * AI's page and its connect step each opened `KeyPermissionsModal` directly,
 * and the Permissions banner wrote its own default. Now:
 *  - every screen that sets an AI's access draws `AgentAccessChooser`
 *    (presets first: Normal pre-selected), never the grid;
 *  - the grid (`KeyPermissionsModal`) is opened only as "By kind…", one
 *    step under a Change dialog or the chooser's Customise. The files that
 *    may open it are listed below with why; a new one fails here;
 *  - the one-tap connect writes the chooser's own default
 *    (`defaultConnectGrants`), never a second hand-written default.
 *
 * The scanned set is DERIVED (every non-test source file of the app), so a
 * new importer of the grid joins the scan by existing. It reads source.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);

const CHOOSER = "app/_lib/access/agent-access-chooser.tsx";
const GRID = "app/(admin)/keys/_lib/key-permissions-modal.tsx";

/** The screens that set an AI's access: each draws the one chooser. */
const AI_ACCESS_SCREENS = [
  // Intelligence › Your AI: "Choose what it may do".
  "app/(admin)/intelligence/_lib/your-ai-tab.tsx",
  // Synap AI's page, May do: Change.
  "app/_lib/access/synap-ai-access.tsx",
  // Synap AI's page, May do, before it is connected (`SynapAiConnect`).
  "app/_lib/object/views/agent-tabs.tsx",
  // Permissions' banner: Customise.
  "app/(admin)/permissions/_lib/synap-ai-banner.tsx",
];

/**
 * Who may open the grid, and why: always as "By kind…", one step under a
 * dialog that leads with something else.
 */
const GRID_OPENERS: Record<string, string> = {
  [CHOOSER]: "Customise › By kind… (the AI's key)",
  "app/(admin)/keys/_lib/key-drawer.tsx":
    "a person's key: AccessEditor's By kind… (the Change dialog leads with areas)",
  "app/(admin)/devices/_lib/computer-access-section.tsx":
    "a computer's own key: AccessEditor's By kind… (the Change dialog leads with areas)",
};

const IMPORTS_GRID = /from\s+["'][^"']*\/key-permissions-modal["']/;
const IMPORTS_CHOOSER = /from\s+["'][^"']*\/agent-access-chooser["']/;

function sourceFiles(dir: string = APP_ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name))
        out.push(...sourceFiles(join(dir, entry.name)));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const read = (f: string) => readFileSync(join(APP_ROOT, f), "utf8");

describe("one way to set what an AI may do", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));

  it("scans the whole app, and every listed file exists (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
    for (const f of [CHOOSER, GRID, ...AI_ACCESS_SCREENS, ...Object.keys(GRID_OPENERS)])
      expect(files, f).toContain(f);
  });

  it("can still see an import of the grid where one lives", () => {
    expect(IMPORTS_GRID.test(read(CHOOSER))).toBe(true);
  });

  it("every screen that sets an AI's access draws the one chooser, never the grid", () => {
    const wrong = AI_ACCESS_SCREENS.filter(
      (f) => !IMPORTS_CHOOSER.test(read(f)) || IMPORTS_GRID.test(read(f))
    );
    expect(wrong).toEqual([]);
  });

  it("the grid is opened only one step under a dialog, from the listed files", () => {
    const strays = files.filter(
      (f) => f !== GRID && !(f in GRID_OPENERS) && IMPORTS_GRID.test(read(f))
    );
    expect(strays).toEqual([]);
  });

  it("the one-tap connect writes the chooser's default, never its own", () => {
    const banner = read("app/(admin)/permissions/_lib/synap-ai-banner.tsx");
    expect(banner).toMatch(/defaultConnectGrants\(\)/);
    expect(banner).not.toMatch(/aiDefaultCapabilities\(/);
  });
});
