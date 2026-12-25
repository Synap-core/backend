/**
 * One way to set what an AI may do (founder, 19 Dec 2026: "one way for all
 * agents, base defaults, override by exception, no clicking every box").
 *
 * The founder opened "Change what Synap AI may do" and got the kind × Read /
 * Create / Update / Delete grid with "Adds … and 54 more": Your AI, Synap
 * AI's page and its connect step each opened `KeyPermissionsModal` directly,
 * and the Permissions banner wrote its own default. Now:
 *  - every screen that sets an AI's access draws `AgentAccessChooser`
 *    (the roles first: Normal pre-selected), never the grid;
 *  - an agent's access has ONE home, its page's May do (lane T6): no other
 *    screen mounts the chooser, the rest are doors there;
 *  - the grid (`KeyPermissionsModal`) is opened only as "By kind…", one
 *    step under a Change dialog or the chooser's Customise. The files that
 *    may open it are listed below with why; a new one fails here;
 *  - the one-tap connect writes the chooser's own default
 *    (`defaultConnectGrants`), never a second hand-written default;
 *  - the chooser offers ROLES (founder, 22 Dec 2026) in the one radio row,
 *    never a preset list of its own;
 *  - every OTHER screen that sets an AI's access (founder, 19 Dec: "one way
 *    for EVERY AI") draws the same presets through the one preset row
 *    (`access-preset-radio`: `PresetRadio` / `PresetChip`), offering only
 *    what it can store: device approval (one chip per agent row,
 *    `devicePicks`), OAuth consent (`AppPresetRow`), an access request's
 *    "Allow less" (`allowLessPresets`) and the New key page's agent card
 *    (`AgentPresetsLine`). No screen spells a preset's name itself.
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
  // Synap AI's page, May do: Change.
  "app/_lib/access/synap-ai-access.tsx",
  // Synap AI's page, May do, before it is connected (`SynapAiConnect`).
  "app/_lib/object/views/agent-tabs.tsx",
  // Every other agent's page, May do: Change (saved as its one limit).
  "app/_lib/access/agent-access.tsx",
];

/**
 * The screens that draw the one preset row (`access-preset-radio`), with the
 * rule that says what each can store. The chooser draws it as its role list.
 */
