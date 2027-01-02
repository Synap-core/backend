/**
 * ROLES — named, reusable grants: `{ id, name, description, grant }`. The
 * built-in ones are GRANT_PRESETS; a person's own are stored (`grantRoles.*`,
 * `stored: true`). Every picker reads both through the same `GrantRole` type,
 * so a preset and a stored role render, apply and mint the same way.
 *
 * A preset carries PERMISSIONS (and, if it says so, narrowing). Applying one
 * keeps the draft's own lifetime and narrowing unless the preset sets them —
 * choosing "Read-only site" must not silently undo "only the Brand space".
 */

import {
  EMPTY_GRANT_DRAFT,
  normalizeGrantPermissions,
  toGrantMintInput,
  type GrantDraft,
  type GrantMintInput,
} from "./draft.js";
import { parsePermission } from "./grammar.js";
import { GRANT_SUBJECT_CATALOG, isQualifiedGrantSubject } from "./catalog.js";
import type { KeyUseId } from "./key-uses.js";
import type { KeyScope } from "./access-levels.js";

/**
 * "Normal" (called "AI — read & propose" until 19 Dec 2026) — the limits every
 * NEW AI agent starts with (founder
 * Option A, 2026-10-11): read everything, create and change anything, never
 * delete, never approve, no secret reads (it may store one it holds), keys,
 * space administration or governance.
 * Its writes still follow the review rules (ask first by default).
 *
 * Built from two subject lists, each pinned to its real source by the api
 * tripwire `__tripwires__/ai-preset.tripwire.test.ts` — this package cannot
 * import them (it is the published leaf: it depends on no backend package):
 *  - READS: every subject the access layer's read hook knows
 *    (`api/src/access/grant-read.ts` GRANT_READ_SPECS), minus AI_PRESET_EXCLUSIONS.
 *  - WRITES: create/update on every subject a governed write door
 *    (`governance-policy` GATE_WRITE_DOORS) creates or updates, minus the
 *    exclusions. A new door or read subject fails the tripwire until it is
 *    added here or excluded with its reason.
 *
 *  - VERBS: the non-destructive gate verbs an agent uses daily (AI_GATE_VERBS),
 *    each named — a bare subject never covers one.
 *
 * Never delete, archive, merge, purge or approve: a bare subject would cover
 * delete, so every pattern names its verb. Subjects are in the grammar's
 * spelling (`session`, `relation_def`, `view.update_content`); every refusing
 * layer folds a door name to it through governance-policy `grantRequestKey`.
 */
export const AI_READ_SUBJECTS = [
  "agent",
  "artifact",
  "automation",
  "cell",
  "channel",
  "command",
  "document",
  "entity",
  "event",
  "facet",
  "feed",
  "inbox",
  // What is installed on the person's computers (installations, 0409;
  // reconciliation f75fbb48 §3.2): an agent reads its computer's tools and
  // services; it never writes what a computer observed (only the computer's
  // own `host.runner` key does).
  "installation",
  // The Library's groups (grant-read.ts). Reading them is what
  // `library.organize` (AI_GATE_VERBS, always a proposal) works from.
  "library",
  "link",
  "messaging",
  "notification",
  "playbook",
  "preference",
  "project",
  "proposal",
  "relation",
  "relation_def",
  "renderer",
  "role",
  "session",
  "share",
  // The runs of a box skill (box_runs, grant-read.ts): an agent that writes a
  // skill reads how its runs went.
  "skill",
  "source",
  "tool",
  "track",
  "view",
  "widget",
] as const;

/** Subject → the create/update verbs an AI holds on it by default. */
export const AI_WRITE_SUBJECTS: Readonly<
  Record<string, readonly ("create" | "update")[]>
> = {
  // An installed agent template's update (`agentTemplate/update`): an AI may
  // ask; the door is disruptive, so it proposes, and a change of `wake` or
  // `harness` always proposes.
  agent_template: ["update"],
  artifact: ["create"],
  automation: ["create", "update"],
  capability: ["create"],
  cell: ["create", "update"],
  document: ["create", "update"],
  entity: ["create", "update"],
  facet: ["update"],
  link: ["create"],
  playbook: ["create", "update"],
  playbook_run: ["update"],
  profile: ["create"],
  project: ["create", "update"],
  property_def: ["create", "update"],
  relation: ["create", "update"],
  relation_def: ["create"],
  // Store a credential the agent already holds (`POST /vault/secrets`, S4
  // 2026-10-20). Never `vault.read`: it never reads one back.
  secret: ["create"],
  session: ["create", "update"],
  skill: ["create", "update"],
  track: ["create", "update"],
  view: ["create", "update"],
};

