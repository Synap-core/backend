/**
 * WHAT A REQUEST IS: the target and the type of its own row, together. The
 * filing door asks about this, the review rungs judge this, the approval runs
 * this. What a payload says of itself never decides which act runs: where the
 * two are both given, they agree (`saysAnotherAct`) or nothing is applied.
 *
 * Imports nothing, so every reader can take it without a cycle.
 */
export interface RequestKind {
  targetType?: string | null;
  proposalType?: string | null;
}

/** `entity/update`: the key of the executors, the rungs and the lanes. */
export const doorOfRequest = (request: RequestKind): string =>
  `${request.targetType ?? ""}/${request.proposalType ?? ""}`;

/**
 * The types whose executor is found by the type alone, with the targets their
 * doors file them on. `null`: no door files it any more; a request already
 * waiting names a target of its caller's own, and every rung that knows this
 * type reads the type.
 */
export const TARGETS_OF_TYPE: Readonly<
  Record<string, readonly string[] | null>
> = {
  "capability.run": ["capability"],
  "capability.install": ["capability"],
  "capability.enable": ["capability"],
  // The send door files `messaging`; the AI service `messaging_conversation`.
  "messaging.external.send": ["messaging", "messaging_conversation"],
  "provider.action": null,
  // A request an automation that asks first planned, or a post to a room.
  "automation.send": ["webhook", "channel_message"],
};

/**
 * May this type's executor run for this target? A type names one action, and
 * one that is found by its type alone is still about what it is filed on.
 */
export function typeFitsTarget({
  targetType,
  proposalType,
}: RequestKind): boolean {
  const type = proposalType ?? "";
  if (type.includes("/")) return false;
  if (!Object.hasOwn(TARGETS_OF_TYPE, type)) return true;
  const targets = TARGETS_OF_TYPE[type];
  return !targets || targets.includes(targetType ?? "");
}

/**
 * Does the payload name another target, another change or another thing (the
 * `id` in its `data`, which is what gets written) than its row? A payload that
 * names none says nothing. Asked where the payload would be
 * believed: at the general filing door, and by the catch-all executor. The
 * pod's own doors with a word of their own for the change (`profile/retire`
 * says "update", a stage gate "stage_gate") have an executor each, which reads
 * the row.
 */
export function saysAnotherAct(
  row: RequestKind & { targetId?: string | null },
  payload: unknown
): boolean {
  if (!payload || typeof payload !== "object") return false;
  const { targetType, changeType, data } = payload as Record<string, unknown>;
  const id = (data as { id?: unknown } | null | undefined)?.id;
  return (
    (targetType !== undefined && targetType !== row.targetType) ||
    (changeType !== undefined && changeType !== row.proposalType) ||
    (id != null && row.targetId != null && id !== row.targetId)
  );
}

/**
 * The doors whose executor reads WHICH thing it changes from the payload. The
 * row's target is what the request is about, and what its card names: the ids
 * its payload carries are that one (`namesAnotherThing`), or nothing applies.
 * Tripwire `every-executor-asks-for-its-space`: an executor that reads an `id`
 * is here, or says why not.
 */
export const ABOUT_ITS_TARGET: ReadonlySet<string> = new Set([
  "apiKey/delete",
  "apiKey/update",
  "capability/delete",
  "cell/update",
  "document/delete",
  "entity/delete",
  "entity/purge",
  "entity/restore",
  "entity/update",
  "focus_session/orchestrate",
  "playbook/archive",
  "playbook/update",
  "project/delete",
  "project/instantiate_from_playbook",
  "project/update",
  "relation/delete",
  "relation/update",
  "role/delete",
  "role/update",
  "rule/update",
  "secret/delete",
  "skill/delete",
  "skill/update",
  "tool/bindCredential",
  "tool/delete",
  "tool/provisionWebhook",
  "tool/setAuthBinding",
  "tool/unbindCredential",
  "tool/update",
  "track/assign_agent",
  "track/update",
  "view/updateContent",
  "workspace/archive",
  "workspace/delete",
  "workspace/restore",
  "workspace/update",
]);

/** The `id` of a payload, flat and under `data`: an executor reads either. */
export function idsNamed(payload: unknown): [flat: unknown, nested: unknown] {
  const top = (payload ?? {}) as Record<string, unknown>;
  const inner = (top.data ?? {}) as Record<string, unknown>;
  return [top.id, inner.id];
}

/** Would its executor change another thing than the one its row names? */
export const namesAnotherThing = (
  row: RequestKind & { targetId?: string | null; data?: unknown }
): boolean =>
  row.targetId != null &&
  ABOUT_ITS_TARGET.has(doorOfRequest(row)) &&
  idsNamed(row.data).some((id) => id != null && id !== row.targetId);

export const SAYS_ANOTHER_ACT =
  "This request does not say one single thing to do, so nothing was applied. Refuse it and ask again.";

/**
 * Stamped on a request filed for a pod admin to decide (a pod-wide rule made,
 * or a pod-wide rule or skill edited, by somebody who is not a pod admin).
 */
export const FOR_POD_ADMIN_KEY = "forPodAdmin";

/**
 * Is this request's payload marked as filed for a pod admin: on the gate's own
 * payload, or under `data` in the stored envelope? Such a request carries its
 * whole content itself, so it hangs on no session (`permission-check.ts`): a
 * pod admin decides it without reading a room that is somebody else's.
 */
export function markedForAPodAdmin(data: unknown): boolean {
  const at = (v: unknown): unknown =>
    v && typeof v === "object"
      ? (v as Record<string, unknown>)[FOR_POD_ADMIN_KEY]
      : undefined;
  const nested =
    data && typeof data === "object"
      ? (data as Record<string, unknown>).data
      : undefined;
  return at(data) === true || at(nested) === true;
}
