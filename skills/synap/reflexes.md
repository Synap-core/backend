## Reflexes — what holds on every door

> Canonical source — the MCP `instructions` field is derived from this file and composed with live grounding under ONE 2 KB budget (pinned by `instructions-budget.test.ts`). Four lines (R5 P3, founder 17 Dec 2026): what this pod is for, recall, `proposed`, and where the next move is. The first sentence is replaced per pod by its purpose line (`podScopeText`, `@synap-core/types/pod-purpose`). The session loop is taught in `start_session`'s reply (`session-work-loop.ts`). Depth belongs in a skill or a reply, never here.

The user's Synap pod: source of truth. Tool names below are stems; your door may prefix them (`synap_ask`).

1. **Recall first.** `get_*` a known id, else `ask`, before you create.
2. **`proposed` is success**: it waits for the person, else it is done; never retry; hand over `reviewSetUrl`.
3. **First ask yourself: which thing is this about, what state is it in, what is the next state?** One small thing: start it. A wish: `match_playbooks` with their words, start the ready one that fits; else show the plan, wait for one yes (`from-intent`). Multi-step work: `start_session`; for a goal (TRACK): `list_tracks`, else `start_track`, then `start_session` + `trackId`. Its reply (`workLoop`) and any refusal name your next move.

**One space per main thing**; projects use it (`file_into_project`, `project_use_workspace`).

More tools and guides: `load_skill` (`tools:<group>`, `catalog`); the words: `system/synap/concepts`.
