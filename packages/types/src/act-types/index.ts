/**
 * ACT TYPES — what a governed write DOES, in the person's words: one of six,
 * a closed set (research e000f951 §C1, plan f051d7d0, founder 17 Dec 2026).
 *
 *   create_edit  — makes or changes something inside the pod: a record, a
 *                  document, a view, a setting, the pod's structure.
 *   tidy         — organises what already exists, and can be taken back: a
 *                  status move, filing, linking, arranging, archiving, moving
 *                  to the trash, restoring.
 *   delete       — removes something for good: nothing is left to restore (a
 *                  purge, a merge, a hard delete, a removal at a provider).
 *   send_outside — something leaves the pod: a message, a webhook, an outside
 *                  channel, steps run on a person's computer, a shell.
 *   pay          — spends money.
 *   publish      — makes something visible to people outside the pod: a
 *                  share, a public page, a deploy.
 *
 * FOUR ARE IRREVERSIBLE ({@link IRREVERSIBLE_ACT_TYPES}): delete, send_outside,
 * pay, publish. The pod cannot take them back, so the governance engine
 * (`@synap/governance-policy`, rung 2.52 `IRREVERSIBLE_ACT`) floors them: no
 * rule, posture, ownership, default list or pod switch lets an agent do one
 * without a person's yes, with ONE exception: a `capability.run` that carries
 * its capability's own governance (below). Everywhere else they are never
 * "silent".
 *
 * WHY TRASH AND ARCHIVE ARE `tidy` (founder's archive split, 17 Dec 2026):
 * a soft delete or an archive keeps the row and is restored with Undo, and the
 * optimistic pod (`@internal`) lets an agent do it with Undo. `delete` names
 * only what cannot come back, which is what makes it irreversible.
 *
 * ONE HOME, EXHAUSTIVE. {@link ACT_TYPE_BY_DOOR} classifies every governed
 * door (`${targetType}/${proposalType}`: the gate's doors, the direct
 * proposal doors and the automation outward keys). This package cannot import
 * the engine, so the engine pins the table: `satisfies Record<GovernedWriteDoor,
 * ActType>` there makes a new door nobody classified fail to compile, and the
 * tripwire `governance-policy/src/act-types.tripwire.test.ts` derives the set
 * of governed doors and fails on a door missing here or a stale one.
 *
 * NOT FLOORED BY 2.52: a capability RUN judged by the capability gate
 * (`@synap/capability-gate`, rung 2.7). Every connected-service verb goes
 * through it, and so does the verb `messaging.send` (which is not a door of
 * its own: it runs as `capability.run`, and its proposal, when one is filed,
 * is the classified door `messaging/messaging.external.send`). A person's own
 * "auto" approval row naming the verb still runs it without asking. The
 * run's act type is its VERB's (a Gmail send, a compute spend), which only the gate can read; classifying verbs there is the next lane and
 * waits on the founder's answer (it stops live approval rows). The door
 * `capability/run` itself is classified fail-closed as `send_outside`, which
 * floors a run judged WITHOUT that gate (the rules store).
 *
 * PURE and dependency-free.
 */

/** The six act types, in the order a person reads them. */
export const ACT_TYPES = [
  "create_edit",
  "tidy",
  "delete",
  "send_outside",
  "pay",
  "publish",
] as const;

export type ActType = (typeof ACT_TYPES)[number];

/** The act types the pod cannot take back: always a person's yes. */
export const IRREVERSIBLE_ACT_TYPES = [
  "delete",
  "send_outside",
  "pay",
  "publish",
] as const satisfies readonly ActType[];

export type IrreversibleActType = (typeof IRREVERSIBLE_ACT_TYPES)[number];

/** Is this act type one the pod cannot take back? */
export function isIrreversibleActType(
  actType: ActType | null | undefined
): actType is IrreversibleActType {
  return (
    !!actType && (IRREVERSIBLE_ACT_TYPES as readonly string[]).includes(actType)
  );
}

/**
 * Every governed door's act type. Keys are `${targetType}/${proposalType}`,
 * the spelling of `GOVERNED_WRITE_DOORS` (`@synap/governance-policy`), plus
 * the two automation outward keys (`webhook/send`, `channel_message/send`).
 * Pinned to the engine's door set by its `satisfies` and the act-types
 * tripwire; edit both sides together.
 */
