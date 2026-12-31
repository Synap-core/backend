/**
 * WRITE-TIME ASK REFUSAL (was a nudge until 30 Dec 2026): an agent that writes
 * a question for the person BURIED in a document is refused, before anything
 * is written, with the exact fix. Two shapes are refused, and only when the
 * document holds no `:::synap-ask` block at all (a definition or a reference):
 *   (a) the text sends the reader ELSEWHERE for its questions ("See the
 *       questions on the session page."): the person reads the document, so its
 *       questions belong in it (founder, 27 Dec 2026);
 *   (b) a prose question (a line ending in `?`) under a heading that names a
 *       question or a decision.
 * Founder's decision, 30 Dec 2026: "refusals and one link". A person's write is
 * never refused. Fenced code never counts.
 *
 * `askRefusalFor` judges; `assertNoBuriedAsk` is the ONE function every door
 * that writes document markdown for an agent calls (create, patch, the hub
 * documents router). `ASK_NUDGE` / `askNudgeFor` stay for the evals and the
 * tripwire that pins the teaching; no door uses the advisory line any more.
 */

import { TRPCError } from "@trpc/server";
import type { DocumentPatchOp } from "./patch-ops.js";

/** The one line (kept equal to the tool descriptions' teaching by a tripwire). */
export const ASK_NUDGE =
  'This reads like a question for the person: an ask block lets them answer on the card (synap_load_skill("reports/rich-documents")).';

/** The line for a document that points elsewhere for its questions. */
export const ASK_DEFERRAL_NUDGE =
  'This sends the reader elsewhere for its questions: put each one here as an ask block, a reference to the session\'s own question (`:::synap-ask{sessionId="…" slot="…"}`), so the person answers in the document (synap_load_skill("reports/rich-documents")).';

/** A heading that says "this part is for the person to decide or answer". */
const QUESTION_HEADING =
  /\b(open questions?|questions?( for (you|the team|review))?|decisions?( needed| to (make|take))?|to decide|your call|needs? your (input|decision|answer)|for you to (decide|answer)|(things? |what )?i need from you|questions? ouvertes?|d[ée]cisions?( [àa] prendre)?)\b/i;

/**
 * A line that points to questions held somewhere else: a pointing verb before
 * them ("see the questions on the session page", "answer the asks in the
 * room"), or the line says they live there ("the questions are on the
 * session", "les questions sont sur la session"). A question word that merely
 * sits near "the room" is not one: "an AI asks him to decide, he answers in
 * the room" describes a room, it sends no one anywhere (founder's own design
 * section tripped the first, looser form, 28 Dec 2026).
 */
const DEFERRED_QUESTIONS = new RegExp(
  [
    String.raw`\b(see|find|answer|check|look at|go to|open|read)\b[^.\n]{0,20}\b(questions?|asks?|decisions?)\b[^.\n]{0,25}\b(on|in)\s+(the|its|this|my|our)\s+(session|room)\b`,
    String.raw`\b(questions?|asks?|decisions?)\s+(are|is|live|lives|sit|sits|wait|waits)\s+(on|in)\s+(the|its|this|my|our)\s+(session|room)\b`,
    String.raw`\b(voir|voyez|r[ée]pondez|regardez)\b[^.\n]{0,20}\bquestions?\b[^.\n]{0,25}\b(sur|dans)\s+(la|sa)\s+session\b`,
    String.raw`\bquestions?\s+(sont|est)\s+(sur|dans)\s+(la|sa)\s+session\b`,
  ].join("|"),
  "i"
);

/** Any directive that is an ask, in either form (definition or reference). */
const ASK_DIRECTIVE = /^[ \t]*:{3,}synap-ask\b/m;

