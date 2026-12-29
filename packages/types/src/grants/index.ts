/**
 * `@synap-core/types/grants` — what one credential may touch.
 *
 *  - `grammar`  — the permission grammar + matcher (the backend enforces it;
 *                 mirrored byte-for-byte in `@synap/governance-policy/grants`).
 *  - `catalog`  — the subjects × actions a UI offers, worded by the vocabulary.
 *  - `draft`    — the value a selector edits (= the mint wire shape) and its ops.
 *  - `summary`  — the read-only rendering model.
 *  - `presets`  — roles: built-in presets and the person's stored roles.
 *  - `agent`    — an agent's capability allowlist, edited as a grant.
 *  - `sections` — how an editor groups, describes and counts the subjects.
 *  - `holder`   — what a holder (agent, app, key) may do, in one reading.
 *  - `listed`   — a listed grant back into the editor, keeping its lineage.
 *  - `algebra`  — cover, meet and containment of grants, exact against `permits`.
 *  - `key-uses` — where a key is used, and the scopes derived from it.
 *  - `key-draft`— the New key page's model: sections, review, validation, mint.
 *  - `access-levels` — families (Records, Content, Work, Activity, Decide) at one level.
 *  - `key-steps` — where a key acts, who holds it, which templates work there.
 *  - `pod-wide` — the one rule for an app's pod-wide reads, and its words.
 *  - `reach`    — where a grant reaches: ONE explicit `Place`, parsed once.
 *  - `access-model` — per tier, what and where; the ONE access sentence.
 *  - `app-access` — an app connection's v2 access (what + where), its lift
 *                 from the old pairs, and the grant scopes it makes.
 *  - `access-areas` — areas (Records … Secrets) at None / See / Change /
 *                 Full, each with its source; the ceiling clip; a change in words.
 *  - `access-matrix` — every holder × every area, and "who can … ?".
 *  - `permission-label` — one permission in words (consent, editor, refusals).
 *  - `access-request` — a refusal as ONE request that widens the existing key:
 *                 its permissions, its lines per area, Allow's grants.
 *  - `member-roles` — a person's role (Owner, Admin, Editor, Viewer) as access.
 *  - `team-roles` — a role given to people: its base, its acts and answers.
 *
 * Pure and dependency-free: browser, Electron, landing, Node and CLI.
 */
export * from "./grammar.js";
export * from "./catalog.js";
export * from "./draft.js";
export * from "./summary.js";
export * from "./presets.js";
export * from "./agent.js";
export * from "./sections.js";
export * from "./holder.js";
export * from "./listed.js";
export * from "./algebra.js";
export * from "./key-uses.js";
export * from "./key-draft.js";
export * from "./access-levels.js";
export * from "./key-steps.js";
export * from "./pod-wide.js";
export * from "./reach.js";
export * from "./access-model.js";
export * from "./access-ask.js";
export * from "./app-access.js";
export * from "./app-access-consent.js";
export * from "./access-areas.js";
export * from "./access-matrix.js";
export * from "./permission-label.js";
export * from "./access-request.js";
export * from "./member-roles.js";
export * from "./team-roles.js";
