/**
 * TRIPWIRE — the frame read ops agents read in skills are the ops the code
 * answers (control-plane ticket 94f799a1).
 *
 * Agents building HTML pages believed the page bridge had no read for
 * relations and baked stale edges into their pages: `graph.of` had been in
 * `CELL_BRIDGE_READ_OPS` since frame contract 4, but the skills listed the
 * ops by hand and never named it, nor the contract version.
 *
 * Now the list is a GENERATED block (scripts/docs/skill-blocks.mjs, written by
 * `pnpm docs:reference`, whose `--check` is the CI check "Reference docs are
 * current"). This tripwire checks the same thing without building the API:
 *
 *   - each file the block is written to carries it, and its text is what the
 *     table renders now: every op, every param it may carry, in table order,
 *     and `CELL_BRIDGE_CONTRACT_VERSION`. An op added to the table without
 *     regenerating, or a block removed or edited by hand, fails;
 *   - those files are the ones agents load: the topic is assembled into the
 *     surfaces package (`_order.txt`), the package is a baseline skill
 *     (`skills/manifest.json`) and the topic is seeded on every pod
 *     (`_teaching.json` `delivery.autoSeed`), served as
 *     system/surfaces/cell-authoring.
 *
 * WHAT IT CANNOT SEE: prose elsewhere that names an op by hand (the intent
 * and work read tables of the same topic, other topics), the pod copy of a
 * skill a person edited on the pod, and the `document.room` op of the live
 * room, which is declared outside `CELL_BRIDGE_READ_OPS`.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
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

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const SKILLS_DIR = resolve(ROOT, "skills");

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
