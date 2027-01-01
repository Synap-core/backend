/**
 * Which request types have a shared reading, keyed by the declared door key
 * (`${targetType}/${proposalType}`, `GOVERNED_WRITE_DOORS` in
 * `@synap/governance-policy`, or a proposalType-only executor key).
 *
 * A type absent from this map reads `generic`. The coverage tripwire
 * (`proposal-readings-coverage.tripwire.test.ts` in that package) holds every
 * declared type to an entry here or to a stated reason it stays generic, so a
 * new type cannot slip in unread. Pure, leaf.
 */

import { FIELD_READ_TYPES } from "./fields-kinds.js";

/** The body kinds a reading can carry beyond `generic`. Closed. */
export const READING_KINDS = [
  "statusMove",
  "sessionUpdate",
  "capture",
  "duty",
  "outbound",
  "release",
  "personality",
  "credentialUpdate",
  "removal",
  "knowledgeKey",
  "fields",
] as const;
export type ReadingKind = (typeof READING_KINDS)[number];

/** Declared door key → its reading. */
export const PROPOSAL_READINGS: Readonly<Record<string, ReadingKind>> = {
  // A lifecycle move (`moveStatus`), read from the pod's `statusMove`.
  "entity/transition": "statusMove",
  // A session's patch, read from the payload, `before` and the session's names.
  "focus_session/update": "sessionUpdate",
  // Who works it: an agent handing the session to another agent, or taking
  // one off, read as the session update's roster line.
  "focus_session/assign_agent": "sessionUpdate",
  "focus_session/remove_agent": "sessionUpdate",
  // A graph filed by a capture (`graphSource: "capture"`), read from
  // `review.graph`. The same type filed by another producer reads generic.
  "entity/import.graph": "capture",
  // An agent's ask to add a duty: the duty itself, from the stored payload.
  "agentDuty/create": "duty",
  // A computer's ask that an agent already working on it also wear a role
  // (0530): what the person gives it is that role, read the same way.
  "agent/wear_role": "duty",
  // An action on the outside world, read as a flow (`./outbound.ts`): a
  // message sent outside and a tool run from the pod's `review.outbound`, a
  // webhook connect and a deploy from the payload the pod stored.
  "messaging/messaging.external.send": "outbound",
  "messaging.external.send": "outbound",
  "capability/capability.run": "outbound",
  "capability.run": "outbound",
  "webhook/inbound_source.connect": "outbound",
  "focus_session/dev.deploy_approval": "outbound",
  // A send an automation that asks first planned (a request, a channel post),
  // read from the plan the pod stored.
  "automation.send": "outbound",
  // An agent's ask that a version become the document's next release: the
  // version and the label it suggests, from the stored payload.
  "document/release": "release",
  // An agent's ask to make, change or archive a personality: its text whole,
  // and for an edit what it was when filed (`./personality.ts`).
  "personality/create": "personality",
  "personality/update": "personality",
  "personality/archive": "personality",
  // An agent's ask to add or change a capability's credential: which one, and
  // whether a person adds a key (`./credential-update.ts`).
  "capability/add_credential": "credentialUpdate",
  "capability/update_credential": "credentialUpdate",
  // Many records removed with one approval: how many of which kinds.
  "entity/delete_pack": "removal",
  // A runbook kept by name: which key, its space, the value it replaces and
  // the new one (`./knowledge-key.ts`).
  "knowledgeKey/create": "knowledgeKey",
  "knowledgeKey/update": "knowledgeKey",
  "knowledgeKey/archive": "knowledgeKey",
  // An agent's ask to delete one of the person's secrets: one thing goes.
  "secret/delete": "removal",
  // The same, of an account the person connected.
  "connection/delete_account": "removal",
  // Every other type whose change is its fields, before and after.
  ...Object.fromEntries(
    FIELD_READ_TYPES.map((key) => [key, "fields" as const])
  ),
};

const has = (key: string) => Object.hasOwn(PROPOSAL_READINGS, key);

/**
 * The declared key a row is read under: its `${targetType}/${proposalType}`,
 * else its proposalType alone (a proposalType-only executor key), else the
 * door a flat receipt spells dotted (`entity.transition` on an `entity` row is
 * `entity/transition`). Unregistered: the row's own pair.
 */
export function readingKeyOf(row: {
  targetType?: string | null;
  proposalType?: string | null;
}): string {
  const target =
    typeof row.targetType === "string" ? row.targetType.trim() : "";
  const type =
    typeof row.proposalType === "string" ? row.proposalType.trim() : "";
  const pair = `${target}/${type}`;
  if (has(pair)) return pair;
  if (has(type)) return type;
  if (target && type.startsWith(`${target}.`)) {
    const door = `${target}/${type.slice(target.length + 1)}`;
    if (has(door)) return door;
  }
  return pair;
}

/** The reading a row's type is registered for, or null (it reads generic). */
export function readingKindOf(row: {
  targetType?: string | null;
  proposalType?: string | null;
}): ReadingKind | null {
  const key = readingKeyOf(row);
  return has(key) ? PROPOSAL_READINGS[key]! : null;
}
