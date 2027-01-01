/**
 * Render-time door naming over the REAL escalation-ladder / read-before-write
 * skill files (the ones the XP report hit) and the REAL generated door table.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  renderSkillForDoor,
  resolveTaughtToolToken,
  skillDoorFor,
} from "./door-tool-render.js";

const SKILLS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../skills"
);
const ladder = readFileSync(
  resolve(SKILLS, "synap/escalation-ladder.md"),
  "utf8"
);
const readBeforeWrite = readFileSync(
  resolve(SKILLS, "synap-schema/read-before-write.md"),
  "utf8"
);

describe("resolveTaughtToolToken", () => {
  it("resolves pod names, bare stems and IS aliases through the one alias map", () => {
    expect(resolveTaughtToolToken("synap_define_kind")).toBe(
      "synap_define_kind"
    );
    expect(resolveTaughtToolToken("define_kind")).toBe("synap_define_kind");
    expect(resolveTaughtToolToken("search_unified")).toBe("synap_ask");
    expect(resolveTaughtToolToken("generate_widget")).toBe("synap_create_cell");
    expect(resolveTaughtToolToken("list_entities")).toBe("synap_get_entities");
    expect(resolveTaughtToolToken("depends_on")).toBeNull();
    expect(resolveTaughtToolToken("create_property_def")).toBeNull();
  });
});

describe("renderSkillForDoor", () => {
  it("claude.ai connector: pod__ names", () => {
    const out = renderSkillForDoor(ladder, "cp-connector");
    expect(out).toContain("`pod__define_role`");
    expect(out).toContain("`pod__create_workspace`");
    expect(out).not.toMatch(/`(define_role|define_kind|create_workspace)`/);
    // create_view reached the claude.ai connector (pod__create_view, 711e754c5).
    expect(out).toContain("`pod__create_view`");
    expect(out).toContain("**Door note (claude.ai Synap connector):**");
    expect(out).toMatch(/- `discover_tools` — in-app assistant only/);
  });

  it("pod MCP: bare stems gain the synap_ prefix", () => {
    const out = renderSkillForDoor(ladder, "pod-mcp");
    expect(out).toContain("`synap_define_role`");
    expect(out).toContain("`synap_promote_session_to_playbook`");
    expect(out).not.toMatch(/- `synap_/); // every pod tool is on pod MCP
  });

  it("IS-only tokens get a note whose own advice is rendered for the door", () => {
    const out = renderSkillForDoor(readBeforeWrite, "cp-connector");
    expect(out).toContain("`create_property_def†`");
    expect(out).toMatch(
      /- `create_property_def` — in-app assistant only; from an agent door add the field through pod__define_kind/
    );
  });

  it("an old name (an alias) reads as its tool on the pod door, frozen on the connector", () => {
    const src = "List them with `synap_list_widgets`, or `list_widgets`.";
    expect(renderSkillForDoor(src, "pod-mcp")).toBe(
      "List them with `synap_list_cells`, or `synap_list_cells`."
    );
    expect(renderSkillForDoor(src, "cp-connector")).toBe(
      "List them with `pod__list_widgets`, or `pod__list_widgets`."
    );
  });

  it("an old name a sentence explains stays as written on the pod door", () => {
    const src =
      "Use the new one (`synap_list_widgets` is the old name of `synap_list_cells`). Then `synap_list_widgets`.";
    expect(renderSkillForDoor(src, "pod-mcp")).toBe(
      "Use the new one (`synap_list_widgets` is the old name of `synap_list_cells`). Then `synap_list_cells`."
    );
    // The connector lists the old name too, under its own spelling.
    expect(renderSkillForDoor(src, "cp-connector")).toContain(
      "`pod__list_widgets` is the old name of `pod__list_cells`"
    );
  });

  it("a cell's own write is not the tool of that name, in a sentence about a cell", () => {
    const src = [
      "A cell's `run_playbook` is a governed door.",
      'The bridge takes `SynapWidget.mutate("update_entity", …)` or `create_relation`.',
      "An agent sends `update_entity`; the cell's `synap_update_entity` is no write.",
    ].join("\n\n");
    expect(renderSkillForDoor(src, "cp-connector")).toBe(
      [
        "A cell's `run_playbook` is a governed door.",
        'The bridge takes `SynapWidget.mutate("update_entity", …)` or `create_relation`.',
        "An agent sends `update_entity`; the cell's `pod__update_entity` is no write.",
      ].join("\n\n")
    );
    expect(
      renderSkillForDoor("Move it with `update_entity`.", "cp-connector")
    ).toBe("Move it with `pod__update_entity`.");
  });

  it("code to copy is served as written; a tool call shown as text is not", () => {
    const src = [
      "Call `create_entity`:",
      "",
      "   ```js",
      '   await SynapWidget.mutate("create_entity", {}); // not create_entity',
      "   ```",
      "",
      "```json",
      '{ "op": "update_entity", "url": "https://x.test/attach_facet" }',
      "// then attach_facet { … }",
      "```",
      "",
      "````md",
      "```js",
      "create_entity {}",
      "```",
      "````",
      "",
      "```",
      "create_entity { profileSlug }",
      "```",
      "Then `attach_facet`.",
    ].join("\n");
    expect(renderSkillForDoor(src, "pod-mcp")).toBe(
      src
        .replace("Call `create_entity`", "Call `synap_create_entity`")
        .replace("then attach_facet", "then synap_attach_facet")
        .replace("\ncreate_entity {}", "\nsynap_create_entity {}")
        .replace("\ncreate_entity { p", "\nsynap_create_entity { p")
        .replace("Then `attach_facet`", "Then `synap_attach_facet`")
    );
  });

  it("leaves non-tool snake_case untouched and adds nothing when nothing is missing", () => {
    const src =
      "Link with `depends_on`; the table `synap_packages`; then `synap_ask`.";
    expect(renderSkillForDoor(src, "cp-connector")).toBe(
      "Link with `depends_on`; the table `synap_packages`; then `pod__ask`."
    );
  });
});

describe("skillDoorFor", () => {
  it("derives the /mcp door from the agentType: only the CP connector renames", () => {
    expect(skillDoorFor("claude-web")).toBe("cp-connector");
    expect(skillDoorFor("claude-web-direct")).toBe("pod-mcp");
    expect(skillDoorFor("raycast")).toBe("pod-mcp");
    expect(skillDoorFor(null)).toBe("pod-mcp");
  });
});