export const ACT_TYPE_BY_DOOR = {
  // ── Gate doors (`checkPermissionOrPropose`) ──────────────────────────────
  "a2ai/join": "create_edit", // an agent joins a room
  "agent/updateCapabilities": "create_edit",
  "agentTemplate/update": "create_edit",
  "aiProvider/create": "create_edit",
  "aiProvider/delete": "delete",
  "aiProvider/update": "create_edit",
  "apiKey/create": "create_edit",
  "apiKey/delete": "delete",
  "apiKey/update": "create_edit",
  "app/connect": "create_edit", // grants an app reach into the pod
  "artifact/create": "create_edit",
  "artifact/setState": "create_edit",
  "automation/activate": "create_edit",
  "automation/archive": "tidy", // the row stays
  "automation/create": "create_edit",
  "automation/delete": "delete",
  // Runs steps inside the pod; each outward step is judged by its own key
  // (`webhook/send`, `channel_message/send`, a capability run).
  "automation/execute": "create_edit",
  "automation/update": "create_edit",
  "bento/arrange": "tidy",
  "capability/add_credential": "create_edit",
  "capability/attach": "create_edit",
  "capability/create": "create_edit",
  "capability/delete": "delete", // a capability uninstalled
  "capability/delete_credential": "delete", // a credential removed
  "capability/renderer.set": "create_edit",
  "capability/update_credential": "create_edit",
  // An allowed website can receive what the cell reads on the pod.
  "cell/allow_sites": "send_outside",
  "cell/create": "create_edit",
  "cell/define": "create_edit",
  "cell/install": "create_edit",
  "cell/retire": "create_edit",
  "cell/update": "create_edit",
  // Points an EXISTING room at a record (and its firewall label): sends nothing.
  "channel/bind": "create_edit",
  "channel/create_branch": "create_edit",
  // Mirrors an outside conversation INTO the pod (like import_history).
  "channel/create_external": "create_edit",
  "channel/delete_external": "delete", // removed at the provider
  "channel/merge_branch": "delete",
  "channel/unbind": "create_edit",
  // A shell can reach anything outside the pod (network, files): fail closed.
  "command/execute": "send_outside",
  "installation/request": "send_outside", // steps run on a person's computer
  "context/link": "tidy",
  "document/create": "create_edit",
  "document/delete": "tidy", // soft delete: recoverable for 30 days
  "document/section_update": "create_edit",
  "document/session_narrative_update": "create_edit",
  "document/refresher_section_update": "create_edit",
  "document/update": "create_edit",
  "entity/create": "create_edit",
  "entity/delete": "tidy", // soft delete: to the trash, restored with Undo
  "entity/delete_pack": "tidy", // many soft deletes, undone as one
  "entity/purge": "delete", // delete for good: nothing left to restore
  "entity/renderer.set": "create_edit",
  "entity/restore": "tidy",
  "entity/update": "create_edit",
  "entity/update_pack": "create_edit",
  "entity/transition": "tidy", // a status move
  "facet/attach": "create_edit",
  "facet/detach": "tidy", // soft; re-attach recovers it
  "facet/update": "create_edit",
  "focus_session/assign_agent": "create_edit",
  "focus_session/remove_agent": "create_edit",
  "focus_session/orchestrate": "create_edit",
  "focus_session/create": "create_edit",
  "focus_session/grant_capability": "create_edit",
  "focus_session/update": "create_edit",
  "knowledgeKey/archive": "tidy", // the row stays
  "knowledgeKey/create": "create_edit",
  "knowledgeKey/update": "create_edit",
  "library/organize": "tidy",
  "link/create": "tidy",
  "link/delete": "delete", // a hard delete
  "connection/delete_account": "delete", // revoked at the provider
  "messaging/delete_account": "delete", // removed at the provider
  "messaging/import_history": "create_edit", // brings chats INTO the pod
  "personality/archive": "tidy", // the row stays
  "personality/create": "create_edit",
  "personality/update": "create_edit",
  "playbook/archive": "tidy",
  "playbook/create": "create_edit",
  "playbook/promote": "create_edit",
  "playbook/run": "create_edit",
  "playbook/set_run_choice": "create_edit",
  "playbook/update": "create_edit",
  "playbook_run/update": "create_edit",
  // Files suggested follow-ups for review; approving it sends nothing.
  "proactive/recap": "create_edit",
  "profile/create": "create_edit",
  "profile/grant_access": "create_edit",
  "profile/change_scope": "create_edit",
  "profile/renderer.set": "create_edit",
  "project/create": "create_edit",
  "project/delete": "delete",
  "project/file_entities": "tidy",
  "project/instantiate_from_playbook": "create_edit",
  "project/spawn_from_session": "create_edit",
  "project/update": "create_edit",
  "projectMember/create": "create_edit",
  "property_def/create": "create_edit",
  "property_def/update": "create_edit",
  "relation/create": "tidy",
  "relation/expose": "create_edit", // to members of the pod
  "relation/delete": "delete", // a hard delete
  "relation/update": "create_edit",
  "relation_def/create": "create_edit",
  "rule/create": "create_edit",
  "rule/update": "create_edit",
  "secret/delete": "delete", // a vault secret removed
  "share/create": "publish", // a share reaches people outside the pod
  "role/create": "create_edit",
  "role/delete": "delete",
  "role/update": "create_edit",
  "skill/create": "create_edit",
  "skill/delete": "delete",
  "skill/update": "create_edit",
  "surface/attach": "tidy",
  "surface/create": "create_edit",
  "surface/detach": "tidy",
  "tool/create": "create_edit",
  "tool/delete": "delete",
  "tool/provisionWebhook": "create_edit",
  "tool/setAuthBinding": "create_edit",
  "tool/update": "create_edit",
  "track/create": "create_edit",
  "track/update": "create_edit",
  "track/assign_agent": "create_edit",
  "vault/grant": "create_edit",
  "view/create": "create_edit",
  "view/update": "create_edit",
  "view/updateContent": "create_edit",
  "whiteboard/place": "create_edit",
  "whiteboard/update_shapes": "create_edit",
  "whiteboard/delete_shapes": "delete",
  "widget/register": "create_edit",
  "workspace/adopt": "create_edit",
  "workspace/archive": "tidy",
  "workspace/restore": "tidy",
  "workspace/configure_public_projection": "publish", // a public page
  "workspace/create": "create_edit",
  "workspace/declare_source": "create_edit",
  "workspace/bind_need": "create_edit",
  "workspace/delete": "delete",
  "workspace/update": "create_edit",
  "workspaceMember/add": "create_edit",
  "workspaceMember/remove": "create_edit",
  "workspaceMember/updateRole": "create_edit",

  // ── Direct proposal doors (filed without the gate: always a proposal) ────
  "agent/connect": "create_edit",
  "agentDuty/create": "create_edit",
  "agent/held_writes": "create_edit", // each kept write replays through its own door
  "agent/wear_role": "create_edit",
  "capability/capability.install": "create_edit",
  "capability/capability.update": "create_edit",
  "capability/capability.enable": "create_edit",
  "capability/capability.run": "send_outside", // fail closed: see the header
  "capability/run": "send_outside", // fail closed: see the header
  "document/user_edit": "create_edit",
  // An agent's ask that a version become the document's next release: inside
  // the pod (a person approves it; publishing outside is a share).
  "document/release": "create_edit",
  "focus_session/dev.deploy_approval": "publish", // ships to production
  "focus_session/playbook.stage_gate": "tidy", // resumes a paused run
  "track/playbook.stage_gate": "tidy",
  "focus_session/dev.plan_approval": "create_edit",
  // Records the fact again as a verified one: a new record, nothing deleted.
  "observation/observation.accept": "create_edit",
  "governance/automation.health_advisory": "create_edit",
  "entity/capture.graph": "create_edit",
  "entity/import.graph": "create_edit",
  "entity/merge": "delete",
  "governance/governance.advisory": "create_edit",
  "governance/governance.structure_guideline": "create_edit",
  "governance/governance.work_guideline": "create_edit",
  "settings/settings.update": "create_edit",
  "governance/governance.raise_ceiling": "create_edit",
  "governance/governance.tighten_lane": "create_edit",
  "governance/governance.tighten_posture": "create_edit",
  "governance/governance.widen_lane": "create_edit",
  "messaging/messaging.external.send": "send_outside",
  "project/archive": "tidy",
  "profile/retire": "tidy", // soft: reactivated later
  "property_def/retire": "delete", // a hard delete of the field
  "profile/declare_lifecycle": "create_edit",
  "property_def/change_lifecycle_options": "create_edit",
  "profile/merge": "delete",
  // Archives and merges many records in one review: its strictest member.
  "pod_hygiene/cleanup_pack": "delete",
  "vault/vault.request": "create_edit",
  "webhook/inbound_source.connect": "create_edit", // data coming IN
  "trusted_issuer/trusted_issuer.widen_scopes": "create_edit",

  // ── Outward keys of an agent's automation (`guardAgentOutwardEffect`) ────
  "webhook/send": "send_outside",
  "channel_message/send": "send_outside", // into an EXTERNAL channel
} as const satisfies Record<string, ActType>;

