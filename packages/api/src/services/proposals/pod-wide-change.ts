/**
 * A CHANGE FOR THE WHOLE POD, BY KIND: requests whose approval writes what the
 * pod shares, whatever space the request names. A pod admin decides them, on
 * the `pod-admin-only` rung (`who-may-approve.ts`), as their direct doors ask.
 * Pure: the list of requests judges every row of a page with it. Their
 * executors ask it again of whoever approves (`assertPodAdminApproves`): a
 * retry and an approval that waited pass there too.
 */
import {
  CredentialOverrideProposalPayload,
  type CredentialOverrideProposalPayloadInput,
} from "../../routers/ai-providers.schema.js";
import { doorOfRequest, FOR_POD_ADMIN_KEY } from "./request-door.js";

export { FOR_POD_ADMIN_KEY };

export const POD_WIDE_KINDS: ReadonlySet<string> = new Set([
  // Where the pod's prompts go, and with which key.
  "aiProvider/create",
  "aiProvider/update",
  "aiProvider/delete",
  // An installed agent template, and an installed capability's update.
  "agentTemplate/update",
  "capability/capability.update",
]);

/**
 * Stamped on a rule for the whole pod made, or edited, by somebody who is not a
 * pod admin (`services/rules/create.ts`, `services/rules/update.ts`, which ask
 * again of whoever approves): a pod admin decides it.
 */

const recordOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : null;

/** The fields a request applies: nested under `data`, or flat. */
export function providerRequestFields(data: unknown): Record<string, unknown> {
  const raw = recordOf(data) ?? {};
  return recordOf(raw.data ?? raw) ?? {};
}

/**
 * One space's or one person's own provider key, or null. It rides the provider
 * kinds and changes nothing of the pod's: whose key it is decides who may
 * approve it (`mayWriteCredentialOverride`), asked when it is applied. Only a
 * whole one counts; anything else on these kinds is the pod's.
 */
export function credentialOverrideIn(
  data: unknown
): CredentialOverrideProposalPayloadInput | null {
  const parsed = CredentialOverrideProposalPayload.safeParse(
    providerRequestFields(data)
  );
  return parsed.success ? parsed.data : null;
}

/** Does approving this request change what the whole pod shares? */
export function changesTheWholePod(proposal: {
  targetType?: string | null;
  proposalType?: string | null;
  data?: unknown;
}): boolean {
  const { targetType, proposalType } = proposal;
  // It runs on the pod's own machine.
  if (targetType === "command") return true;
  // A pod-wide rule changed as a skill by somebody who is not a pod admin
  // (`routers/skills.ts`, `update` and `renewRule`).
  if (targetType === "skill")
    return providerRequestFields(proposal.data)[FOR_POD_ADMIN_KEY] === true;
  if (targetType === "rule") {
    const fields = providerRequestFields(proposal.data);
    if (fields[FOR_POD_ADMIN_KEY] === true) return true;
    // A rule made for the whole pod is a pod admin's to approve, whoever made
    // it and whatever its payload says of itself: read as its executor reads
    // it (`readRuleScope`), where anything but a space's or a person's own
    // is the whole pod's.
    const kind = recordOf(fields.scope)?.kind;
    const makesARule = proposalType == null || proposalType === "create";
    return makesARule && kind !== "workspace" && kind !== "user";
  }
  // Its type not given: the stricter answer, never a wider one.
  const listed =
    proposalType == null
      ? targetType === "aiProvider" || targetType === "agentTemplate"
      : POD_WIDE_KINDS.has(doorOfRequest(proposal));
  if (!listed) return false;
  return targetType !== "aiProvider" || !credentialOverrideIn(proposal.data);
}
