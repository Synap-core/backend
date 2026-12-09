/**
 * EDITING MAKES IT YOURS — a person's save takes over the AI sections it
 * changed (founder, 6 Dec 2026, time-dimension plan 3c716c27: "no lock; your
 * first edit makes the section yours").
 *
 * An `owner="ai"` section a person edits becomes `owner="human"` in the same
 * save, so the stored text says whose words these now are and the agent door
 * (`upsert_section`, which refuses a person's section) never rewrites them.
 * The stamps that say who wrote it first (`authorName`, `proposal`, `author`,
 * `writtenAt`) stay: the section's time mark keeps its history.
 *
 * Pure: the caller reads the text before and passes the text after. Only a
 * section whose title or body CHANGED is taken over; one the person left
 * alone stays the agent's. A section the editor already flipped to `human`
 * is left as it is, and a document whose sections cannot be located (a
 * duplicate id, a section that never closed) is returned unchanged, because
 * a guess here would hand an agent's section to a person, or the reverse.
 */

import {
  parseSections,
  sectionOwner,
  serializeSectionOpener,
  type ParsedSection,
  type SectionOwner,
} from "../session-document/sections.js";

/** A section's owner once a person has edited it (a section owner, not a session slot). */
const TAKEN_OVER_OWNER: SectionOwner = "human";

export interface TakeOverResult {
  /** The text to store: `after`, with the taken-over openers rewritten. */
  content: string;
  /** Ids of the sections that became the person's, in document order. */
  takenOver: string[];
}

/** A section's text below its opener line, closing fence included. */
function sectionText(lines: readonly string[], s: ParsedSection): string {
  return lines
    .slice(s.startLine + 1, s.endLine + 1)
    .join("\n")
    .trim();
}

/** The body, without the closing fence line (the fence length may differ). */
function sectionBody(lines: readonly string[], s: ParsedSection): string {
  return sectionText(lines, { ...s, endLine: s.endLine - 1 });
}

export function takeOverEditedSections(
  before: string,
  after: string
): TakeOverResult {
  const unchanged = { content: after, takenOver: [] as string[] };
  const was = parseSections(before);
  const now = parseSections(after);
  if (
    was.duplicateIds.length > 0 ||
    now.duplicateIds.length > 0 ||
    was.unterminatedId ||
    now.unterminatedId
  ) {
    return unchanged;
  }
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  const wasById = new Map(was.sections.map((s) => [s.id, s]));

  const taken: ParsedSection[] = [];
  for (const section of now.sections) {
    const prior = wasById.get(section.id);
    if (!prior) continue;
    if (sectionOwner(prior) !== "ai" || sectionOwner(section) !== "ai") {
      continue;
    }
    if (sectionBody(beforeLines, prior) === sectionBody(afterLines, section)) {
      continue;
    }
    taken.push(section);
  }
  if (taken.length === 0) return unchanged;

  // Rewrite the openers bottom-up so earlier line numbers stay valid.
  const lines = [...afterLines];
  for (const section of [...taken].reverse()) {
    const opener = lines[section.startLine]!;
    const colons = /^ {0,3}(:{3,})/.exec(opener)?.[1] ?? "::::";
    lines[section.startLine] = serializeSectionOpener(colons, {
      ...section.attributes,
      owner: TAKEN_OVER_OWNER,
    });
  }
  return { content: lines.join("\n"), takenOver: taken.map((s) => s.id) };
}
