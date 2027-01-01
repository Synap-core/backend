/**
 * Door-aware skill teaching — render time only.
 *
 * Skills are authored once (`synap-backend/skills/**`) and name tools in three
 * spellings: the pod MCP name (`synap_define_kind`), a bare stem (`define_kind`),
 * or an IS tool name (`search_unified`, `generate_widget`). Served verbatim, an
 * agent on the claude.ai connector reads "call synap_define_kind" and dead-ends
 * (it only has `pod__define_kind`). This module
 * rewrites every taught tool token to the name the SERVING door exposes, and marks
 * the ones the door lacks with a closing note — the source text is never changed.
 *
 * A code example is what the reader copies, so it is served as written: a cell
 * saved with `mutate("pod__update_entity")` can never save anything (31 Dec 2026).
 * `proseOf` says what of a skill is prose; `keptAsWritten` which names in prose
 * are not the tool they look like.
 *
 * ONE name table, the tool definitions (`routers/mcp/define-tool.ts`): token →
 * pod tool through each tool's teaching keys (read in reverse), pod tool →
 * door name through `toolNameOnDoor`.
 * The tripwire `__tripwires__/skill-tool-tokens-resolve.test.ts` proves every
 * token taught by a skill file resolves here or is classified below.
 */

import { isCellBridgeWriteOp } from "@synap-core/types/cell-bridge";

import {
  canonicalToolName,
  isPodToolName,
  toolNameOnDoor,
  toolTeachingKeys,
  type SkillDoor,
} from "../../routers/mcp/define-tool.js";

export type { SkillDoor };

/**
 * Tokens skills teach that exist ONLY as Intelligence Service tools (the in-app
 * assistant) — no pod MCP tool, so no agent door has them. Each carries the reason
 * the note shows.
 */
export const IS_ONLY_TOOL_TOKENS: Record<string, string> = {
  create_property_def:
    "in-app assistant only; from an agent door add the field through define_kind with the kind's slug and the new field in properties[]",
  get_profile:
    "in-app assistant only; list_profiles returns each kind's fields",
  get_bento_schema: "in-app assistant only (workspace layout read)",
  focus_surface:
    "in-app assistant only; from an agent door use show_surface (the person's screen)",
  link_entity_to_thread:
    "in-app assistant only (binds the current chat thread)",
  link_document_to_thread:
    "in-app assistant only (binds the current chat thread)",
  propose_channel_bind:
    "in-app assistant only (binds the current chat channel)",
  record_observation:
    "in-app assistant only; remember_fact is the agent-door equivalent",
  propose_workspace_template:
    "in-app assistant only; agents search the marketplace with run_capability",
  consolidate_branches: "in-app assistant only (merges chat branches)",
  discover_tools:
    "in-app assistant only; agent doors list their tools natively",
  list_commands: "in-app assistant only (the user's saved commands)",
  get_work_guidelines:
    "in-app assistant only (reads the work guideline for a blocked session)",
};

/**
 * Tokens that look like tools (a verb prefix or a call form) but are NOT door
 * tools — never rewritten, never noted. Each says what the token really is.
 */
