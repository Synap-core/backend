/**
 * TRIPWIRE — every tool a skill teaches resolves to a door, or is classified.
 *
 * Skills are served to agents on two doors (pod MCP, claude.ai connector). A
 * token that names no pod tool renders verbatim on both of them — the agent
 * reads "call frob_widget" and dead-ends. So every taught token must either
 * resolve to a pod MCP tool (and from there to each door's name, via
 * `toolNameOnDoor`) or be deliberately classified in `door-tool-render.ts` as
 * IS-only (with the note it renders) or not-a-door-tool (with what it really is).
 *
 * THE SET IS DERIVED: every `*.md` under `synap-backend/skills/` (README.md
 * excluded — a packaging file, not served), every backtick span, every
 * snake_case/`synap_*` identifier in it that is TOOL-SHAPED:
 *   - `synap_*`, or
 *   - a call form (`name(`), or
 *   - a tool verb prefix (`create_`, `list_`, `get_`, …), or
 *   - already resolvable / already classified.
 *
 * WHAT IT CANNOT SEE (measured by construction, stated honestly):
 *   - a tool named OUTSIDE backticks in prose;
 *   - a bare, backticked, parenthesis-free token with no verb prefix that resolves
 *     nowhere (`widget_frobber`) — indistinguishable from a relation type like
 *     `depends_on`, which this scan must not flag;
 *   - dotted builtin verb ids (`market.search`) — those run through run_capability,
 *     which every door has.
 *
 * CODE EXAMPLES come out of each door as written (31 Dec 2026: the connector
 * served `mutate("pod__update_entity")`, and four cells copied it). Every fenced
 * block of every skill is rendered for both doors and compared. Only two things
 * may change: a tool named in a json line's `//` comment, or in a block with no
 * label, and there only into a name that door has. A block with no label that
 * holds program code and would change fails: label it.
 *
 * SECOND GUARD, same kind (skill vs code): the frame read ops agents read are
 * the ops the code answers (control-plane ticket 94f799a1). Agents building
 * HTML pages believed the page bridge had no read for relations and baked
 * stale edges into their pages: `graph.of` had been in `CELL_BRIDGE_READ_OPS`
 * since frame contract 4, but the skills listed the ops by hand. The list is
 * now a GENERATED block (scripts/docs/skill-blocks.mjs, written by
 * `pnpm docs:reference`, whose `--check` is the CI check "Reference docs are
 * current"). Checked here without building the API:
 *   - each file the block is written to carries it, and its text is what the
 *     table renders now (every op, every param, table order, and
 *     `CELL_BRIDGE_CONTRACT_VERSION`): an op added without regenerating, or a
 *     block removed or edited by hand, fails;
 *   - those files are the ones agents load: the topic is assembled into the
 *     surfaces package (`_order.txt`), the package is baseline
 *     (`skills/manifest.json`) and the topic is seeded on every pod
 *     (`_teaching.json` `delivery.autoSeed`), served as
 *     system/surfaces/cell-authoring.
 * It cannot see prose elsewhere that names an op by hand (the intent and work
 * read tables of the same topic, other topics), a pod copy a person edited on
 * the pod, or the live room's `document.room` op, declared outside
 * `CELL_BRIDGE_READ_OPS`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_CONTRACT_VERSION,
  CELL_BRIDGE_READ_OPS,
} from "@synap-core/types/cell-bridge";

import {
  FRAME_READ_OPS_BLOCK,
  locateBlock,
  renderFrameReadOps,
} from "../../../../scripts/docs/skill-blocks.mjs";
import { toolNameOnDoor } from "../routers/mcp/define-tool.js";
import {
  IS_ONLY_TOOL_TOKENS,
  NOT_A_DOOR_TOOL_TOKENS,
  renderSkillForDoor,
  resolveTaughtToolToken,
} from "../services/capability-briefs/door-tool-render.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = resolve(HERE, "../../../../skills");
const MANIFEST = resolve(HERE, "../routers/mcp/tools/mcp-tools.manifest.json");

const VERB_PREFIX =
  /^(create|list|get|update|define|promote|run|set|start|load|attach|detach|search|remember|resolve|link|propose|place|record|consolidate|discover|focus|market|generate|trigger|complete|revert|rerun|store|post|send|declare|match|reject|revise)_/;
const TOKEN_RE =
  /\b(synap_[a-z0-9_]+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b(\s*\()?/g;

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return markdownFiles(p);
    return name.endsWith(".md") && name !== "README.md" ? [p] : [];
  });
}

/** token → every skill file (relative) that teaches it. */
function scanTaughtTokens(): {
  files: string[];
  taught: Map<string, string[]>;
} {
  const files = markdownFiles(SKILLS_DIR);
  const taught = new Map<string, string[]>();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const span of text.matchAll(/`([^`\n]+)`/g)) {
      for (const m of span[1]!.matchAll(TOKEN_RE)) {
        const token = m[1]!;
        const toolShaped =
          token.startsWith("synap_") ||
          Boolean(m[2]) ||
          VERB_PREFIX.test(token) ||
          resolveTaughtToolToken(token) !== null ||
          token in IS_ONLY_TOOL_TOKENS ||
          token in NOT_A_DOOR_TOOL_TOKENS;
        if (!toolShaped) continue;
        const rel = relative(SKILLS_DIR, file);
        const seen = taught.get(token) ?? [];
        if (!seen.includes(rel)) taught.set(token, [...seen, rel]);
      }
    }
  }
  return { files, taught };
}

describe("tripwire: taught tool tokens resolve to a door", () => {
  const { files, taught } = scanTaughtTokens();

  it("the scan is not vacuous and can still see known tokens", () => {
    expect(files.length).toBeGreaterThanOrEqual(60);
    expect(taught.size).toBeGreaterThanOrEqual(30);
    // Literal self-check: one of each spelling the resolver handles.
    expect(taught.get("synap_capture")).toContain("synap/capture.md"); // pod name
    expect(taught.get("define_role")).toContain("synap/escalation-ladder.md"); // bare stem
    expect(taught.get("search_unified")).toContain("synap/reading.md"); // IS alias
    expect(taught.get("create_property_def")).toContain(
      "synap-schema/read-before-write.md"
    ); // IS-only
  });

  it("every taught token resolves to a pod tool or is classified", () => {
    const unclassified = [...taught]
      .filter(
        ([t]) =>
          resolveTaughtToolToken(t) === null &&
          !(t in IS_ONLY_TOOL_TOKENS) &&
          !(t in NOT_A_DOOR_TOOL_TOKENS)
      )
      .map(([t, files]) => `${t} (${files.join(", ")})`);
    expect(
      unclassified,
      "A skill teaches a tool no door has. Fix the skill text, add the key to that tool's `teaches` (its defineTool), or classify it in door-tool-render.ts."
    ).toEqual([]);
  });

  it("classifications are live and never contradict the resolver", () => {
    for (const [token, reason] of Object.entries({
      ...IS_ONLY_TOOL_TOKENS,
      ...NOT_A_DOOR_TOOL_TOKENS,
    })) {
      expect(reason.length, token).toBeGreaterThan(10);
      expect(
        taught.has(token),
        `${token} is classified but no skill teaches it — drop the entry`
      ).toBe(true);
      expect(
        resolveTaughtToolToken(token),
        `${token} now resolves to a pod tool — drop the classification`
      ).toBeNull();
    }
  });

  it("each resolved token is named on the pod door, and the connector names most tools", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as {
      tools: Array<{ name: string }>;
    };
    const named = manifest.tools.filter((t) =>
      toolNameOnDoor(t.name, "cp-connector")
    );
    expect(named.length).toBeGreaterThanOrEqual(30);
    for (const [token] of taught) {
      const pod = resolveTaughtToolToken(token);
      if (pod) expect(toolNameOnDoor(pod, "pod-mcp"), token).toBe(pod);
    }
  });
});

/** Every line inside a fenced block: its number, its text, the block's label. */
function codeLines(text: string): Array<{ at: number; label: string }> {
  const out: Array<{ at: number; label: string }> = [];
  let open: { fence: string; label: string } | null = null;
  text.split("\n").forEach((line, at) => {
    const m = /^\s*(?:> *)*(?:[-*+] +)?(`{3,}|~{3,}) *([^\s`]*)[^`]*$/.exec(
      line
    );
    if (!open) {
      if (m) open = { fence: m[1]!, label: m[2]!.toLowerCase() };
    } else if (m && m[1]!.startsWith(open.fence) && !m[2]) open = null;
    else out.push({ at, label: open.label });
  });
  return out;
}

