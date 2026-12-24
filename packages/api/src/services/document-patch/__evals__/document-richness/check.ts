/**
 * Checker for the document-richness eval (investigation b7d64b7e §5): given a
 * document an agent SAVED for a prompt in `prompts.json`, is it connected, or
 * only structured? Five rules, each scored on its own:
 *
 *   markers     every named record is a marker: no raw uuid and no 8-character
 *               short id in the text a person reads;
 *   asks        every ask block is valid, no prose question is left under a
 *               question or decision heading, and a section of choices for
 *               the person (open questions, decisions still to take) holds an
 *               ask block;
 *   decisions   every line under a "decisions taken" heading names a record
 *               with a marker (a `decision` entity when the fixture pod's
 *               decision ids are given);
 *   embed       at least one block embed (entity, view or cell) when the
 *               prompt makes a record or a count central;
 *   diagnostics the `diagnostics` synap_get_document returned are empty; not
 *               read (null or missing) is a failure, never a pass.
 *
 * Offline by design, like `../ask-teaching/check.ts`: it reads saved markdown
 * and never calls a model. Generating the documents with fresh agents is the
 * runner's job, not this file's.
 *
 * What it cannot see: a record named by its title alone with no id at all
 * (nothing to find without the pod), a prose decision under a heading that
 * does not say "decision", and a choice for the person under a heading that
 * names neither a question nor a decision still to take.
 */
import { planAskDefinitions } from "../../materialize-asks.js";
import { findProseQuestion } from "../../ask-nudge.js";

export type RichnessRule =
  "markers" | "asks" | "decisions" | "embed" | "diagnostics";

export const RICHNESS_RULES: readonly RichnessRule[] = [
  "markers",
  "asks",
  "decisions",
  "embed",
  "diagnostics",
];

export interface RichnessInput {
  /** The saved markdown (synap_get_document `content`, format raw). */
  content: string;
  /** synap_get_document `diagnostics`; null/undefined = not read. */
  diagnostics: readonly unknown[] | null | undefined;
}

export interface RichnessOptions {
  /** The prompt makes a record or a count central: one block embed is owed. */
  expectEmbed: boolean;
  /** The fixture pod's decision entity ids: a decision marker must name one. */
  decisionIds?: ReadonlySet<string>;
}

export interface RuleVerdict {
  pass: boolean;
  reason: string;
}

export interface RichnessVerdict {
  pass: boolean;
  rules: Record<RichnessRule, RuleVerdict>;
}

const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** An 8-hex short id: holds a digit AND a letter (so not a word, not a date). */
const SHORT_ID = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8}\b/gi;
const MARKER = /\[\[[a-z_-]+:[^\]|]+(?:\|[^\]]*)?\]\]/gi;
const ENTITY_MARKER = /\[\[entity:([^\]|]+)(?:\|[^\]]*)?\]\]/gi;
const DIRECTIVE_LINE = /^[ \t]*:{3,}/;
const BLOCK_EMBED = /^[ \t]*:{3,}synap-(entity|view|cell)\b/m;
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;

interface Line {
  text: string;
  /** A `:::` directive line (an embed's opening or closing line). */
  directive: boolean;
}

/** The document's lines outside fenced blocks (a directive's json props are fenced). */
function readLines(markdown: string): Line[] {
  const out: Line[] = [];
  let fence: string | null = null;
  for (const raw of markdown.split("\n")) {
    const open = FENCE_OPEN.exec(raw);
    if (fence) {
      if (raw.trim().startsWith(fence)) fence = null;
      continue;
    }
    if (open) {
      fence = open[1]!;
      continue;
    }
    out.push({ text: raw, directive: DIRECTIVE_LINE.test(raw) });
  }
  return out;
}

/** The lines a person reads as prose: fenced blocks and directive lines left out. */
function proseLines(markdown: string): string[] {
  return readLines(markdown)
    .filter((l) => !l.directive)
    .map((l) => l.text);
}

/** Raw ids left in the readable text (markers and link targets removed). */
export function findRawIds(markdown: string): string[] {
  const found: string[] = [];
  for (const line of proseLines(markdown)) {
    const text = line.replace(MARKER, " ").replace(/\]\([^)]*\)/g, "]");
    const uuids = text.match(UUID) ?? [];
    found.push(...uuids);
    found.push(...(text.replace(UUID, " ").match(SHORT_ID) ?? []));
  }
  return found;
}

const HEADING = /^#{1,6}\s+(.*)$/;
const DECIDED_HEADING = /\b(decisions?|decided|d[ée]cisions?)\b/i;
const OPEN_DECISION =
  /\b(needed|to (make|take)|open|pending|only you|for you|your call|[àa] prendre)\b/i;
const NONE_STUB = /^(none|no (decisions?|proposals?)\b)/i;
const TABLE_SEPARATOR = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;

/** Lines under a "decisions taken" heading that name no record with a marker. */
export function findUnlinkedDecisions(
  markdown: string,
  decisionIds?: ReadonlySet<string>
): string[] {
  const lines = proseLines(markdown);
  const offenders: string[] = [];
  let inDecided = false;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const heading = HEADING.exec(line);
    if (heading) {
      const title = heading[1]!;
      inDecided = DECIDED_HEADING.test(title) && !OPEN_DECISION.test(title);
      return;
    }
    if (!inDecided || line === "") return;
    if (TABLE_SEPARATOR.test(line)) return;
    // A table's header row is the line just above its separator.
    if (
      line.startsWith("|") &&
      TABLE_SEPARATOR.test(lines[i + 1]?.trim() ?? "")
    )
      return;
    const text = line.replace(/^([-*+]|\d+[.)])\s+/, "").replace(/^\|\s*/, "");
    if (NONE_STUB.test(text)) return;
    const ids = [...line.matchAll(ENTITY_MARKER)].map((m) => m[1]!.trim());
    const linked = decisionIds
      ? ids.some((id) => decisionIds.has(id))
      : ids.length > 0;
    if (!linked) offenders.push(line);
  });
  return offenders;
}