const PRESET_ROW = "app/_lib/access/access-preset-radio.tsx";
const PRESET_SCREENS: Record<string, RegExp> = {
  // The chooser itself: its roles (never Full access) are the radio row.
  [CHOOSER]: /aiRoles\([\s\S]*<PresetRadio\b/,
  // Device approval: one chip per agent row, only presets it can store.
  "app/device/DeviceViews.tsx": /devicePicks\(/,
  // OAuth consent: What it asks for (never Read & suggest for an app).
  "app/oauth/consent/ConsentForm.tsx": /appPickOf\(/,
  // An access request's "Allow less": presets as area levels.
  "app/_lib/access/access-editor.tsx": /<PresetRadio\b/,
  // The New key page's agent card: what an agent starts on.
  "app/(admin)/keys/_lib/key-sections.tsx": /<AgentPresetsLine\b/,
};

/**
 * Who may open the grid, and why: always as "By kind…", one step under a
 * dialog that leads with something else.
 */
const GRID_OPENERS: Record<string, string> = {
  [CHOOSER]: "Customise › By kind… (the AI's key)",
  "app/(admin)/keys/_lib/key-drawer.tsx":
    "a person's own key: AccessEditor's By kind… (an agent's key is read-only here)",
  "app/(admin)/devices/_lib/computer-access-section.tsx":
    "a computer's own key: AccessEditor's By kind… (the Change dialog leads with areas)",
};

const IMPORTS_GRID = /from\s+["'][^"']*\/key-permissions-modal["']/;
const IMPORTS_CHOOSER = /from\s+["'][^"']*\/agent-access-chooser["']/;
const IMPORTS_PRESET_ROW = /from\s+["'][^"']*\/access-preset-radio["']/;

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
/** A file's code without its comments (a comment may name a preset). */
const code = (f: string) =>
  read(f)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("one way to set what an AI may do", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));

  it("scans the whole app, and every listed file exists (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
    for (const f of [
      CHOOSER,
      GRID,
      PRESET_ROW,
      ...AI_ACCESS_SCREENS,
      ...Object.keys(GRID_OPENERS),
      ...Object.keys(PRESET_SCREENS),
    ])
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

  it("no other screen mounts the chooser: an agent's access has one home", () => {
    expect(files.filter((f) => IMPORTS_CHOOSER.test(read(f))).sort()).toEqual(
      [...AI_ACCESS_SCREENS].sort()
    );
  });

  it("the grid is opened only one step under a dialog, from the listed files", () => {
    // No stale row: a file that stopped opening it leaves the list.
    expect(
      Object.keys(GRID_OPENERS).filter((f) => !IMPORTS_GRID.test(read(f)))
    ).toEqual([]);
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

  it("every other screen that sets an AI's access draws the one preset row, with what it can store", () => {
    const wrong = Object.entries(PRESET_SCREENS).filter(
      ([f, rule]) =>
        !(f === CHOOSER || IMPORTS_PRESET_ROW.test(read(f))) ||
        !rule.test(read(f))
    );
    expect(wrong.map(([f]) => f)).toEqual([]);
  });

  it("every agent's page, not only Synap AI's, opens the chooser", () => {
    const page = read("app/_lib/object/views/agent-object.tsx");
    expect(page).toMatch(/<AgentAccess\b/);
    expect(page).not.toMatch(/<AccessPanel\b/);
    // May do's main action is the role (founder, 22 Dec 2026).
    for (const f of [
      "app/_lib/access/agent-access.tsx",
      "app/_lib/access/synap-ai-access.tsx",
    ])
      expect(code(f), f).toMatch(/"access\.panel\.changeRole"/);
    expect(read("app/_lib/access/agent-access.tsx")).toMatch(
      /<AgentAccessChooser\b[\s\S]*agentUserId=\{agentUserId\}/
    );
  });

  it("an access request's Allow less leads with the presets it can store", () => {
    expect(read("app/access/requests/[id]/AccessRequestReview.tsx")).toMatch(
      /presets=\{allowLessPresets\([\s\S]*?app:/
    );
  });

  it("no screen spells a preset's name: they come from the chooser's catalog", () => {
    const spelled = files.filter(
      (f) =>
        /\.tsx$/.test(f) && /["'`>]\s*Read & suggest\s*["'`<]/.test(code(f))
    );
    expect(spelled).toEqual([]);
  });

  it("every agent's grant is written through the one agent door (#2226), Synap AI included", () => {
    // Only the writer (with its older-pod fallback) and a person's own key
    // editor may write a key's grant directly.
    const KEY_WRITERS = new Set([
      "app/_lib/access/use-agent-grants.ts",
      "app/(admin)/keys/_lib/key-permissions-modal.tsx",
      "app/_lib/presence/use-sensitive-actions.ts",
    ]);
    const strays = files.filter(
      (f) =>
        !KEY_WRITERS.has(f) &&
        /useSetKeyGrants\b|apiKeys\.setGrants\.useMutation/.test(code(f))
    );
    expect(strays).toEqual([]);
    const writer = code("app/_lib/access/use-agent-grants.ts");
    expect(writer).toMatch(/holder:\s*\{\s*kind:\s*"agent"/);
    expect(writer).toMatch(/kind:\s*"grants"/);
    expect(writer).toMatch(/kind:\s*"role"/);
    // The chooser sends a role by id: it never builds or writes a grant.
    expect(code(CHOOSER)).toMatch(/\.saveRole\(/);
    expect(code(CHOOSER)).not.toMatch(/permissions:|\.save\(\{/);
    for (const f of [
      CHOOSER,
      "app/(admin)/permissions/_lib/synap-ai-banner.tsx",
    ])
      expect(code(f), f).toMatch(/useAgentGrants\(\)/);
  });

  it("the inline connect reads what the key holds, never an assumed empty grant", () => {
    expect(code("app/_lib/object/views/agent-tabs.tsx")).not.toMatch(
      /grants=\{\[\]\}/
    );
  });

  it("an app is never offered Read & suggest (an app cannot suggest): What it asks for plus Customise", () => {
    expect(code("app/oauth/consent/ConsentForm.tsx")).not.toMatch(
      /read-suggest/
    );
  });
});