const LOOKS_LIKE_CODE =
  /=>|\bmutate\(|\b(?:const|let|await|import|function|return|SELECT)\b/;

describe("tripwire: a code example is served as written", () => {
  const doors = ["pod-mcp", "cp-connector"] as const;
  const skills = markdownFiles(SKILLS_DIR).map((file) => {
    const source = readFileSync(file, "utf8");
    return {
      rel: relative(SKILLS_DIR, file),
      source: source.split("\n"),
      code: codeLines(source),
      served: doors.map((door) => ({
        door,
        lines: renderSkillForDoor(source, door).split("\n"),
      })),
    };
  });

  it("non-vacuity: it sees many examples, the cell writes among them", () => {
    expect(skills.reduce((n, s) => n + s.code.length, 0)).toBeGreaterThan(1000);
    const cells = skills.find((s) => s.rel === "surfaces/cell-authoring.md")!;
    expect(
      cells.code.some(
        ({ at, label }) =>
          label === "js" && cells.source[at]!.includes('mutate("update_entity"')
      )
    ).toBe(true);
  });

  it("no program line changes, and a comment or a text block only names tools", () => {
    const wrong: string[] = [];
    for (const { rel, source, code, served } of skills) {
      for (const { door, lines } of served) {
        for (const { at, label } of code) {
          const before = source[at]!;
          const after = lines[at]!;
          if (before === after) continue;
          const isJson = label === "json" || label === "jsonc";
          const kept = isJson
            ? before.slice(0, before.search(/(^|\s)\/\//))
            : "";
          const allowed = isJson
            ? /(^|\s)\/\//.test(before) && after.startsWith(kept)
            : label === "" && !LOOKS_LIKE_CODE.test(before);
          if (!allowed) wrong.push(`${door} ${rel}:${at + 1} ${after.trim()}`);
        }
      }
    }
    expect(
      wrong,
      "A door changes a code example. Label the block with its language, or name the tool outside it."
    ).toEqual([]);
  });
});

const ROOT = resolve(SKILLS_DIR, "..");

const expected = renderFrameReadOps({
  ops: CELL_BRIDGE_READ_OPS,
  version: CELL_BRIDGE_CONTRACT_VERSION,
});

describe("tripwire: the frame read ops in skills are generated from the table", () => {
  it("NON-VACUITY: the table has ops and the render names each of them", () => {
    const ops = Object.keys(CELL_BRIDGE_READ_OPS);
    expect(ops.length).toBeGreaterThan(20);
    expect(ops).toContain("graph.of");
    for (const op of ops) expect(expected).toContain(`- \`${op}\`: `);
    expect(expected).toContain(
      `Frame contract ${CELL_BRIDGE_CONTRACT_VERSION}.`
    );
    expect(FRAME_READ_OPS_BLOCK.files.length).toBeGreaterThan(0);
    // The locator sees a literal block, and refuses one with no end marker.
    const sample = `x\n<!-- generated:${FRAME_READ_OPS_BLOCK.name}:start (by) -->\n\n- \`a.b\`: no params\n\n<!-- generated:${FRAME_READ_OPS_BLOCK.name}:end -->\ny`;
    const seen = locateBlock(sample, FRAME_READ_OPS_BLOCK.name);
    expect(seen.ok && seen.inner).toBe("- `a.b`: no params");
    expect(
      locateBlock(sample.split("\n").slice(0, 4).join("\n"), "frame-read-ops")
        .ok
    ).toBe(false);
  });

  for (const rel of FRAME_READ_OPS_BLOCK.files) {
    it(`${rel} carries the block as the table renders it now`, () => {
      const file = resolve(ROOT, rel);
      expect(existsSync(file), `${rel} is missing`).toBe(true);
      const at = locateBlock(
        readFileSync(file, "utf8"),
        FRAME_READ_OPS_BLOCK.name
      );
      expect(at.ok ? "" : at.reason, `${rel}: block not found`).toBe("");
      if (!at.ok) return;
      const listed = new Set(
        [...at.inner.matchAll(/^- `([^`]+)`: /gm)].map((m) => m[1])
      );
      const missing = Object.keys(CELL_BRIDGE_READ_OPS).filter(
        (op) => !listed.has(op)
      );
      expect(
        missing,
        `${rel} does not list these ops: run \`pnpm docs:reference\``
      ).toEqual([]);
      expect(
        at.inner,
        `${rel}: the block is stale; run \`pnpm docs:reference\``
      ).toBe(expected);
    });
  }

  it("agents load those files: the topic is assembled, baseline and seeded on every pod", () => {
    const topic = FRAME_READ_OPS_BLOCK.files.find(
      (f) => !f.endsWith("/SKILL.md")
    );
    expect(topic).toBe("skills/surfaces/cell-authoring.md");
    const order = readFileSync(
      resolve(SKILLS_DIR, "surfaces/_order.txt"),
      "utf8"
    )
      .split("\n")
      .map((l) => l.trim());
    expect(order).toContain("cell-authoring.md");
    expect(FRAME_READ_OPS_BLOCK.files).toContain("skills/surfaces/SKILL.md");

    const manifest = JSON.parse(
      readFileSync(resolve(SKILLS_DIR, "manifest.json"), "utf8")
    ) as { baseline: string[] };
    expect(manifest.baseline).toContain("surfaces");

    const teaching = JSON.parse(
      readFileSync(resolve(SKILLS_DIR, "_teaching.json"), "utf8")
    ) as Record<string, { delivery?: { autoSeed?: boolean } }>;
    expect(teaching["surfaces/cell-authoring"]?.delivery?.autoSeed).toBe(true);
  });
});