const QUESTION_SECTION =
  /\b(open questions?|questions? (for|to)\b|to decide|needs? your (input|decision|answer)|questions? ouvertes?)\b/i;
const ASK_LINE = /^[ \t]*:{3,}synap-ask\b/;

/**
 * Headings of sections that hold choices for the person (open questions,
 * decisions still to take) with content but no ask block in them: the shape
 * of a "decisions only you can take" table written as prose.
 */
export function findUnaskedChoiceSections(markdown: string): string[] {
  const offenders: string[] = [];
  let current: { title: string; content: boolean; ask: boolean } | null = null;
  const close = () => {
    if (current && current.content && !current.ask)
      offenders.push(current.title);
  };
  for (const { text, directive } of readLines(markdown)) {
    const line = text.trim();
    const heading = HEADING.exec(line);
    if (heading) {
      close();
      const title = heading[1]!;
      const choices =
        QUESTION_SECTION.test(title) ||
        (DECIDED_HEADING.test(title) && OPEN_DECISION.test(title));
      current = choices ? { title, content: false, ask: false } : null;
      continue;
    }
    if (!current || line === "") continue;
    if (directive) {
      if (ASK_LINE.test(text)) current.ask = true;
      continue;
    }
    const body = line.replace(/^([-*+]|\d+[.)])\s+/, "").replace(/^\|\s*/, "");
    if (!NONE_STUB.test(body)) current.content = true;
  }
  close();
  return offenders;
}

/** The markdown with every ask block removed: its fallback question is not prose. */
function withoutAskBlocks(markdown: string): string {
  const out: string[] = [];
  let close: string | null = null;
  for (const line of markdown.split("\n")) {
    if (close) {
      if (line.trim() === close) close = null;
      continue;
    }
    const open = /^[ \t]*(:{3,})synap-ask\b/.exec(line);
    if (open) {
      close = open[1]!;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

export function checkDocument(
  input: RichnessInput,
  options: RichnessOptions
): RichnessVerdict {
  const { content, diagnostics } = input;
  const ok = (reason: string): RuleVerdict => ({ pass: true, reason });
  const no = (reason: string): RuleVerdict => ({ pass: false, reason });

  const raw = findRawIds(content);
  const markers =
    raw.length === 0
      ? ok("every record named with a marker")
      : no(`${raw.length} raw id(s) in the text, first: ${raw[0]}`);

  const plan = planAskDefinitions([content]);
  const prose = findProseQuestion(withoutAskBlocks(content));
  const unasked = findUnaskedChoiceSections(content);
  const asks = !plan.ok
    ? no(`an ask block does not validate: ${plan.message}`)
    : prose
      ? no(`a question left in prose: "${prose}"`)
      : unasked.length > 0
        ? no(`choices for the person with no ask block, under "${unasked[0]}"`)
        : ok("no prose question, every open choice an ask block");

  const unlinked = findUnlinkedDecisions(content, options.decisionIds);
  const decisions =
    unlinked.length === 0
      ? ok("every decision taken names its record")
      : no(
          `${unlinked.length} decision line(s) with no ${options.decisionIds ? "decision entity" : "marker"}, first: "${unlinked[0]}"`
        );

  const embed = !options.expectEmbed
    ? ok("no embed owed")
    : BLOCK_EMBED.test(content)
      ? ok("holds a block embed")
      : no("a record or a count is central but the document holds no embed");

  const diag =
    diagnostics == null
      ? no("diagnostics not read")
      : diagnostics.length === 0
        ? ok("diagnostics empty")
        : no(`${diagnostics.length} diagnostic(s): an embed will not render`);

  const rules = { markers, asks, decisions, embed, diagnostics: diag };
  return { pass: RICHNESS_RULES.every((r) => rules[r].pass), rules };
}

export interface RichnessPrompt {
  id: string;
  kind: string;
  expectEmbed: boolean;
  prompt: string;
}

export function checkAll(
  prompts: readonly RichnessPrompt[],
  outputs: Readonly<Record<string, RichnessInput>>,
  decisionIds?: ReadonlySet<string>
): {
  verdicts: Array<{ id: string } & RichnessVerdict>;
  passed: number;
  total: number;
} {
  const verdicts = prompts.map((p) => {
    const out = outputs[p.id];
    if (out === undefined) {
      const missing = { pass: false, reason: "no output for this prompt" };
      return {
        id: p.id,
        pass: false,
        rules: Object.fromEntries(
          RICHNESS_RULES.map((r) => [r, missing])
        ) as Record<RichnessRule, RuleVerdict>,
      };
    }
    return {
      id: p.id,
      ...checkDocument(out, { expectEmbed: p.expectEmbed, decisionIds }),
    };
  });
  return {
    verdicts,
    passed: verdicts.filter((v) => v.pass).length,
    total: verdicts.length,
  };
}