export const NOT_A_DOOR_TOOL_TOKENS: Record<string, string> = {
  synap_ai:
    "a runner value (the pod's own AI) in a playbook's or a step's `runner`, not a tool",
  synap_packages: "a database table (the marketplace catalog), not a tool",
  run_ended:
    "a playbook activator trigger (`on: run_ended`, a link between playbooks), not a tool",
  market_publish:
    "a tool of the Synap control-plane connector (the catalog), not a pod tool",
  market_search:
    "the builtin verb market.search, run through run_capability on every door",
  declare_source:
    "the governance action in `workspace/declare_source` (a proposal type), not a tool",
  send_message:
    "an ABSTRACT INTENT (routing axis over the verb catalog), not a tool — the concrete verb is vendor-keyed, e.g. `gmail_send`",
  generate_media:
    "an ABSTRACT INTENT (routing axis over the verb catalog), not a tool — the concrete verb is vendor-keyed, e.g. `fal_generate_image`",
  set_title:
    "a document patch op (an `ops[]` entry of update_document, or of POST /documents/{id}/patch), not a tool",
  set_scope:
    "a document patch op (an `ops[]` entry of update_document) setting a living document's scope, not a tool",
  set_refresher:
    "a document patch op (an `ops[]` entry of update_document) binding a living document's refresher, not a tool",
  create_design:
    "a design op (an `ops[]` entry of the builtin verb design.apply, run through run_capability) making a new design, not a tool",
  update_frame:
    "a design op (an `ops[]` entry of the builtin verb design.apply) renaming, moving or resizing a frame, not a tool",
  update_block:
    "a design op (an `ops[]` entry of the builtin verb design.apply) setting a block's props, not a tool",
  set_span:
    "a design op (an `ops[]` entry of the builtin verb design.apply) setting a block's column span at one width class, not a tool",
  set_start:
    "a design op (an `ops[]` entry of the builtin verb design.apply) setting the column a block starts at, at one width class, not a tool",
  set_hide:
    "a design op (an `ops[]` entry of the builtin verb design.apply) hiding a block at one width class, not a tool",
  search_web:
    "an ABSTRACT INTENT (routing axis over the verb catalog), not a tool — the concrete verb is vendor-keyed, e.g. `exa_search`; agents search with the builtin web.search through run_capability",
  update_run:
    "a run tool of the pod's AI (`LONG_RUN_FLOOR` in @synap/playbooks): a playbook run writes its OWN session with it; a name a playbook's `tools` lists, not a door tool",
  post_in_room:
    "a run tool of the pod's AI (`LONG_RUN_FLOOR` in @synap/playbooks): a playbook run posts in its OWN room with it; a name a playbook's `tools` lists, not a door tool",
  get_brand_kit:
    "a run tool of the pod's AI (`LONG_RUN_FLOOR` in @synap/playbooks): a playbook run reads the brand kit with it; a name a playbook's `tools` lists, not a door tool",
  focus_session:
    "a session's subject type, and the prefix of its events (`focus_session.transition.completed`), not a tool",
  propose_reaction:
    "a cleanup pack action (`CLEANUP_PACK_ACTIONS`, @synap-core/types/pod-hygiene), an item of the builtin verb pod_hygiene.propose_pack run through run_capability, not a tool",
  link_use:
    "a pod health metric key (`work.link_use`, services/health/metrics), read through synap_diagnose type work, not a tool",
};

/** Human door name for the closing note. Product copy, not a domain token. */
const DOOR_LABEL: Record<SkillDoor, string> = {
  "pod-mcp": "Synap MCP",
  "cp-connector": "claude.ai Synap connector",
};

/** The pod MCP tool a taught token names, or `null` when it names none. */
export function resolveTaughtToolToken(token: string): string | null {
  if (isPodToolName(token)) return token;
  if (isPodToolName(`synap_${token}`)) return `synap_${token}`;
  const teachers = Object.entries(toolTeachingKeys())
    .filter(([, keys]) => keys.includes(token))
    .map(([tool]) => tool);
  // An ambiguous alias (two tools teach it) resolves to neither: guessing would
  // hand the agent the wrong tool with full confidence.
  return teachers.length === 1 ? teachers[0]! : null;
}

/** A tool-shaped token: `synap_*` or any snake_case identifier. */
const TOKEN_RE = /\b(?:synap_[a-z0-9_]+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g;

const MISSING_MARK = "†";

/**
 * The fence labels of code the reader copies. A block with no label, or with
 * another one, is read as prose: that is how skills show a tool call.
 */
const CODE_LABELS = new Set(
  "js jsx mjs ts tsx html css sql bash sh shell zsh http yaml yml toml xml python py graphql".split(
    " "
  )
);
/** In these only a line's `//` comment is prose ("// then attach_facet {…}"). */
const JSON_LABELS = new Set(["json", "jsonc", "json5"]);

const FENCE_RE =
  /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+\.)[ \t]+)?(`{3,}|~{3,})(.*)$/;

/** The skill in pieces, in order: prose to render, code to leave. */
function proseOf(text: string): Array<{ prose: boolean; text: string }> {
  const parts: Array<{ prose: boolean; text: string }> = [];
  const push = (prose: boolean, piece: string) => {
    const last = parts.at(-1);
    if (last?.prose === prose) last.text += piece;
    else parts.push({ prose, text: piece });
  };
  let open: { fence: string; label: string } | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    const [, fence, info = ""] = FENCE_RE.exec(line.trimEnd()) ?? [];
    if (!open) {
      push(true, line);
      if (fence && !info.includes("`")) {
        const label = info.trim().split(/\s/)[0]!.toLowerCase();
        open = { fence, label };
      }
    } else if (fence?.startsWith(open.fence) && !info.trim()) {
      open = null;
      push(true, line);
    } else if (JSON_LABELS.has(open.label)) {
      const comment = /(?:^|\s)\/\//.exec(line)?.index ?? line.length;
      push(false, line.slice(0, comment));
      push(true, line.slice(comment));
    } else push(!CODE_LABELS.has(open.label), line);
  }
  return parts;
}

