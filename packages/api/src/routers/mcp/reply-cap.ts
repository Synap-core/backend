/**
 * THE reply cap: one door, every MCP tool reply.
 *
 * WHY: no tool reply had a ceiling, so one read could cost tens of thousands
 * of tokens (`synap_get_session` measured 120,612 chars, finding 3a849acf), and
 * Claude Code silently drops the end of anything over its own limit. A reply
 * over the budget now comes back as valid JSON that SAYS what was left out and
 * how to narrow the call, never silently cut.
 *
 * HOW (finding 18becda0, 2026-11-18): a JSON object reply is FITTED
 * (`fitReply`): whole rows dropped from the end of its largest lists, long
 * strings clipped, with a `fit` notice naming each. A paged list reply whose
 * own rows were cut gets `nextOffset` at the first row left out, so the next
 * call reads on and nothing is lost. The old cut (the first characters of the
 * text as a string in `head`) left broken JSON with no way on, and agents
 * went around the MCP to raw Hub calls to get the data. That cut stays only
 * for a reply that is not a JSON object.
 *
 * A reply within budget is returned untouched (the same object). Errors are
 * never capped: an error text must reach the caller whole.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { fitReply } from "./handlers/fit-reply.js";
import { FIT_NOTICE_ROOM, REPLY_CAP_CHARS } from "./reply-cap-budget.js";
import { toolDefinition } from "./define-tool.js";

export { REPLY_CAP_CHARS };

const GENERIC_HOW =
  "Narrow the call: a smaller `limit`, a `detail` or `fields` parameter where the tool has one, or a more specific id or query.";

/** How to get less back: the tool's own `narrow` (on its definition), else generic. */
const howToNarrow = (toolName: string) =>
  toolDefinition(toolName)?.narrow ?? GENERIC_HOW;

function envelope(
  text: string,
  headChars: number,
  budget: number,
  toolName: string
): string {
  return JSON.stringify({
    truncated: {
      reason: `The reply was ${text.length} characters; the limit is ${budget}. Only the start of it is shown in \`head\`.`,
      totalChars: text.length,
      shownChars: headChars,
      omittedChars: text.length - headChars,
      how: howToNarrow(toolName),
    },
    head: text.slice(0, headChars),
  });
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Reply keys that vouch the reply holds something WHOLE (`stagesRevision`:
 * a playbook's stages, which a whole-list `synap_update_playbook` needs
 * back). A reply over the budget is cut, so it loses them: written back, a
 * cut list would delete what it lacked (ticket 8493079e).
 */
/**
 * Top-level reply keys a tool's reply keeps WHOLE when the rest is fitted:
 * orient's `start` block (what to do first in a space) and its `brand` card
 * (capped at 600 characters, `services/brand/brand-card.ts`) are never cut.
 */
export const PROTECTED_REPLY_KEYS: Readonly<Record<string, readonly string[]>> =
  { synap_orient: ["start", "brand"] };

export const WHOLE_READ_MARKS: readonly string[] = ["stagesRevision"];

function withoutWholeReadMarks(text: string): string {
  if (!WHOLE_READ_MARKS.some((k) => text.includes(`"${k}"`))) return text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!isPlainObject(parsed)) return text;
  for (const k of WHOLE_READ_MARKS) delete parsed[k];
  return JSON.stringify(parsed);
}

/**
 * Where a paged reply keeps its offset: top-level `offset` / `nextOffset`
 * (the DB-paged doors) or `paging.offset` (`pageSlice`). `null` = not paged.
 */
type PageHolder = "top" | "paging" | "pagination";
const HOLDER_KEYS: readonly PageHolder[] = ["paging", "pagination"];

function pagingOf(
  reply: Record<string, unknown>
): { offset: number; holder: PageHolder } | null {
  if (typeof reply.offset === "number") {
    return { offset: reply.offset, holder: "top" };
  }
  for (const holder of HOLDER_KEYS) {
    const h = reply[holder];
    if (isPlainObject(h) && typeof h.offset === "number") {
      return { offset: h.offset, holder };
    }
  }
  return null;
}

/** The object that carries a reply's page facts. */
const factsOf = (
  reply: Record<string, unknown>,
  holder: PageHolder
): Record<string, unknown> =>
  holder === "top" ? reply : (reply[holder] as Record<string, unknown>);

