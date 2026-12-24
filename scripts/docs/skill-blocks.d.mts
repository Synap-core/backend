/** Types for skill-blocks.mjs — see that file for what a generated block is. */

export const FRAME_READ_OPS_BLOCK: Readonly<{
  name: "frame-read-ops";
  files: readonly string[];
}>;

export function renderFrameReadOps(input: {
  ops: Readonly<Record<string, readonly string[]>>;
  version: number;
}): string;

export function locateBlock(
  text: string,
  name: string
):
  | { ok: true; before: string; inner: string; after: string }
  | { ok: false; reason: string };

export function spliceBlock(text: string, name: string, inner: string): string;