/**
 * The rest of the INSIDE class an AI holds (founder, 17 Dec 2026: "the AI does
 * everything inside the pod"): the writes the optimistic pod's `@internal` row
 * opens beyond create and update. A soft delete or an archive that keeps its row
 * (Undo restores it), a new space, switching an automation on, a standing rule.
 * The KEY never decides whether these apply: governance (the pod's mode) does.
 * Optimistic applies them, Careful proposes them. A purge, a hard delete, an
 * outward send and every admin act stay out of the preset
 * (AI_PRESET_EXCLUSIONS); a connect, share or member act is held and asks in
 * every mode (AI_PRESET_ALWAYS_ASKS).
 *
 * Kept equal to the inside class by a tripwire, not derived: this package
 * cannot import `@synap/governance-policy` (a build cycle).
 * `ai-preset.tripwire.test.ts` checks that every `INTERNAL_CLASS_EVENT_KEYS` door
 * is held, at the key grant and at the agent capability rung alike.
 */
export const AI_INSIDE_VERBS: readonly string[] = [
  // `entities.delete` is the SOFT delete (`deletedAt`, restorable); the
  // permanent delete is a pod admin's (`adminDelete`), never a key's.
  "entity.*.delete",
  "entity.*.restore",
  // A document's soft delete (`document/delete`, `deleted_at`, recoverable 30
  // days): `destroy-soft` reach, so the @internal class opens it and the key
  // holds it like `entity.*.delete`; governance decides, and an agent's is
  // always a proposal (`forcePropose`).
  "document.delete",
  "automation.activate",
  "automation.archive",
  "playbook.archive",
  "rule.create",
  "rule.update",
  "workspace.archive",
  "workspace.create",
];

/**
 * The marketplace, asked for by name at `POST /capabilities/execute` (F2,
 * permission wave 19 Dec 2026): search it (a read of the catalog), and ask to
 * install from it (an agent's install ALWAYS files a proposal). What lets an
 * AI grow the pod instead of answering "I can't". The permission IS the verb
 * id; the Hub fence admits exactly these by name for a limited key
 * (`FENCED_RAW_VERBS`, api `access/grant-door-fence.ts`).
 */
export const AI_MARKET_VERBS: readonly string[] = [
  "market.install",
  "market.search",
];

/**
 * Searching the web, asked for by name like the marketplace verbs (founder, 28
 * Dec 2026: a default for every AI, so it looks instead of answering from
 * memory). It writes nothing. The search runs the person's own provider under
 * that provider's own gate; with none installed it answers what to add.
 * Opening a page the AI names (`web.read`) is not in it.
 */
export const AI_WEB_VERBS: readonly string[] = ["web.search"];

/**
 * The gate verbs (not read/create/update/delete) an AI holds by default:
 * "change anything" (founder Option A), minus every destructive, approving,
 * access-widening or administrative verb, which AI_PRESET_EXCLUSIONS names.
 * The inside class's own gate verbs are AI_INSIDE_VERBS.
 * Rejecting a proposal is in (an agent withdraws or discards its own work);
 * approving never is.
 */
export const AI_GATE_VERBS: readonly string[] = [
  "a2ai.join",
  "artifact.set_state",
  "bento.arrange",
  "capability.attach",
  "capability.renderer_set",
  "cell.define",
  "channel.create_branch",
  "context.link",
  "document.section_update",
  "document.session_narrative_update",
  "document.refresher_section_update",
  "entity.*.renderer_set",
  // A lifecycle status move (the moveStatus door): reversible, and the door
  // floors done/lost and humanOnly options on its own.
  "entity.*.transition",
  "facet.attach",
  "facet.detach",
  // Propose how to organise the person's Library (always a proposal).
  "library.organize",
  ...AI_MARKET_VERBS,
  ...AI_WEB_VERBS,
  // Ask to import a messaging account's history (founder, 2026-11-03): a
  // proposal by default, run only once the person approves it.
  "messaging.import_history",
  "playbook.promote",
  "playbook.run",
  "proactive.recap",
  "profile.renderer_set",
  "project.file_entities",
  "project.instantiate_from_playbook",
  "project.spawn_from_session",
  "proposal.reject",
  "view.update_content",
  "whiteboard.place",
  // Change shapes already on a board (a proposal by default); removing them
  // (`whiteboard.delete_shapes`) is excluded below.
  "whiteboard.update_shapes",
  "widget.register",
];

