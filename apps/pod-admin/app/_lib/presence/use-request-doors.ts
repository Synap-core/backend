"use client";

/**
 * The console's doors that decide a sensitive request WITHOUT a proposal
 * (W3 slice 2, backend#808), with the proof of presence: a key or device
 * request, an OAuth consent, an application connection, an outside issuer,
 * a catalog source's new key, a skill or tool turned ON, and an app approved
 * for the whole pod. Each challenge
 * names that request (`{request: {kind, id}}`, `PRESENCE_REQUEST_KINDS`) or
 * the authorization a consent screen shows (`{oauthConsent}`).
 *
 * Every one of them is sensitive by kind, so the proof is asked UP FRONT
 * when the call approves or turns something on; a refusal or a turn-off
 * needs none (the pod gates only the yes). Pages call these hooks, never the
 * tRPC procedure (tripwire `__tripwires__/presence-approve-doors.test.ts`).
 * They keep the wrapped mutation's shape (`mutate`, `mutateAsync`,
 * `isPending`, `error`, `onSuccess` / `onError`), so a page swaps the hook
 * and nothing else.
 */

import {
  podAppApprovalId,
  podAppDecidesId,
  podAppTrustId,
  presenceBatchId,
} from "@synap-core/types/presence";
import { opensMore, type AppDecidesGroup } from "@synap-core/types/app-decides";
import { trpc } from "../../../lib/trpc";
import {
  labelled,
  usePresenceDoor,
  type DoorHandlers,
  type DoorLabel,
  type InputFor,
  type Resolves,
} from "./use-presence-door";

export type { DoorHandlers, DoorLabel } from "./use-presence-door";

/** `apiKeys.decideKeyRequest`: a key the CLI asked for, minted as the person. */
export function useDecideKeyRequest(label?: DoorLabel<{ requestId: string }>) {
  return usePresenceDoor(
    trpc.apiKeys.decideKeyRequest.useMutation(),
    (input: { requestId: string; decision: string }) =>
      input.decision === "approve"
        ? labelled(
            { request: { kind: "key_request", id: input.requestId } },
            label,
            input
          )
        : null
  );
}

/**
 * `apiKeys.decideOAuthAuthorization`: an app or AI client connected by
 * consent. `needsProof`: the client is not "Sign in with Synap" (an app that
 * only signs the person in), the one consent the pod does not gate. A call
 * with `podApproved` (an app a pod admin approved for the whole pod) asks no
 * proof either: the admin's approval was the setup act, and the server
 * re-derives it (it refuses the call when the approval no longer holds).
 */
export function useDecideOAuthAuthorization(opts: {
  needsProof: boolean;
  label?: DoorLabel<{ clientId: string }>;
}) {
  return usePresenceDoor(
    trpc.apiKeys.decideOAuthAuthorization.useMutation(),
    (input: {
      approve: boolean;
      clientId: string;
      redirectUri: string;
      codeChallenge?: string;
      state?: string;
      podApproved?: boolean;
    }) =>
      input.approve && opts.needsProof && input.podApproved !== true
        ? labelled(
            {
              oauthConsent: {
                clientId: input.clientId,
                redirectUri: input.redirectUri,
                codeChallenge: input.codeChallenge ?? null,
                state: input.state ?? null,
              },
            },
            opts.label,
            input
          )
        : null
  );
}

/** `applicationConnections.approveRequest`: a federated application. */
export function useApproveConnectionRequest(
  label?: DoorLabel<{ requestId: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.applicationConnections.approveRequest.useMutation>,
    InputFor<typeof trpc.applicationConnections.approveRequest.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.applicationConnections.approveRequest.useMutation(),
    (input: { requestId: string }) =>
      labelled(
        { request: { kind: "app_connection_request", id: input.requestId } },
        label,
        input
      ),
    defaults
  );
}

/**
 * `apps.adminApprovePodApp`: an app approved for the WHOLE pod (decision
 * 15a58e96). Its members then connect it with no consent screen and no proof
 * of their own, so this approval carries the proof (`pod_app_approval`, named
 * by `podAppApprovalId` of this exact approval).
 */
export function useApprovePodApp(
  label?: DoorLabel<{ clientId?: string; redirectHost?: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.apps.adminApprovePodApp.useMutation>,
    InputFor<typeof trpc.apps.adminApprovePodApp.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.apps.adminApprovePodApp.useMutation(),
    async (input: {
      clientId?: string;
      redirectHost?: string;
      permissions?: string[];
    }) =>
      labelled(
        {
          request: {
            kind: "pod_app_approval",
            id: await podAppApprovalId(input),
          },
        },
        label,
        input
      ),
    defaults
  );
}

/**
 * `apps.adminTrustApp`: one app marked trusted (`pod_app_trust`, named by
 * `podAppTrustId` of its exact client id). Trust never lets the app approve.
 */
export function useTrustPodApp(
  label?: DoorLabel<{ clientId: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.apps.adminTrustApp.useMutation>,
    InputFor<typeof trpc.apps.adminTrustApp.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.apps.adminTrustApp.useMutation(),
    async (input: { clientId: string }) =>
      labelled(
        {
          request: {
            kind: "pod_app_trust",
            id: await podAppTrustId(input.clientId),
          },
        },
        label,
        input
      ),
    defaults
  );
}

