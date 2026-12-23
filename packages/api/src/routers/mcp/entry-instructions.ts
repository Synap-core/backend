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
 * Since R5 P3 (founder 17 Dec 2026) both texts are the same four lines; the
 * entry text adds the group list and `call_tool`, the one way an entry key
 * reaches the rest.
 *
 * Pinned by `instructions-entry.test.ts`: every tool stem named here is an
 * entry tool (derived from `tools.list()` and `ENTRY_TOOLS`), the group list is
 * the live one, and the text fits the same budget as the full reflexes.
 */

import { BUILDER_REF } from "./tool-profiles.js";
import { callToolNote, loadSkillCall, toolGroupList } from "./tool-guidance.js";

export const ENTRY_REFLEX_PROSE = [
  // The first sentence is replaced per pod by its purpose line
  // (`composeInstructions`, `podScopeText`).
  "The user's Synap pod: source of truth. Tool names below are stems; your door may prefix them (`synap_ask`).",
  "",
  // Four lines (R5 P3): purpose, recall, `proposed`, where the next move is.
  // A link to read is the `web.read` capability (1ad78b69).
  "1. **Recall first.** `get_*` a known id, else `ask`, before you create; a link: capability `web.read`.",
  "2. **`proposed` is success**: it waits for the person, else it is done; never retry; hand over `reviewSetUrl`.",
  // The session loop rides in `start_session`'s reply (`session-work-loop.ts`).
  "3. **First ask yourself: which thing is this about, what state is it in, what is the next state?** Reuse. One small thing: start it. A project, a goal or several works: show the plan, wait for one yes, file it (`from-intent`). Multi-step work: `start_session`; for a goal (TRACK): `list_tracks`, else `start_track`, then `start_session` + `trackId`. Its reply (`workLoop`) and any refusal name your next move.",
  "",
  // The same words `synap_load_skill`'s description and `synap_orient`'s
  // `yourTools` use (`tool-guidance.ts`): a client that drops `instructions`
  // still reads them there. An entry key needs them here: it lists no other
  // group's tools.
  `More tools: unlock a group with \`${loadSkillCall("load_skill")}\`: ${toolGroupList("`")}, or \`${BUILDER_REF}\` for all. ${callToolNote("call_tool", "`")} Guides: \`load_skill\` \`catalog\`; the words: \`system/synap/concepts\`.`,
].join("\n");