/**
 * What an AI holds that ALWAYS asks the person (founder decision 2, permission
 * wave 19 Dec 2026: "connect, share and member acts by an AI: always a
 * proposal the person approves, never a refusal"). Before, these were
 * AI_PRESET_EXCLUSIONS: out of the grant means refused before governance
 * could propose, which is what produced "I can't". The KEY now holds them;
 * a governance floor no rule, mode or pod switch can widen (governance-policy
 * ADMIN_ACTIONS, HUMAN_GATE_EVENT_KEYS) makes every one a proposal. The api
 * tripwire `ai-preset.tripwire.test.ts` pins both: each is held at the key
 * grant and the capability rung, and each of its doors has a non-widenable
 * floor even on an optimistic pod. Keyed `<subject>.<action>` in the grant
 * grammar; the value says what the person approves.
 */
export const AI_PRESET_ALWAYS_ASKS: Readonly<Record<string, string>> = {
  // Connecting.
  "app.connect": "Access: what an app may reach is a person's approval.",
  "channel.bind": "Connects the pod to an outside service.",
  "channel.unbind": "Disconnects the pod from an outside service.",
  "channel.create_external": "Connects the pod to an outside service.",
  // Sharing.
  "share.create": "Sharing exposes a record to guests: an access decision.",
  "relation.expose": "Access: widens who may see a record.",
  "profile.grant_access": "Access: shares a kind with another space.",
  "profile.change_scope":
    "Access: changes which spaces see a kind and its records.",
  // Members.
  "project_member.create":
    "Membership: widens who may read across a project's spaces.",
  "workspace_member.add": "Membership: adds someone to a space.",
  "workspace_member.remove": "Membership: removes someone from a space.",
  "workspace_member.update_role": "Membership: changes someone's role.",
  // Personalities (founder decision 689e87e9, 22 Dec 2026): what an agent
  // wears is prompt text every agent that wears it follows. Floored at
  // HUMAN_GATE_EVENT_KEYS; archiving one stays out of the preset (refused at
  // the key, still filed as a proposal by its door).
  "personality.create":
    "A personality shapes how an agent behaves: a person's approval.",
  "personality.update":
    "A personality shapes how an agent behaves: a person's approval.",
  // A credential on a tool (founder, 1 Jan 2027). Floored at ADMIN_ACTIONS.
  "tool.bind_credential":
    "Credentials: a tool may then act with one of the person's secrets.",
  "tool.unbind_credential":
    "Credentials: a tool stops acting with one of the person's secrets.",
};

/**
 * The always-ask acts as the 19 Dec 2026 widening added them, FROZEN: a
 * widening never changes once shipped (stored copies are matched against it),
 * so acts added to {@link AI_PRESET_ALWAYS_ASKS} later come in their own
 * widening below.
 */
export const AI_ALWAYS_ASKS_19_DEC: readonly string[] = [
  "app.connect",
  "channel.bind",
  "channel.unbind",
  "channel.create_external",
  "share.create",
  "relation.expose",
  "profile.grant_access",
  "profile.change_scope",
  "project_member.create",
  "workspace_member.add",
  "workspace_member.remove",
  "workspace_member.update_role",
];

/** The always-ask acts of the 22 Dec 2026 widening (decision 689e87e9). */
export const AI_ALWAYS_ASKS_22_DEC: readonly string[] = [
  "personality.create",
  "personality.update",
];

/** The always-ask acts of the 1 Jan 2027 widening: credentials on tools. */
export const AI_ALWAYS_ASKS_1_JAN: readonly string[] = [
  "tool.bind_credential",
  "tool.unbind_credential",
];

/**
 * A grant held by a PERSON (a key whose holder is not an agent, and no app's)
 * never holds the acts that always ask (review of #2225, founder rule "never
 * widen anyone silently"). They ask only because governance floors an AGENT
 * principal's write into a proposal; a person's own key takes the person's
 * path and would RUN them. So picking Normal for a person's own key gives
 * Normal without them (refused, as before the permission wave), at the one
 * grant write door (`GrantRepository.attachMany`). Only an act NAMED exactly
 * is left out: a wildcard a person chose on purpose (`*` in a space) keeps
 * what it covers, and the editors offer no checkbox for any of these
 * (`GRANT_SUBJECT_CATALOG`), so only the AI preset names them.
 */
