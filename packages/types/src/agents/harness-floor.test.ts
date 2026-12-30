/**
 * TRIPWIRE: the harness registry (`AGENT_HARNESSES`) is the FLOOR of what the
 * official agent templates say (founder decision 99fec634: launch facts live
 * in templates). Its source is the catalog's yaml as copied in
 * `../agent-template/official-agents.ts`; each row reads its label, launch and
 * reopen from there.
 *
 *  - the row set: one row per official template (`spec.harness`), no other;
 *  - `doors`: written in the registry (the control plane parses its source),
 *    equal to the template's where it states them;
 *  - `coding`: the catalog's `coding` tag, which the copy does not carry:
 *    pinned by name in {@link CODING};
 *  - `surface`, `cliTarget`: no template field; the registry's own.
 * The floor's `wake` and `run` are read from the official templates
 * themselves (`officialAgentTemplateOf`).
 *
 * WHAT IT DOES NOT SEE: whether `official-agents.ts` still equals the
 * catalog's yaml (a template added or changed after the copy). No test holds
 * that half, in this repo or in synap-app: the copy is re-made by hand when a
 * catalog agent yaml changes (`official-agents.ts`).
 */
import { describe, expect, it } from "vitest";
import { OFFICIAL_AGENT_TEMPLATES } from "../agent-template/official-agents.js";
import { AGENT_HARNESSES, writesCode, type AgentHarness } from "./harnesses.js";

/**
 * The official templates tagged `coding` in synap-app
 * `packages/workspace-templates/agents/*.agent.yaml` (read 30 Dec 2026). A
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
    "%s: label, launch, reopen and doors are the template's",
    (harness, t) => {
      const row = rows.find((r) => r.slug === harness)!;
      expect(row.label).toBe(t.name);
      expect(row.launch).toEqual(t.spec.launch);
      expect(
        row.reopen && {
          idPattern: row.reopen.idPattern.source,
          args: [...row.reopen.args],
        }
      ).toEqual(t.spec.reopen);
      if (t.spec.doors) expect([...row.doors]).toEqual(t.spec.doors);
    }
  );

  it("a floor reopen is a command: a pod without its catalog can still reopen", () => {
    const codex = rows.find((r) => r.slug === "codex")!;
    expect(codex.reopen?.command("0199a213-81c0-7800-8aa1-bbab2a035a53")).toBe(
      "codex resume 0199a213-81c0-7800-8aa1-bbab2a035a53"
    );
  });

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
});
