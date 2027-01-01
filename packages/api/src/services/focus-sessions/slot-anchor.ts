/**
 * WHERE a question was asked, on its slot (`ExpectedOutput.anchor`): the
 * passage a comment sits on, or the heading above a `:::synap-ask` block.
 *
 * SERVER-STAMPED after the slot is filed (the merge strips a client's), so the
 * card links back to the passage. The slot's `ref` points at the object too,
 * unless the asker already gave it one.
 */
import type { ExpectedOutput } from "@synap/playbooks";
import type { SlotAnchor } from "@synap-core/types/ask";
import { createLogger } from "@synap-core/core";
import { findSlotIndex } from "./slot-keys.js";

const logger = createLogger({ module: "slot-anchor" });

/** The object an anchor names. */
const objectIdOf = (anchor: SlotAnchor): string =>
  anchor.kind === "document"
    ? anchor.documentId
    : anchor.kind === "view"
      ? anchor.viewId
      : anchor.entityId;

/**
 * Stamp each `{key, anchor}` on the session's slot of that key. A slot already
 * anchored on ANOTHER object keeps it (the same question written in a second
 * place is still asked where it was first asked).
 */
export async function stampSlotAnchors(p: {
  sessionId: string;
  stamps: ReadonlyArray<{ key: string; anchor: SlotAnchor }>;
}): Promise<void> {
  if (p.stamps.length === 0) return;
  const { updateExpectedOutputsLocked } = await import("./delegate-output.js");
  await updateExpectedOutputsLocked(p.sessionId, (current) => {
    const next = [...current];
    let changed = false;
    for (const { key, anchor } of p.stamps) {
      const at = findSlotIndex(next, { key });
      const slot: ExpectedOutput | undefined = next[at];
      if (!slot) continue;
      if (slot.anchor && objectIdOf(slot.anchor) !== objectIdOf(anchor)) {
        continue;
      }
      next[at] = {
        ...slot,
        anchor,
        ref: slot.ref ?? { kind: anchor.kind, id: objectIdOf(anchor) },
      };
      changed = true;
    }
    return changed ? next : null;
  });
}

/** A heading line is read up to this many characters (a title keeps 500). */
const HEADING_LINE_MAX = 2000;

/**
 * The text of an ATX heading line (up to 3 spaces, 1 to 6 "#", a space or
 * tab, the text, an optional closing run of "#"), else undefined. Read with
 * plain string steps over a bounded line, never a backtracking pattern.
 */
function headingText(raw: string): string | undefined {
  const line = raw.slice(0, HEADING_LINE_MAX);
  let i = 0;
  while (i < 3 && line[i] === " ") i++;
  let marks = 0;
  while (line[i + marks] === "#") marks++;
  if (marks < 1 || marks > 6) return undefined;
  i += marks;
  if (line[i] !== " " && line[i] !== "\t") return undefined;
  let start = i;
  let end = line.length;
  const blank = (c: string | undefined) => c === " " || c === "\t";
  while (start < end && blank(line[start])) start++;
  while (end > start && blank(line[end - 1])) end--;
  if (start === end || /[\r\u2028\u2029]/.test(line.slice(start, end)))
    return undefined;
  // A closing run of "#" counts only after a space and with text before it.
  let close = end;
  while (close > start && line[close - 1] === "#") close--;
  if (close < end && close > start && blank(line[close - 1])) {
    end = close;
    while (end > start && blank(line[end - 1])) end--;
  }
  return line.slice(start, end);
}
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * The anchor of the ask reference block `slot="<key>"` of `sessionId` in a
 * document: the nearest heading above it, by text and occurrence; the whole
 * document when nothing is above it. Null when the document has no such block.
 */
export function documentAskAnchor(
  markdown: string,
  p: { documentId: string; sessionId: string; key: string }
): SlotAnchor | null {
  const seen = new Map<string, number>();
  let heading: { text: string; occurrence: number } | null = null;
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark.startsWith(fence)) fence = null;
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    if (
      /^\s*:{2,}synap-ask\b/.test(line) &&
      line.includes(`slot="${p.key}"`) &&
      line.includes(p.sessionId)
    ) {
      return {
        kind: "document",
        documentId: p.documentId,
        ...(heading
          ? { blockRef: { kind: "heading" as const, ...heading } }
          : {}),
      };
    }
    const title = headingText(line)?.replace(/[*_`]/g, "").trim();
    if (title) {
      const text = title.slice(0, 500);
      const occurrence = seen.get(text) ?? 0;
      seen.set(text, occurrence + 1);
      heading = { text, occurrence };
    }
  }
  return null;
}

/**
 * Stamp the anchors of the ask blocks a document write just filed. Never fails
 * the write: a question with no link back is still asked.
 */
export async function stampDocumentAskAnchors(p: {
  documentId: string;
  markdown: string;
  sessionId: string;
  keys: readonly string[];
}): Promise<void> {
  try {
    await stampSlotAnchors({
      sessionId: p.sessionId,
      stamps: p.keys.flatMap((key) => {
        const anchor = documentAskAnchor(p.markdown, { ...p, key });
        return anchor ? [{ key, anchor }] : [];
      }),
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: p.sessionId, documentId: p.documentId },
      "ask block not anchored: the question stands without its link back"
    );
  }
}
