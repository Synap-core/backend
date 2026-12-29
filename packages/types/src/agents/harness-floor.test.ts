/**
 * TRIPWIRE: the harness registry (`AGENT_HARNESSES`) is the FLOOR of what the
 * official agent templates say (founder decision 99fec634: launch facts live
 * in templates). Its source is the catalog's yaml as copied in
 * `../agent-template/official-agents.ts`.
 *
 * Which field comes from where:
 *  - the row set: one row per official template (`spec.harness`), no other;
 *  - `label`: the template's `meta.name`, always;
 *  - `launch`, `reopen`, `doors`: the template's `spec` where it has them;
 *    where it does not yet, the value this registry always held, listed by
 *    name in {@link NOT_IN_THE_CATALOG_YET} (the exact list the catalog lane
 *    adds to the yaml; this test fails when the yaml gains one, so the list
 *    shrinks with it);
 *  - `coding`: the catalog's `coding` tag, which the copy does not carry:
 *    pinned by name in {@link CODING};
 *  - `surface`, `cliTarget`: no template field; the registry's own.
 * The floor's `wake` and `run` are read from the official templates
 * themselves (`officialAgentTemplateOf`), so they have no copy to pin.
 *
 * WHAT IT DOES NOT SEE: whether `official-agents.ts` still equals the
 * catalog's yaml (a template added or changed after the copy). No test holds
 * that half, in this repo or in synap-app: the copy is re-made by hand when a
 * catalog agent yaml changes (`official-agents.ts`).
 */
import { describe, expect, it } from "vitest";
import { OFFICIAL_AGENT_TEMPLATES } from "../agent-template/official-agents.js";
import { AGENT_HARNESSES, writesCode, type AgentHarness } from "./harnesses.js";

const FIELDS = ["launch", "reopen", "doors"] as const;
type Field = (typeof FIELDS)[number];

/** `<harness>.<field>` the official yaml do not carry yet. */
const NOT_IN_THE_CATALOG_YET = [
  "claude-code.launch",
  "claude-code.reopen",
  "codex.launch",
  ...[
    "antigravity",
    "chatgpt",
    "claude-code",
    "claude-desktop",
    "codex",
    "cursor",
    "discord",
    "generic",
    "goose",
    "grok",
    "hermes",
    "opencode",
    "openwebui",
    "proton",
    "raycast",
    "vscode",
    "windsurf",
    "zed",
  ].map((h) => `${h}.doors`),
].sort();

/**
 * The official templates tagged `coding` in synap-app
 * `packages/workspace-templates/agents/*.agent.yaml` (read 26 Dec 2026). A
 * rule kept for coding agents reaches these, and misses every other known one.
 */
const CODING = [
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "vscode",
  "windsurf",
  "zed",
];

/** A floor row's field as template data (a reopen's pattern as its string). */
function floorValue(row: AgentHarness, field: Field): unknown {
  if (field === "reopen") {
    return row.reopen
      ? { idPattern: row.reopen.idPattern.source, args: [...row.reopen.args] }
      : undefined;
  }
  const v = row[field];
  return Array.isArray(v) ? [...v] : v;
}

const rows: readonly AgentHarness[] = AGENT_HARNESSES;

describe("the harness floor is what the official templates say", () => {
  it("reads both lists (non-vacuity)", () => {
    expect(OFFICIAL_AGENT_TEMPLATES.length).toBeGreaterThanOrEqual(17);
    expect(rows.length).toBeGreaterThanOrEqual(17);
  });

  it("one row per official template, no other", () => {
    expect(rows.map((r) => r.slug).sort()).toEqual(
      OFFICIAL_AGENT_TEMPLATES.map((t) => t.spec.harness).sort()
    );
  });

  it.each(OFFICIAL_AGENT_TEMPLATES.map((t) => [t.spec.harness, t] as const))(
    "%s: its label is the template's name; launch, reopen and doors are the template's where it has them",
    (harness, t) => {
      const row = rows.find((r) => r.slug === harness)!;
      expect(row.label).toBe(t.name);
      for (const field of FIELDS) {
        const fromYaml = (t.spec as Record<string, unknown>)[field];
        if (fromYaml === undefined) continue;
        expect(floorValue(row, field), `${harness}.${field}`).toEqual(fromYaml);
      }
    }
  );

  it("the programs that write code are the catalog's, by name", () => {
    expect(
      rows
        .filter((r) => r.coding)
        .map((r) => r.slug)
        .sort()
    ).toEqual(CODING);
  });

  it("writesCode: yes, no, or cannot tell; a template's alias counts", () => {
    expect(writesCode("codex")).toBe(true);
    expect(writesCode("hermes")).toBe(false);
    for (const unknown of ["generic", "claude-web-direct", "my-bot", null])
      expect(writesCode(unknown), String(unknown)).toBeNull();
    const installed = [
      { slug: "cc", name: "CC", harness: "claude-code", aliases: ["cc-work"] },
      { slug: "h", name: "H", harness: "hermes", aliases: ["my-hermes"] },
      { slug: "new", name: "New", harness: "brand-new" },
    ];
    expect(writesCode("cc-work", installed)).toBe(true);
    expect(writesCode("my-hermes", installed)).toBe(false);
    expect(writesCode("brand-new", installed)).toBeNull();
  });

  it("every field the yaml lack is listed, and only those", () => {
    const missing = OFFICIAL_AGENT_TEMPLATES.flatMap((t) => {
      const row = rows.find((r) => r.slug === t.spec.harness)!;
      return FIELDS.filter(
        (f) =>
          (t.spec as Record<string, unknown>)[f] === undefined &&
          floorValue(row, f) !== undefined
      ).map((f) => `${t.spec.harness}.${f}`);
    }).sort();
    expect(missing).toEqual(NOT_IN_THE_CATALOG_YET);
  });
});