/** The first prose question line under a question-ish heading, or null. */
export function findProseQuestion(markdown: string): string | null {
  let fence: string | null = null;
  let inQuestionSection = false;
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    const fenceOpen = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (line.length >= fence.length && line === fence[0]!.repeat(line.length))
        fence = null;
      continue;
    }
    if (fenceOpen) {
      fence = fenceOpen[1]!;
      continue;
    }
    if (/^:{3,}/.test(line)) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      inQuestionSection = QUESTION_HEADING.test(heading[1]!);
      continue;
    }
    if (!inQuestionSection) continue;
    const text = line
      .replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
      .replace(/[*_`]/g, "")
      .trim();
    if (text.length >= 8 && text.endsWith("?")) return text;
  }
  return null;
}

/** The first line that sends the reader elsewhere for its questions, or null. */
export function findDeferredQuestions(markdown: string): string | null {
  let fence: string | null = null;
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    const fenceOpen = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (line.length >= fence.length && line === fence[0]!.repeat(line.length))
        fence = null;
      continue;
    }
    if (fenceOpen) {
      fence = fenceOpen[1]!;
      continue;
    }
    if (/^:{3,}/.test(line) || /^#{1,6}\s/.test(line)) continue;
    const text = line.replace(/[*_`]/g, "").trim();
    if (DEFERRED_QUESTIONS.test(text)) return text;
  }
  return null;
}

/**
 * The nudge for a write, or null. `written` is the markdown the write adds
 * (the create's content, or the patch's op texts); `whole` is the document as
 * it will stand (so a document that already holds an ask stays quiet).
 */
export function askNudgeFor(
  written: readonly string[],
  whole: string = written.join("\n")
): string | null {
  if (ASK_DIRECTIVE.test(whole) || written.some((t) => ASK_DIRECTIVE.test(t)))
    return null;
  if (written.some((t) => findDeferredQuestions(t) !== null))
    return ASK_DEFERRAL_NUDGE;
  return written.some((t) => findProseQuestion(t) !== null) ? ASK_NUDGE : null;
}

const clip = (line: string, max = 120): string =>
  line.length > max ? `${line.slice(0, max - 1)}…` : line;

const REFUSAL_FIX =
  'Put the question in the document as an ask block. A new one: `:::synap-ask` with a fenced json `{"ask":{"mode":"confirm","prompt":"…"}}`, then the question text, then `:::`. One already on a session: `:::synap-ask{sessionId="…" slot="…"}` then `:::`. (synap_load_skill("reports/rich-documents"))';

/**
 * Why a write must be refused, or null. `written` is the markdown the write
 * adds; `whole` is the document as it will stand (a document that already
 * holds an ask block is never refused).
 */
export function askRefusalFor(
  written: readonly string[],
  whole: string = written.join("\n")
): string | null {
  if (ASK_DIRECTIVE.test(whole) || written.some((t) => ASK_DIRECTIVE.test(t)))
    return null;
  for (const t of written) {
    const deferred = findDeferredQuestions(t);
    if (deferred !== null)
      return `NOTHING WAS WRITTEN. This sends the reader elsewhere for its questions: "${clip(deferred)}". The person reads the document, so each question goes in it. ${REFUSAL_FIX}`;
  }
  for (const t of written) {
    const prose = findProseQuestion(t);
    if (prose !== null)
      return `NOTHING WAS WRITTEN. This asks the person in prose, where they cannot answer it: "${clip(prose)}". ${REFUSAL_FIX}`;
  }
  return null;
}

/**
 * Throws BAD_REQUEST (nothing written) when an AGENT's write buries a
 * question. A no-op for a person's write (`isAgent` false).
 */
export function assertNoBuriedAsk(
  isAgent: boolean,
  written: readonly string[],
  whole?: string
): void {
  if (!isAgent) return;
  const refusal = askRefusalFor(written, whole);
  if (refusal) throw new TRPCError({ code: "BAD_REQUEST", message: refusal });
}

/** The markdown a patch op adds (a section op counts its title as a heading). */
export function patchOpTexts(ops: readonly DocumentPatchOp[]): string[] {
  const texts: string[] = [];
  for (const op of ops) {
    switch (op.op) {
      case "upsert_section":
        texts.push(`## ${op.title}\n\n${op.body}`);
        break;
      case "append":
        texts.push(op.body);
        break;
      case "replace_text":
        texts.push(op.new);
        break;
      case "replace_all":
        texts.push(op.content);
        break;
      default:
        break;
    }
  }
  return texts;
}
