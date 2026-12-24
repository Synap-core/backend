/**
 * Generated blocks inside skill source files: the part of a skill that states
 * what the code holds as data, written from that data so the skill cannot
 * drift from it.
 *
 * A block sits between two marker lines in a skill topic file (and, through
 * skills/build.mjs, in its package's assembled SKILL.md, which copies the
 * topic verbatim):
 *
 *   <!-- generated:<name>:start ... -->
 *   ...generated text...
 *   <!-- generated:<name>:end -->
 *
 * scripts/docs/gen-reference.ts writes every block (`pnpm docs:reference`) and
 * its `--check` fails when a committed block differs (the CI check
 * "Reference docs are current"). The tripwire
 * packages/api/src/__tripwires__/skill-tool-tokens-resolve.test.ts (its frame
 * read ops part) checks the same blocks without building the API.
 *
 * Pure: no imports. The caller passes the table it read from the source, so
 * this file never holds a copy of it.
 */

/**
 * The frame read ops block: every op a frame may ask its host for
 * (`CELL_BRIDGE_READ_OPS`, packages/types/src/cell-bridge/read-ops.ts), with
 * the params each may carry, and the frame contract version
 * (`CELL_BRIDGE_CONTRACT_VERSION`, contract-version.ts).
 *
 * `files`: where agents read it. The cell-authoring topic is the page every
 * pointer about the bridge leads to (system/surfaces/cell-authoring, the html
 * topic's "full list of reads", skills/synap/viewframe-cells.md); the
 * surfaces SKILL.md is assembled from it and served as system/surfaces/skill.
 */
export const FRAME_READ_OPS_BLOCK = Object.freeze({
  name: "frame-read-ops",
  files: Object.freeze([
    "skills/surfaces/cell-authoring.md",
    "skills/surfaces/SKILL.md",
  ]),
});

/**
 * The text between the markers (no markers, no surrounding blank lines).
 * Prettier-stable markdown (proseWrap preserve): one paragraph and a list.
 *
 * @param {{ ops: Readonly<Record<string, readonly string[]>>, version: number }} input
 * @returns {string}
 */
export function renderFrameReadOps({ ops, version }) {
  const lines = Object.entries(ops).map(([op, params]) => {
    const carried = params.length
      ? params.map((p) => `\`${p}\``).join(", ")
      : "no params";
    return `- \`${op}\`: ${carried}`;
  });
  return [
    `Frame contract ${version}. Every op a frame may declare in \`reads\` and ask with \`window.synap.query(op, params)\`, with the params it may carry. The host drops any other param and stamps the space and project itself.`,
    "",
    ...lines,
  ].join("\n");
}

function markers(name) {
  return {
    start: `<!-- generated:${name}:start`,
    end: `<!-- generated:${name}:end -->`,
  };
}

/**
 * Where the block named `name` sits in `text`, or a reason it cannot be read:
 * each marker must appear exactly once, start before end.
 *
 * @returns {{ ok: true, before: string, inner: string, after: string } | { ok: false, reason: string }}
 */
export function locateBlock(text, name) {
  const { start, end } = markers(name);
  const lines = text.split("\n");
  const starts = lines.flatMap((l, i) => (l.startsWith(start) ? [i] : []));
  const ends = lines.flatMap((l, i) => (l.trim() === end ? [i] : []));
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) {
    return {
      ok: false,
      reason: `expected one "${start} ... -->" line followed by one "${end}" line; found ${starts.length} start and ${ends.length} end`,
    };
  }
  return {
    ok: true,
    before: lines.slice(0, starts[0] + 1).join("\n"),
    inner: lines
      .slice(starts[0] + 1, ends[0])
      .join("\n")
      .trim(),
    after: lines.slice(ends[0]).join("\n"),
  };
}

/**
 * `text` with the block's content replaced by `inner`. Throws when the
 * markers are missing or repeated: a block that cannot be found is never
 * silently skipped.
 *
 * @returns {string}
 */
export function spliceBlock(text, name, inner) {
  const at = locateBlock(text, name);
  if (!at.ok) throw new Error(`generated block "${name}": ${at.reason}`);
  return `${at.before}\n\n${inner}\n\n${at.after}`;
}