/** Where a sentence ends: its stop, an empty line, or the next list item, heading or row. */
const SENTENCE_END_RE =
  /[.!?][)"'*`]*\s|\n[ \t]*\n|\n(?=[ \t]*(?:[-*+#|>]|\d+\.))/g;

/** The words that say a sentence is about what a cell sends its host. */
const CELL_SPEECH_RE = /SynapWidget|\bmutate\b|\b(?:cell|frame)['’]s\b/;

/**
 * Whether a name in this sentence is not the tool it looks like:
 *   - a cell's own write (the frame contract's list), in a sentence about a cell;
 *   - on the pod's own door, an old name in a sentence that also names the tool
 *     it stands for: it explains the old name ("`synap_list_widgets` is the old
 *     name of `synap_list_cells`").
 */
function keptAsWritten(
  token: string,
  taught: string,
  sentence: () => string,
  door: SkillDoor
): boolean {
  if (isCellBridgeWriteOp(token) && CELL_SPEECH_RE.test(sentence()))
    return true;
  const now = canonicalToolName(taught);
  if (door !== "pod-mcp" || now === taught) return false;
  const names: readonly string[] = sentence().match(TOKEN_RE) ?? [];
  return names.includes(now) || names.includes(now.replace(/^synap_/, ""));
}

/**
 * Rewrite a skill body (or brief) for the door serving it. A token the door has
 * becomes its door name; a token the door lacks keeps its pod name, gains `†`, and
 * is listed in a closing note that says what to do instead. Unresolvable tokens
 * (relation types, field names) and code examples are left exactly as written.
 */
export function renderSkillForDoor(text: string, door: SkillDoor): string {
  const missing = new Map<string, string>();
  const out = proseOf(text)
    .map((part) =>
      part.prose ? rewriteTokens(part.text, door, missing) : part.text
    )
    .join("");
  if (missing.size === 0) return out;
  // Reasons name tools too ("add the field through define_kind"): render them for
  // the same door, so the note never re-teaches a dead name.
  const lines = [...missing].map(
    ([tool, why]) => `- \`${tool}\` — ${rewriteTokens(why, door, new Map())}`
  );
  return `${out}\n\n---\n**Door note (${DOOR_LABEL[door]}):** ${MISSING_MARK} marks a tool this door does not have. Do not call it; ask the user to do that step in the Synap app, or say which step needs a door that has it.\n${lines.join("\n")}\n`;
}

function rewriteTokens(
  text: string,
  door: SkillDoor,
  missing: Map<string, string>
): string {
  const ends = [...text.matchAll(SENTENCE_END_RE)].map((m) => m.index);
  const sentenceAt = (at: number) =>
    text.slice(
      ends.filter((e) => e < at).at(-1) ?? 0,
      ends.find((e) => e >= at)
    );
  return text.replace(TOKEN_RE, (token, at: number) => {
    const isOnly = IS_ONLY_TOOL_TOKENS[token];
    if (isOnly) {
      missing.set(token, isOnly);
      return `${token}${MISSING_MARK}`;
    }
    const taught = resolveTaughtToolToken(token);
    if (!taught || keptAsWritten(token, taught, () => sentenceAt(at), door)) {
      return token;
    }
    // An old name (an alias) is unlisted on the pod's own door: taught there
    // as the tool it stands for. The connector keeps its frozen name.
    const podTool = door === "pod-mcp" ? canonicalToolName(taught) : taught;
    const name = toolNameOnDoor(podTool, door);
    if (name) return name;
    missing.set(podTool, `not on ${DOOR_LABEL[door]}`);
    return `${podTool}${MISSING_MARK}`;
  });
}

/** The agent type whose door renames tools (mcp-redeem.ts owner floor, api-keys.ts z.literal). */
const CP_CONNECTOR_AGENT_TYPE = "claude-web";

/**
 * Which `/mcp` door is serving, from the acting agent's `agentType`: the CP
 * connector's key reads `pod__*` names, every other agent the pod's own names.
 * Hub REST callers (the IS, the CLI, Raycast commands, scripts) read the source
 * text and never come here — the Raycast REST door that renamed tools for the
 * extension's own AI tools was retired with them (2026-10-21, decision B1).
 */
export function skillDoorFor(agentType: string | null | undefined): SkillDoor {
  return agentType === CP_CONNECTOR_AGENT_TYPE ? "cp-connector" : "pod-mcp";
}
