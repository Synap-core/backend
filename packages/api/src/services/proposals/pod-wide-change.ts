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
import { doorOfRequest } from "./request-door.js";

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
 * Stamped on an edit of a pod-wide rule by somebody other than its own person
 * (`services/rules/update.ts`, which asks again of whoever approves): a pod
 * admin decides it.
 */
export const FOR_POD_ADMIN_KEY = "forPodAdmin";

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
  if (targetType === "rule")
    return providerRequestFields(proposal.data)[FOR_POD_ADMIN_KEY] === true;
  // Its type not given: the stricter answer, never a wider one.
  const listed =
    proposalType == null
      ? targetType === "aiProvider" || targetType === "agentTemplate"
      : POD_WIDE_KINDS.has(doorOfRequest(proposal));
  if (!listed) return false;
  return targetType !== "aiProvider" || !credentialOverrideIn(proposal.data);
}