/**
 * `apps.adminSetAppDecides`: what people may approve inside one trusted app.
 * Only a choice that ADDS sends or deletions (`opensMore`) takes the proof
 * (`pod_app_decides`, named by `podAppDecidesId`: the app, the document it is
 * trusted on and the exact list). `current` and `documentSha256` are the
 * trust's, as the pod holds them now.
 */
export function useSetAppDecides(
  trust: {
    current: readonly AppDecidesGroup[];
    documentSha256: string | null;
    label?: DoorLabel<{ clientId: string }>;
  },
  defaults: DoorHandlers<
    Resolves<typeof trpc.apps.adminSetAppDecides.useMutation>,
    InputFor<typeof trpc.apps.adminSetAppDecides.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.apps.adminSetAppDecides.useMutation(),
    async (input: {
      clientId: string;
      from: AppDecidesGroup[];
      decides: AppDecidesGroup[];
    }) =>
      trust.documentSha256 && opensMore(trust.current, input.decides)
        ? labelled(
            {
              request: {
                kind: "pod_app_decides",
                id: await podAppDecidesId({
                  clientId: input.clientId,
                  documentSha256: trust.documentSha256,
                  decides: input.decides,
                }),
              },
            },
            trust.label,
            input
          )
        : null,
    defaults
  );
}

/** `trustedIssuers.approve`: what an outside issuer may do on the pod. */
export function useApproveIssuer(
  label?: DoorLabel<{ id: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.trustedIssuers.approve.useMutation>,
    InputFor<typeof trpc.trustedIssuers.approve.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.trustedIssuers.approve.useMutation(),
    (input: { id: string }) =>
      labelled(
        { request: { kind: "trusted_issuer", id: input.id } },
        label,
        input
      ),
    defaults
  );
}

/** `marketplace.sources.approveKeyChange`: trusting a source's new signing key. */
export function useApproveKeyChange(
  label?: DoorLabel<{ id: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.marketplace.sources.approveKeyChange.useMutation>,
    InputFor<typeof trpc.marketplace.sources.approveKeyChange.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.marketplace.sources.approveKeyChange.useMutation(),
    (input: { id: string }) =>
      labelled(
        { request: { kind: "marketplace_key", id: input.id } },
        label,
        input
      ),
    defaults
  );
}

/** `skills.setApproved`: turning a skill's verb ON (off needs no proof). */
export function useSetSkillApproved(
  label?: DoorLabel<{ id: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.skills.setApproved.useMutation>,
    InputFor<typeof trpc.skills.setApproved.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.skills.setApproved.useMutation(),
    (input: { id: string; approved: boolean }) =>
      input.approved
        ? labelled({ request: { kind: "skill", id: input.id } }, label, input)
        : null,
    defaults
  );
}

/**
 * `skills.create` from Know-how's New (an instruction skill a person writes):
 * asked with NO proof, so the pod creates it off when its presence mode asks
 * for one (`personSkillBornOn`; in report mode it is born on). Turning it on
 * is its page's "Read and turn on" (`useSetSkillApproved`, with the proof),
 * after its words are read whole: never at the moment it is typed.
 */
export function useCreateSkillUnproved(
  defaults: DoorHandlers<
    Resolves<typeof trpc.skills.create.useMutation>,
    InputFor<typeof trpc.skills.create.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.skills.create.useMutation(),
    () => null,
    defaults
  );
}

/** `capabilities.setToolEnabled`: turning a verb ON (off needs no proof). */
export function useSetToolEnabled(
  label?: DoorLabel<{ skillId: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.capabilities.setToolEnabled.useMutation>,
    InputFor<typeof trpc.capabilities.setToolEnabled.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.capabilities.setToolEnabled.useMutation(),
    (input: { skillId: string; enabled: boolean }) =>
      input.enabled
        ? labelled(
            { request: { kind: "skill", id: input.skillId } },
            label,
            input
          )
        : null,
    defaults
  );
}

/** `tools.setApproved`: turning a tool ON (off needs no proof). */
export function useSetToolApproved(
  label?: DoorLabel<{ id: string }>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.tools.setApproved.useMutation>,
    InputFor<typeof trpc.tools.setApproved.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.tools.setApproved.useMutation(),
    (input: { id: string; approved: boolean }) =>
      input.approved
        ? labelled({ request: { kind: "tool", id: input.id } }, label, input)
        : null,
    defaults
  );
}

interface EnableManyInput {
  skillIds?: string[];
  toolIds?: string[];
  digests?: Record<string, string>;
}

/**
 * `capabilities.enableMany`: several verbs and tools turned ON with ONE
 * confirmation. The challenge names the exact set (`capability_batch`, the
 * digest of the sorted ids, as the pod computes it), so the proof fits this
 * set and no other. The pod answers each item on its own.
 */
export function useEnableMany(
  label?: DoorLabel<EnableManyInput>,
  defaults: DoorHandlers<
    Resolves<typeof trpc.capabilities.enableMany.useMutation>,
    InputFor<typeof trpc.capabilities.enableMany.useMutation>
  > = {}
) {
  return usePresenceDoor(
    trpc.capabilities.enableMany.useMutation(),
    async (input: EnableManyInput) =>
      labelled(
        {
          request: {
            kind: "capability_batch",
            id: await presenceBatchId(input),
          },
        },
        label,
        input
      ),
    defaults
  );
}