export function withoutAlwaysAsks(permissions: readonly string[]): string[] {
  return permissions.filter(
    (p) => !Object.hasOwn(AI_PRESET_ALWAYS_ASKS, p.trim())
  );
}

/**
 * What the AI preset leaves out on purpose, keyed `<subject>.<action>` as the
 * read hook / write door names it: real refusals, no ask opens them (keys,
 * secrets, providers, the agent's own limits, space administration, running
 * with the person's authority). The tripwire refuses an entry that names
 * nothing real, and checks each one is refused.
 */
export const AI_PRESET_EXCLUSIONS: Readonly<Record<string, string>> = {
  "whiteboard.delete_shapes":
    "Destroy: removes shapes from a person's whiteboard (and what they hold).",
  "vault.read":
    "Secrets: an AI reads a secret only through an explicit vault grant.",
  "vault.grant": "Secrets: widens who may use a secret.",
  "api_key.read": "Credentials.",
  "api_key.create": "Credentials: an AI never mints keys.",
  "api_key.update": "Credentials.",
  "ai_provider.create":
    "Sets where prompts are sent: a credential-shaped write.",
  "ai_provider.update":
    "Sets where prompts are sent: a credential-shaped write.",
  "agent.update_capabilities":
    "Governance: an AI never widens an agent's limits.",
  "session.grant_capability": "Access: widens what a session's agent may do.",
  "channel.merge_branch":
    "A merge: folds a branch's work back into its thread.",
  "channel.delete_external":
    "A delete: unlinking a conversation deletes it and its mirrored messages. An AI asks through the gate; the key grant never widens to it.",
  "capability.delete_credential":
    "A delete: removes a credential (a key or an account link). An AI asks through the gate; the key grant never widens to it.",
  "secret.delete":
    "A delete: removes one of the person's stored secrets. An AI asks through the gate; the key grant never widens to it.",
  "capability.add_credential":
    "A connection: a key a capability can act with. An AI asks through the gate; the key grant never widens to it.",
  "capability.update_credential":
    "A credential change: which key a capability acts with. An AI asks through the gate; the key grant never widens to it.",
  "connection.delete_account":
    "A delete: disconnects one of the person's accounts at the provider. An AI asks through the gate; the key grant never widens to it.",
  "messaging.delete_account":
    "A delete: disconnects the person's account at the provider. An AI asks through the gate; the key grant never widens to it.",
  "installation.request":
    "A commitment: install, update or removal steps run on the person's computer. An AI asks through the gate; the key grant never widens to it.",
  "workspace.update": "Space administration.",
  "workspace.adopt": "Space administration.",
  "workspace.restore": "Space administration.",
  "workspace.declare_source": "Space administration.",
  "workspace.bind_need":
    "Space administration: chooses the provider every run of the space uses.",
  "workspace.configure_public_projection":
    "Space administration: publishes a space.",
  // The RBAC roles of `routers/roles.ts` (who may do what): an admin act that
  // asks in every mode (founder, 17 Dec 2026), floored at rung 2.
  "role.create": "Role definitions are the permission table itself.",
  "role.update": "Role definitions are the permission table itself.",
  "automation.execute":
    "Authority: running a flow acts with the person's authority, beyond this agent's own limits.",
  "command.execute":
    "Authority: a command runs a stored flow with the person's authority.",
  "tool.create":
    "Authority: a tool is code other flows run with the person's authority.",
  "tool.update":
    "Authority: a tool is code other flows run with the person's authority.",
  "tool.set_auth_binding":
    "Credentials: chooses whose credential a tool runs with. An AI proposes it through the gate; the person's key grant never widens to it.",
  "tool.provision_webhook":
    "Credentials: mints or rotates the secret URL a provider posts to, and a rotate breaks the live integration.",
};

/**
 * What each widening of the AI preset ADDED, oldest first. Every key and
 * agent limit holds a COPY of the preset taken when it was made; the boot
 * upgrade (api `services/ai-preset-upgrade.ts`) moves a copy still equal to
 * any EARLIER version to the current one, and nothing a person touched. A
 * widening appends its own entry here: never edit an older one.
 */