/** A door {@link ACT_TYPE_BY_DOOR} classifies. */
export type ClassifiedDoor = keyof typeof ACT_TYPE_BY_DOOR;

/**
 * The act type of a governance EVENT KEY (`${subjectType}.${action}`, the key
 * the engine judges), or `null` when the key is not in
 * {@link ACT_TYPE_BY_DOOR} (a read, a legacy alias, a grant-only subject such
 * as `messaging.send`). `null` means "no act type", never "safe": rung 2.52
 * skips it, and the other rungs judge the write. The subject never holds a
 * dot, so the first dot splits it from an action that may
 * (`capability.capability.run`). A plural subject (`workspaces.delete`, which
 * one router passes) reads as its singular, as the gate does when it files
 * the proposal.
 */
export function actTypeOfEventKey(eventKey: string): ActType | null {
  const dot = eventKey.indexOf(".");
  if (dot <= 0 || dot === eventKey.length - 1) return null;
  const subject = eventKey.slice(0, dot);
  const action = eventKey.slice(dot + 1);
  const exact = `${subject}/${action}`;
  if (Object.hasOwn(ACT_TYPE_BY_DOOR, exact)) {
    return ACT_TYPE_BY_DOOR[exact as ClassifiedDoor];
  }
  if (subject.endsWith("s")) {
    const singular = `${subject.slice(0, -1)}/${action}`;
    if (Object.hasOwn(ACT_TYPE_BY_DOOR, singular)) {
      return ACT_TYPE_BY_DOOR[singular as ClassifiedDoor];
    }
  }
  return null;
}

/** Is this event key a governed write the pod cannot take back? */
export function isIrreversibleWrite(eventKey: string): boolean {
  return isIrreversibleActType(actTypeOfEventKey(eventKey));
}
