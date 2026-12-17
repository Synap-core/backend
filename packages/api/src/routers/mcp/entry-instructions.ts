/**
 * The MCP `instructions` for an ENTRY key (V1 D4) — the reflexes, worded for
 * the tools that key lists (`ENTRY_TOOLS`).
 *
 * `skills/synap/reflexes.md` stays the canonical reflexes for every other
 * door (legacy and builder keys, the IS baseline, the CP connector). It names
 * tools an entry key cannot see (`remember_fact`, the track tools,
 * `evaluate_session`, `set_*_focus`, `list_profiles`, `list_capabilities`), and
 * an agent told to call a tool it is not listed will either fail or guess. So
 * an entry key gets this shorter text instead: the same loop, entry tools only,
 * plus the one way to reach the rest (`load_skill('tools:<group>')`).
 *
 * Pinned by `instructions-entry.test.ts`: every tool stem named here is an
 * entry tool (derived from `tools.list()` and `ENTRY_TOOLS`), the group list is
 * the live one, and the text fits the same budget as the full reflexes.
 */

import { BUILDER_REF } from "./tool-profiles.js";
import { callToolNote, loadSkillCall, toolGroupList } from "./tool-guidance.js";

export const ENTRY_REFLEX_PROSE = [
  "The user's Synap pod: source of truth. Tool names below are stems; your door may prefix them (`synap_ask`).",
  "",
  // A link to read is the `web.read` capability (1ad78b69).
  "1. **Recall first.** `get_*` a known id, else `ask`; a link: capability `web.read`.",
  "2. **Capture as you go.** A decision, learning, pain (`finding`), win (`proof-point`), fact or task: `capture` it when it happens.",
  "3. **Orient once.** `orient`: pending review, open sessions, goals, actions.",
  "4. **Work in a session.** `start_session` (+ goal `trackId`: `list_tracks`, else `start_track`) or resume (`get_session`; playbook `templateId`); 2-5 `criteria`; advance `currentStage` with `update_session`; person-only: `owner:'human'` slot + `blockedReason` + `ask` (confirm/choose with 1 `recommended`/form/act/provide), then `wait_for_answer`; post progress, questions and results in its room (`post_message` to `session.channelId`); your own chat may repeat them (`Q-<id8>`); chat answer: `relay_answer`, words verbatim; PR = outcome `pr-<repo>-<n>` (`ref.url`); close open asks, `complete_session`.",
  // No room for "hand over `reviewSetUrl`" here (+26 bytes): the HTTP door
  // fits grounding to the FULL reflexes' budget, and this text must leave
  // that much room (instructions-entry.test.ts). The reply field and the
  // writes skill (`writes`, below) teach it.
  "5. **`proposed` is success**: go on, never retry. `pending`: retry the same call, it runs once.",
  // The same words `synap_load_skill`'s description and `synap_orient`'s
  // `yourTools` use (`tool-guidance.ts`): a client that drops `instructions`
  // still reads them there.
  `6. **More tools.** Unlock a group with \`${loadSkillCall("load_skill")}\`: ${toolGroupList("`")}, or \`${BUILDER_REF}\` for all. ${callToolNote("call_tool", "`")}`,
  "",
  "Depth: `load_skill` `system/synap/concepts`, `work-model`, `focus-sessions`, `hand-off`, `from-intent`, `writes`, `catalog`.",
].join("\n");