export const AI_PRESET_WIDENINGS: readonly (readonly string[])[] = [
  // 17 Dec 2026 (finding af8320f0): the inside class.
  AI_INSIDE_VERBS,
  // 19 Dec 2026 (permission wave): the marketplace verbs (F2), and the
  // connect, share and member acts that always ask (decision 2). Frozen.
  [...AI_MARKET_VERBS, ...AI_ALWAYS_ASKS_19_DEC],
  // 22 Dec 2026 (decision 689e87e9): personality.create, personality.update,
  // which always ask (HUMAN_GATE_EVENT_KEYS).
  AI_ALWAYS_ASKS_22_DEC,
  // 28 Dec 2026 (decision f566dc16): search the web. Frozen.
  ["web.search"],
  // 1 Jan 2027: attach and detach a tool's credential, which always ask.
  AI_ALWAYS_ASKS_1_JAN,
];

const AI_READ_PROPOSE_PERMISSIONS: readonly string[] =
  normalizeGrantPermissions([
    ...AI_READ_SUBJECTS.map((s) => `${s}.read`),
    ...Object.entries(AI_WRITE_SUBJECTS).flatMap(([s, actions]) =>
      actions.map((a) => `${s}.${a}`)
    ),
    ...AI_GATE_VERBS,
    ...AI_INSIDE_VERBS,
    ...Object.keys(AI_PRESET_ALWAYS_ASKS),
  ]);

/** The preset id every surface and test names the AI default by. */
export const AI_READ_PROPOSE_ROLE_ID = "agent-read-propose";

/**
 * "Read & suggest" (founder, 19 Dec 2026, decision 1): reads, plus the
 * create and update writes the AI preset holds, the marketplace verbs
 * (AI_MARKET_VERBS: search it, ask to install) and the acts that always ask
 * (AI_PRESET_ALWAYS_ASKS: connect, share, members), and nothing else: no
 * other gate verb (no run, no transition), no inside-class act (no delete,
 * archive or new space). The last two are held so they become proposals,
 * never refusals (decision 2; an install from the market always proposes). Paired with the ask-first posture (`AGENT_ACCESS_PRESETS`),
 * so every change it makes is a proposal the person approves.
 * Its CONTENT is the backend lane's to tune (AI_PRESET_EXCLUSIONS still
 * applies: it is built from the same lists).
 */
export const AI_READ_SUGGEST_ROLE_ID = "agent-read-suggest";

const AI_READ_SUGGEST_PERMISSIONS: readonly string[] =
  normalizeGrantPermissions([
    ...AI_READ_SUBJECTS.map((s) => `${s}.read`),
    ...Object.entries(AI_WRITE_SUBJECTS).flatMap(([s, actions]) =>
      actions.map((a) => `${s}.${a}`)
    ),
    ...AI_MARKET_VERBS,
    ...AI_WEB_VERBS,
    ...Object.keys(AI_PRESET_ALWAYS_ASKS),
  ]);

export interface GrantRole {
  /** Stable id (a preset slug, or a stored role's uuid). */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly grant: GrantDraft;
  /** True for a role the person saved (`grantRoles.*`); absent for a preset. */
  readonly stored?: boolean;
  /**
   * Where a key made from it is used (`KEY_USES` ids). Absent = the role sets
   * no door (a role made for an agent's limits, or saved before uses existed):
   * the person picks them. A role used as a KEY TEMPLATE sets them, and its
   * lifetime is `grant.expiresInDays` like any role's.
   */
  readonly uses?: readonly KeyUseId[];
  /**
   * Where a key made from it works (step 1 of the New key page). Absent =
   * wherever its permissions work (`templateFitsScope` derives it).
   */
  readonly scopes?: readonly KeyScope[];
}

export const GRANT_PRESETS: readonly GrantRole[] = [
  {
    id: "read-only-site",
    name: "Read-only site",
    description: "Reads your records, documents and views. Changes nothing.",
    grant: { permissions: ["entity.*.read", "document.read", "view.read"] },
  },
  {
    id: AI_READ_PROPOSE_ROLE_ID,
    // Founder, 19 Dec 2026 (decision 1): the AI default is called Normal.
    name: "Normal",
    description:
      "Reads everything and creates or changes records, documents, sessions, links, views and kinds; runs playbooks and may reject a proposal. May store a credential it already holds, never read one. Archives, deletes with Undo and makes spaces like you would; never purges, never approves, and holds no keys or space settings; an AI on it asks you before it shares, changes members or connects an account. Your pod's mode decides which of its other writes ask you first.",
    grant: { permissions: AI_READ_PROPOSE_PERMISSIONS },
  },
  {
    id: AI_READ_SUGGEST_ROLE_ID,
    name: "Read & suggest",
    description:
      "Reads everything and suggests new or changed records, documents, sessions, links, views and kinds; may search the marketplace and ask to install from it, and asks before it shares, changes members or connects an account. Each one waits for your approval. Never deletes, archives, runs or approves.",
    grant: { permissions: AI_READ_SUGGEST_PERMISSIONS },
  },
  {
    id: "full-access",
    name: "Full access",
    description:
      "Everything you can do yourself, approving and deleting included. Still bounded by your own access.",
    grant: { permissions: ["*"] },
  },
];