/**
 * `key` when it is the list `offset` walks: a top-level list, the largest
 * one, whose length agrees with every page fact the handler wrote (`count`,
 * `nextOffset - offset`, a last page's `total - offset`). A side list (e.g.
 * `warnings`) fails one of them, and a wrong `nextOffset` would skip or repeat
 * rows, so when in doubt there is none: the `fit` notice still says what was
 * left out.
 */
function pageList(
  reply: Record<string, unknown>,
  key: string | undefined,
  paging: { offset: number; holder: PageHolder }
): string | null {
  if (key === undefined || !Array.isArray(reply[key])) return null;
  const size = (k: string) => JSON.stringify(reply[k]).length;
  const largest = Object.keys(reply)
    .filter((k) => Array.isArray(reply[k]))
    .reduce((a, b) => (size(b) > size(a) ? b : a));
  if (largest !== key) return null;
  const len = (reply[key] as unknown[]).length;
  const facts = factsOf(reply, paging.holder);
  const agrees = (fact: unknown, expected: number) =>
    typeof fact !== "number" || fact === expected;
  const ok =
    agrees(facts.count, len) &&
    agrees(facts.nextOffset, paging.offset + len) &&
    (typeof facts.nextOffset === "number" ||
      agrees(facts.total, paging.offset + len));
  return ok ? key : null;
}

/**
 * The reply fitted under `budget`, or `null` when it is not a JSON object or
 * cannot be fitted. A paged reply whose ONE page list was cut reads on from
 * the first row left out: `nextOffset` replaces the handler's (which would
 * skip the rows dropped here), and `count` follows the rows shown.
 */
function fitted(text: string, budget: number, toolName: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const how = howToNarrow(toolName);
  const out: Record<string, unknown> = fitReply(parsed, {
    budget: budget - FIT_NOTICE_ROOM,
    protect: PROTECTED_REPLY_KEYS[toolName] ?? [],
    how: `Lists in \`fit.omitted\` kept their first items; strings in \`fit.clipped\` their start. ${how}`,
  });
  const fit = out.fit as
    { omitted: Record<string, number>; how: string } | undefined;
  if (!fit) {
    // Fitted with nothing left out (the handler's JSON was only spaced out).
    const json = JSON.stringify(out);
    return json.length <= budget ? json : null;
  }
  const cut = Object.keys(fit.omitted);
  const paging = pagingOf(parsed);
  const page =
    paging && cut.length === 1 ? pageList(parsed, cut[0], paging) : null;
  if (paging && page && Array.isArray(out[page])) {
    const shown = (out[page] as unknown[]).length;
    const nextOffset = paging.offset + shown;
    if (paging.holder === "top") {
      out.nextOffset = nextOffset;
    } else {
      // Rows were left out, so another page exists whatever the handler's
      // own `hasMore` said (it saw the whole page): `list_projects` said
      // `hasMore: false` beside two rows this cap had dropped.
      const h = paging.holder;
      const had = (out[h] as Record<string, unknown>) ?? {};
      out[h] = {
        ...had,
        nextOffset,
        ...("hasMore" in had ? { hasMore: true } : {}),
      };
    }
    if (
      typeof parsed.count === "number" &&
      parsed.count === (parsed[page] as unknown[]).length
    ) {
      out.count = shown;
    }
    fit.how = `The rows left out are on the next page: call again with offset: ${nextOffset}. ${how}`;
  }
  const json = JSON.stringify(out);
  return json.length <= budget ? json : null;
}

export function capReply(
  toolName: string,
  result: CallToolResult,
  budget: number = REPLY_CAP_CHARS
): CallToolResult {
  if (toolDefinition(toolName)?.uncapped || result.isError) return result;
  if (!Array.isArray(result.content)) return result;
  let changed = false;
  const content = result.content.map((block) => {
    if (block.type !== "text" || block.text.length <= budget) return block;
    changed = true;
    const text = withoutWholeReadMarks(block.text);
    const fit = fitted(text, budget, toolName);
    if (fit !== null) return { ...block, text: fit };
    // The envelope (notice + JSON escaping of the head) must itself fit.
    let head = Math.max(0, budget - 700);
    let out = envelope(text, head, budget, toolName);
    while (out.length > budget && head > 0) {
      head = Math.max(0, head - (out.length - budget) - 16);
      out = envelope(text, head, budget, toolName);
    }
    return { ...block, text: out };
  });
  return changed ? { ...result, content } : result;
}