/**
 * Names a preset was called before, by id: a key's stored grant label, or an
 * older pod's `accessName`, may still say them. Renamed on 19 Dec 2026.
 */
const LEGACY_PRESET_NAMES: Readonly<Record<string, string>> = {
  "AI — read & propose": AI_READ_PROPOSE_ROLE_ID,
};

/**
 * The built-in preset a NAME stands for (a device request's `accessName`, a
 * grant's label): its current name, or a name it was called before. The ONE
 * door for matching a preset by name; undefined for a name no preset has.
 */
export function grantPresetByName(
  name: string | null | undefined
): GrantRole | undefined {
  if (!name) return undefined;
  const id = LEGACY_PRESET_NAMES[name];
  return GRANT_PRESETS.find((p) => p.name === name || p.id === id);
}

/** Every catalog subject, read (`entity.*.read`, `document.read`, …). */
const READ_EVERY_CATALOG_SUBJECT: readonly string[] = normalizeGrantPermissions(
  GRANT_SUBJECT_CATALOG.filter((s) => s.actions.includes("read")).map((s) =>
    isQualifiedGrantSubject(s.subject)
      ? `${s.subject}.*.read`
      : `${s.subject}.read`
  )
);

/** The template id the dev loop's poster key is made from (CI, devbox). */
export const DEV_LOOP_POSTER_TEMPLATE_ID = "dev-loop-poster";

/**
 * KEY TEMPLATES — the built-in starting points of the New key page and of
 * `synap keys create --template <id>`: a role that also sets the doors
 * (`uses`) and a lifetime. A person's stored roles are templates too, with
 * whatever uses and lifetime they saved. Every one is a starting point: the
 * page edits it, and a CLI request may be narrowed, never widened past it.
 *
 * "Full access" stays (some doors refuse a scoped key, `GRANT_WRITE_DOOR_
 * UNSUPPORTED`), with the shortest lifetime. There is no AI template: an AI
 * is connected as an agent, with its own limits (`KEY_AGENT_DOOR`).
 */
export const KEY_TEMPLATES: readonly GrantRole[] = [
  {
    id: DEV_LOOP_POSTER_TEMPLATE_ID,
    name: "Dev loop poster",
    description:
      "Posts what happened (commits, builds, CI results) to the pod's activity. Reads nothing, changes nothing else.",
    grant: { permissions: ["event.create"], expiresInDays: 90 },
    uses: ["hub"],
    // An observation carries no project (finding 8809cc21).
    scopes: ["pod", "space"],
  },
  {
    id: "website-or-pod-app",
    name: "Website or pod app",
    description:
      "A site or app that shows your records, documents and views. Changes nothing.",
    grant: {
      permissions: ["entity.*.read", "document.read", "view.read"],
      expiresInDays: 90,
    },
    uses: ["hub"],
  },
  {
    id: "read-only",
    name: "Read-only",
    description: "Reads everything a key can be given. Changes nothing.",
    grant: { permissions: READ_EVERY_CATALOG_SUBJECT, expiresInDays: 90 },
    uses: ["hub", "mcp"],
  },
  {
    id: "full-access",
    name: "Full access",
    description:
      "Everything you can do yourself, approving and deleting included. For a door a narrower key cannot use yet.",
    grant: { permissions: ["*"], expiresInDays: 30 },
    uses: ["hub", "mcp"],
  },
];

/** A built-in key template by id. */
export function keyTemplate(id: string): GrantRole | undefined {
  return KEY_TEMPLATES.find((t) => t.id === id);
}

/**
 * The "AI assistant" card of the New key page: a DOOR, not a key (founder,
 * 2026-10-27, keys plan Decision 3). A person's key acts as the person; an AI
 * gets its own principal and limits by being connected as an agent.
 */
export const KEY_AGENT_DOOR = {
  id: "connect-agent",
  name: "An AI assistant? Connect it as an agent",
  description:
    "An agent gets its own limits and its writes follow your review rules. A key would act as you.",
} as const;

/** Apply a role: its permissions, plus any narrowing/lifetime it sets itself. */
export function applyGrantRole(draft: GrantDraft, role: GrantRole): GrantDraft {
  const next: { -readonly [K in keyof GrantDraft]: GrantDraft[K] } = {
    ...draft,
    permissions: normalizeGrantPermissions(role.grant.permissions),
  };
  if (role.grant.workspaceIds !== undefined)
    next.workspaceIds = role.grant.workspaceIds;
  if (role.grant.projectIds !== undefined)
    next.projectIds = role.grant.projectIds;
  if (role.grant.entityIds !== undefined) next.entityIds = role.grant.entityIds;
  if (role.grant.expiresInDays !== undefined)
    next.expiresInDays = role.grant.expiresInDays;
  return next;
}

/**
 * The stored role a mint should record as its lineage (`grant.roleId`): the
 * person's own role whose permissions the draft still equals. A preset, or a
 * draft edited away from every role, records none.
 */
export function grantRoleLineage(
  draft: GrantDraft,
  roles: readonly GrantRole[]
): string | undefined {
  const role = matchGrantRole(draft, roles);
  return role?.stored ? role.id : undefined;
}

/**
 * The role whose permissions equal the draft's (by value), if any. Compared
 * as SETS of canonical patterns: the canonical order ranks patterns by the
 * catalog, and patterns the catalog does not rank (gate verbs) tie, so the
 * same list stored in another order must still match.
 */
export function matchGrantRole(
  draft: GrantDraft,
  roles: readonly GrantRole[] = GRANT_PRESETS
): GrantRole | undefined {
  const mine = new Set(normalizeGrantPermissions(draft.permissions));
  const same = (perms: readonly string[]) => {
    const theirs = new Set(normalizeGrantPermissions(perms));
    return theirs.size === mine.size && [...theirs].every((p) => mine.has(p));
  };
  // A person's key made from a role that holds acts that always ask holds
  // the role without them (`withoutAlwaysAsks`): it is still that role.
  return (
    roles.find((r) => same(r.grant.permissions)) ??
    roles.find(
      (r) =>
        withoutAlwaysAsks(r.grant.permissions).length <
          r.grant.permissions.length &&
        same(withoutAlwaysAsks(r.grant.permissions))
    )
  );
}

/** The `grantRoles.create` / `.update` input (`id` added for an update). */
export interface GrantRoleInput {
  name: string;
  description?: string;
  grant: Omit<GrantMintInput["grant"], "label" | "roleId" | "presetId"> & {
    /** Omitted → the role sets no lifetime; a number → days; null → never. */
    expiresInDays?: number | null;
  };
}

/**
 * A draft saved as a role: its permissions, narrowing and lifetime choice —
 * the same projection a mint of it gets (`toGrantMintInput`), minus the
 * per-key label and lineage.
 */
export function toGrantRoleInput(
  name: string,
  description: string,
  draft: GrantDraft
): GrantRoleInput {
  const { grant, expiresInDays } = toGrantMintInput(draft);
  const { label: _label, ...rest } = grant;
  return {
    name: name.trim(),
    ...(description.trim() ? { description: description.trim() } : {}),
    grant: {
      ...rest,
      ...(expiresInDays !== undefined ? { expiresInDays } : {}),
    },
  };
}

/**
 * The full mint input for a key made from a role, as-is: its permissions AND
 * its narrowing and lifetime, plus `roleId` lineage for the person's own
 * stored role (never for a preset).
 */
export function grantMintFromRole(role: GrantRole): GrantMintInput {
  const input = toGrantMintInput(applyGrantRole(EMPTY_GRANT_DRAFT, role));
  if (role.stored) input.grant.roleId = role.id;
  return input;
}

/** What a NEW AI agent's `users.agent_metadata.capabilities` holds: the AI preset. */
export function aiDefaultCapabilities(): string[] {
  return [...AI_READ_PROPOSE_PERMISSIONS];
}

/**
 * The grant an AGENT's key carries, from the agent's one limit — its stored
 * capabilities (`users.agent_metadata.capabilities`):
 *  - `[]`, `*` or the legacy `*.*` → `["*"]`: full access, as before;
 *  - otherwise the patterns that parse, plus a read of every AI read subject —
 *    an agent reads what its person reads (AGENT_ALWAYS_ALLOWED), so its
 *    capabilities never bound reads and its key must not either.
 * A pattern that does not parse is left out (`dropped`) — the key is narrower
 * than the stored list, never wider.
 */
export function agentKeyGrantPermissions(
  capabilities: readonly string[] | null | undefined
): { permissions: string[]; dropped: string[] } {
  const caps = (capabilities ?? []).map((c) => c.trim()).filter(Boolean);
  if (caps.length === 0 || caps.includes("*") || caps.includes("*.*"))
    return { permissions: ["*"], dropped: [] };
  const valid: string[] = [];
  const dropped: string[] = [];
  for (const c of caps) {
    try {
      parsePermission(c);
      valid.push(c);
    } catch {
      dropped.push(c);
    }
  }
  return {
    permissions: normalizeGrantPermissions([
      ...AI_READ_SUBJECTS.map((s) => `${s}.read`),
      ...valid,
    ]),
    dropped,
  };
}

// ─── Agent access presets: the one choice for every agent ───────────────

/**
 * How much an AI may do, as ONE choice (founder, 19 Dec 2026, decision 1:
 * "one way for all agents, base defaults, override by exception"). Each is a
 * built-in role (its grant, the single limit of the AI's key) plus a posture
 * (how its writes land, `applyAgentPosture`):
 *  - `normal` — the AI default, pre-selected: Normal's grant, the pod's mode
 *    decides what asks (no posture);
 *  - `ask-first` — Normal's grant, and every change asks first;
 *  - `read-suggest` — reads, and suggestions that each wait for approval.
 * Full access is never one of these: it is offered only for a person's own
 * key, never to an AI on first connect.
 */
export const AGENT_ACCESS_PRESET_IDS = [
  "normal",
  "ask-first",
  "read-suggest",
] as const;
export type AgentAccessPresetId = (typeof AGENT_ACCESS_PRESET_IDS)[number];

/** The posture a preset sets (the `ask-first` posture, or none). */
export type AgentAccessPosture = "ask-first" | null;

export interface AgentAccessPreset {
  readonly id: AgentAccessPresetId;
  /** The built-in role (`GRANT_PRESETS`) whose grant it gives. */
  readonly roleId: string;
  /** How its writes land: `ask-first`, or null to follow the pod's mode. */
  readonly posture: AgentAccessPosture;
}

export const AGENT_ACCESS_PRESETS: readonly AgentAccessPreset[] = [
  { id: "normal", roleId: AI_READ_PROPOSE_ROLE_ID, posture: null },
  { id: "ask-first", roleId: AI_READ_PROPOSE_ROLE_ID, posture: "ask-first" },
  {
    id: "read-suggest",
    roleId: AI_READ_SUGGEST_ROLE_ID,
    posture: "ask-first",
  },
];

/** The preset an AI starts on, pre-selected wherever one is chosen. */
export const DEFAULT_AGENT_ACCESS_PRESET: AgentAccessPresetId = "normal";

export function isAgentAccessPresetId(v: unknown): v is AgentAccessPresetId {
  return (
    typeof v === "string" &&
    (AGENT_ACCESS_PRESET_IDS as readonly string[]).includes(v)
  );
}

/** A preset by id, with the role whose grant it gives. */
export function agentAccessPreset(
  id: AgentAccessPresetId
): AgentAccessPreset & { readonly role: GrantRole } {
  const preset = AGENT_ACCESS_PRESETS.find((p) => p.id === id)!;
  const role = GRANT_PRESETS.find((r) => r.id === preset.roleId)!;
  return { ...preset, role };
}

/**
 * Which preset an AI is on, from its live grant permissions and its posture:
 * the preset whose role's permissions equal them (as sets) and whose posture
 * is the same. `create-with-undo` and every other posture match none. Null =
 * custom (it was changed under Customise).
 */
export function agentAccessPresetOf(
  permissions: readonly string[],
  posture: string | null | undefined
): AgentAccessPresetId | null {
  const role = matchGrantRole({ permissions }, GRANT_PRESETS);
  if (!role) return null;
  const p = posture ?? null;
  return (
    AGENT_ACCESS_PRESETS.find((x) => x.roleId === role.id && x.posture === p)
      ?.id ?? null
  );
}
