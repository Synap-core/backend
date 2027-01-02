"use client";

/**
 * The console's SENSITIVE ACTIONS (founder decision
 * 1 of 4 Nov), with the proof of presence: a call that creates, rotates or
 * widens a credential or a governance rule directly, with no proposal to
 * approve. The pod's list is `SENSITIVE_ACTIONS` (`@synap-core/types/presence`),
 * keyed by the tRPC path; a listed call needs a proof bound to THIS call:
 * the challenge names `{action: {path, input}}` with the exact input the call
 * sends (the pod digests it, `presenceActionDigest`), and the call carries
 * `presence`. So a proof the person gave for "create key A" never creates
 * key B.
 *
 * Every call is proved UP FRONT, so `report` mode already runs the path
 * `enforce` requires. Pages call these hooks, never the tRPC procedure: the
 * tripwire `__tripwires__/presence-approve-doors.test.ts` derives the paths
 * from `SENSITIVE_ACTIONS` and fails on a page that calls one around them,
 * and on a hook here whose path is not its procedure's. Each hook keeps the
 * tRPC mutation's shape (`mutate`, `mutateAsync`, `isPending`, `variables`,
 * `error`, `data`) and takes `onSuccess` / `onError` itself.
 */

import {
  sensitiveActionTitle,
  type SensitiveActionPath,
} from "@synap-core/types/presence";
import { trpc } from "../../../lib/trpc";
import {
  usePresenceDoor,
  type DoorHandlers,
  type DoorInput,
  type DoorMutation,
  type InputFor,
  type OutputOf,
  type Resolves,
} from "./use-presence-door";

/** `onSuccess` / `onError` for the door of the tRPC hook `H`. */
type ActionHandlers<H extends (...args: never[]) => unknown> = DoorHandlers<
  Resolves<H>,
  InputFor<H>
>;

/** ONE sensitive action: the proof names `path` and the call's own input. */
function useSensitiveAction<M extends DoorMutation<never, unknown>>(
  path: SensitiveActionPath,
  mutation: M,
  defaults: DoorHandlers<OutputOf<M>, DoorInput<M>> = {},
  options: {
    /**
     * What the challenge is asked over, when the call's input holds a secret:
     * the input without it (the pod's digest leaves the same fields out,
     * `PRESENCE_DIGEST_OMITS`), so the secret never travels in the request for
     * a challenge nor sits in its cache key.
     */
    challengeInput?: (input: DoorInput<M>) => unknown;
    keepVariables?: boolean;
  } = {}
) {
  return usePresenceDoor(
    mutation,
    (input) => ({
      action: {
        path,
        input: options.challengeInput ? options.challengeInput(input) : input,
      },
      doing: sensitiveActionTitle(path),
    }),
    defaults,
    { keepVariables: options.keepVariables }
  );
}

// ── A script an agent filed, run once ───────────────────────────────────

/**
 * `scriptOnce.approve`: the person pastes a key and approves one script for
 * one computer, bound to the card they read. The proof names the job and the
 * card's binding; the key is in neither the challenge nor the hook's state
 * (`keepVariables: false`), and the mutation is dropped from the query cache
 * the moment it settles (`gcTime: 0`).
 */
export function useApproveScriptOnce(
  defaults?: ActionHandlers<typeof trpc.scriptOnce.approve.useMutation>
) {
  return useSensitiveAction(
    "scriptOnce.approve",
    trpc.scriptOnce.approve.useMutation({ gcTime: 0 }),
    defaults,
    {
      challengeInput: ({ jobId, binding }) => ({ jobId, binding }),
      keepVariables: false,
    }
  );
}

// ── Keys ────────────────────────────────────────────────────────────────

export function useCreateKey(
  defaults?: ActionHandlers<typeof trpc.apiKeys.create.useMutation>
) {
  return useSensitiveAction(
    "apiKeys.create",
    trpc.apiKeys.create.useMutation(),
    defaults
  );
}

export function useCreateSystemKey(
  defaults?: ActionHandlers<typeof trpc.apiKeys.createSystemKey.useMutation>
) {
  return useSensitiveAction(
    "apiKeys.createSystemKey",
    trpc.apiKeys.createSystemKey.useMutation(),
    defaults
  );
}

export function useCreateServiceKey(
  defaults?: ActionHandlers<
    typeof trpc.apiKeys.adminCreateServiceKey.useMutation
  >
) {
  return useSensitiveAction(
    "apiKeys.adminCreateServiceKey",
    trpc.apiKeys.adminCreateServiceKey.useMutation(),
    defaults
  );
}

export function useRotateKey(
  defaults?: ActionHandlers<typeof trpc.apiKeys.rotate.useMutation>
) {
  return useSensitiveAction(
    "apiKeys.rotate",
    trpc.apiKeys.rotate.useMutation(),
    defaults
  );
}

export function useSetKeyGrants(
  defaults?: ActionHandlers<typeof trpc.apiKeys.setGrants.useMutation>
) {
  return useSensitiveAction(
    "apiKeys.setGrants",
    trpc.apiKeys.setGrants.useMutation(),
    defaults
  );
}

/** `access.change` (Access P1): what one holder can do, area by area. */
export function useChangeAccess(
  defaults?: ActionHandlers<typeof trpc.access.change.useMutation>
) {
  return useSensitiveAction(
    "access.change",
    trpc.access.change.useMutation(),
    defaults
  );
}

/** `grantRoles.reapply`: an edited role written to the agents that hold it. */
export function useReapplyRole(
  defaults?: ActionHandlers<typeof trpc.grantRoles.reapply.useMutation>
) {
  return useSensitiveAction(
    "grantRoles.reapply",
    trpc.grantRoles.reapply.useMutation(),
    defaults
  );
}

/**
 * `access.requests.allow` (Access P3): a refusal's request widens its
 * EXISTING key ("Allow", or "Allow less…" with area levels).
 */
export function useAllowAccessRequest(
  defaults?: ActionHandlers<typeof trpc.access.requests.allow.useMutation>
) {
  return useSensitiveAction(
    "access.requests.allow",
    trpc.access.requests.allow.useMutation(),
    defaults
  );
}

export function useConnectIntegration(
  defaults?: ActionHandlers<typeof trpc.apiKeys.connectIntegration.useMutation>
) {
  return useSensitiveAction(
    "apiKeys.connectIntegration",
    trpc.apiKeys.connectIntegration.useMutation(),
    defaults
  );
}

export function useBeginMcpConnect(
  defaults?: ActionHandlers<typeof trpc.apiKeys.beginMcpConnect.useMutation>
) {
  return useSensitiveAction(
    "apiKeys.beginMcpConnect",
    trpc.apiKeys.beginMcpConnect.useMutation(),
    defaults
  );
}

/** The pod default lifetime of a computer's key. */
export function useSetMachineDefaults(
  defaults?: ActionHandlers<typeof trpc.apiKeys.setMachineDefaults.useMutation>
) {
  return useSensitiveAction(
    "apiKeys.setMachineDefaults",
    trpc.apiKeys.setMachineDefaults.useMutation(),
    defaults
  );
}

// ── Apps and computers ──────────────────────────────────────────────────

export function useSetAppWriteMode(
  defaults?: ActionHandlers<typeof trpc.apps.setWriteMode.useMutation>
) {
  return useSensitiveAction(
    "apps.setWriteMode",
    trpc.apps.setWriteMode.useMutation(),
    defaults
  );
}

/** `apps.updateAccess` (W3d): a pod app's access, narrowed or widened within its ask. */
export function useUpdateAppAccess(
  defaults?: ActionHandlers<typeof trpc.apps.updateAccess.useMutation>
) {
  return useSensitiveAction(
    "apps.updateAccess",
    trpc.apps.updateAccess.useMutation(),
    defaults
  );
}

export function useSetMachineKeyTtl(
  defaults?: ActionHandlers<typeof trpc.machines.setKeyTtl.useMutation>
) {
  return useSensitiveAction(
    "machines.setKeyTtl",
    trpc.machines.setKeyTtl.useMutation(),
    defaults
  );
}

export function useSetMachineRunsScripts(
  defaults?: ActionHandlers<typeof trpc.machines.setRunsScripts.useMutation>
) {
  return useSensitiveAction(
    "machines.setRunsScripts",
    trpc.machines.setRunsScripts.useMutation(),
    defaults
  );
}

/** "Installs from the pod": this computer leases its tools' install jobs (backend#779). */
export function useSetMachineHostsServices(
  defaults?: ActionHandlers<typeof trpc.machines.setHostsServices.useMutation>
) {
  return useSensitiveAction(
    "machines.setHostsServices",
    trpc.machines.setHostsServices.useMutation(),
    defaults
  );
}

/**
 * Install or update a tool on one of the person's computers (decision
 * 8023c577), with its settings: a sensitive action (founder, 6 Dec 2026).
 * Checking or removing one is `installations.maintain`, everyday.
 */
export function useRequestInstallation(
  defaults?: ActionHandlers<typeof trpc.installations.request.useMutation>
) {
  return useSensitiveAction(
    "installations.request",
    trpc.installations.request.useMutation(),
    defaults
  );
}

/**
 * Make a removed built-in tool again, switched on (`capabilities.putBackBuiltIn`):
 * a proof, like every turning on.
 */
export function usePutBackBuiltIn(
  defaults?: ActionHandlers<typeof trpc.capabilities.putBackBuiltIn.useMutation>
) {
  return useSensitiveAction(
    "capabilities.putBackBuiltIn",
    trpc.capabilities.putBackBuiltIn.useMutation(),
    defaults
  );
}

/** "Starts its agents": the pod may count on this computer to start its agents (plan v2 slice 4). */
export function useSetMachineWakesAgents(
  defaults?: ActionHandlers<typeof trpc.machines.setWakesAgents.useMutation>
) {
  return useSensitiveAction(
    "machines.setWakesAgents",
    trpc.machines.setWakesAgents.useMutation(),
    defaults
  );
}

/** "Takes": the work this computer takes, by work protocol (decision a47cab7b). */
export function useSetMachineTakes(
  defaults?: ActionHandlers<typeof trpc.machines.setTakes.useMutation>
) {
  return useSensitiveAction(
    "machines.setTakes",
    trpc.machines.setTakes.useMutation(),
    defaults
  );
}

/** The folders whose project settings this computer's runs load (plan d8d386c6 §3). */
export function useSetMachineTrustedFolders(
  defaults?: ActionHandlers<typeof trpc.machines.setTrustedFolders.useMutation>
) {
  return useSensitiveAction(
    "machines.setTrustedFolders",
    trpc.machines.setTrustedFolders.useMutation(),
    defaults
  );
}

/** "Update now": update the Synap CLI on this computer (plan d8d386c6 §2). */
export function useUpdateMachineCli(
  defaults?: ActionHandlers<typeof trpc.machines.updateCli.useMutation>
) {
  return useSensitiveAction(
    "machines.updateCli",
    trpc.machines.updateCli.useMutation(),
    defaults
  );
}

/** "Update automatically": the computer updates its CLI when the pod needs a newer one. */
export function useSetMachineAutoUpdate(
  defaults?: ActionHandlers<typeof trpc.machines.setAutoUpdate.useMutation>
) {
  return useSensitiveAction(
    "machines.setAutoUpdate",
    trpc.machines.setAutoUpdate.useMutation(),
    defaults
  );
}

/** Whose computer this is (backend#828), sensitive since W3 slice 3 (#827). */
export function useSetMachineBelongsTo(
  defaults?: ActionHandlers<typeof trpc.machines.setBelongsTo.useMutation>
) {
  return useSensitiveAction(
    "machines.setBelongsTo",
    trpc.machines.setBelongsTo.useMutation(),
    defaults
  );
}

/** Add an agent from a template to this computer (backend#1764): the click is the approval. */
export function useAddAgentToComputer(
  defaults?: ActionHandlers<typeof trpc.machines.addAgent.useMutation>
) {
  return useSensitiveAction(
    "machines.addAgent",
    trpc.machines.addAgent.useMutation(),
    defaults
  );
}

// ── Agents and governance ───────────────────────────────────────────────

export function useSetAgentPosture(
  defaults?: ActionHandlers<typeof trpc.agentUsers.setPosture.useMutation>
) {
  return useSensitiveAction(
    "agentUsers.setPosture",
    trpc.agentUsers.setPosture.useMutation(),
    defaults
  );
}

export function useCreateGovernanceRule(
  defaults?: ActionHandlers<typeof trpc.governanceRules.create.useMutation>
) {
  return useSensitiveAction(
    "governanceRules.create",
    trpc.governanceRules.create.useMutation(),
    defaults
  );
}

/** The input `governanceRules.create` takes (without its proof). */
export type CreateGovernanceRuleInput = InputFor<
  typeof trpc.governanceRules.create.useMutation
>;

export function useWidenCell(
  defaults?: ActionHandlers<typeof trpc.governanceRules.widenCell.useMutation>
) {
  return useSensitiveAction(
    "governanceRules.widenCell",
    trpc.governanceRules.widenCell.useMutation(),
    defaults
  );
}

export function useSetReversibleDefault(
  defaults?: ActionHandlers<
    typeof trpc.governanceRules.setReversibleDefault.useMutation
  >
) {
  return useSensitiveAction(
    "governanceRules.setReversibleDefault",
    trpc.governanceRules.setReversibleDefault.useMutation(),
    defaults
  );
}

export function useSetOwnOrganiseDefault(
  defaults?: ActionHandlers<
    typeof trpc.governanceRules.setOwnOrganiseDefault.useMutation
  >
) {
  return useSensitiveAction(
    "governanceRules.setOwnOrganiseDefault",
    trpc.governanceRules.setOwnOrganiseDefault.useMutation(),
    defaults
  );
}

/** A pod floor family's switch (`@agent-defines-kinds`, `@agent-builds-structure`). */
export function useSetPodFloorDefault(
  defaults?: ActionHandlers<
    typeof trpc.governanceRules.setPodFloorDefault.useMutation
  >
) {
  return useSensitiveAction(
    "governanceRules.setPodFloorDefault",
    trpc.governanceRules.setPodFloorDefault.useMutation(),
    defaults
  );
}

/** The pod's mode (Optimistic / Careful): every switch it is made of at once. */
export function useSetPodMode(
  defaults?: ActionHandlers<typeof trpc.governanceRules.setPodMode.useMutation>
) {
  return useSensitiveAction(
    "governanceRules.setPodMode",
    trpc.governanceRules.setPodMode.useMutation(),
    defaults
  );
}

/** One of the pod's governance number settings. */
export function useSetPodSetting(
  defaults?: ActionHandlers<
    typeof trpc.governanceRules.setPodSetting.useMutation
  >
) {
  return useSensitiveAction(
    "governanceRules.setPodSetting",
    trpc.governanceRules.setPodSetting.useMutation(),
    defaults
  );
}

/** How a tool action runs for every AI (on its own / asks first / never). */
export function useSetActionMode(
  defaults?: ActionHandlers<
    typeof trpc.governanceRules.setActionMode.useMutation
  >
) {
  return useSensitiveAction(
    "governanceRules.setActionMode",
    trpc.governanceRules.setActionMode.useMutation(),
    defaults
  );
}

/**
 * A host the pod's AIs may read open data from (`http.get_json`'s list):
 * runs `http.allow_host` as the person (Security › Network).
 */
export function useAllowHost(
  defaults?: ActionHandlers<typeof trpc.govConfig.allowHost.useMutation>
) {
  return useSensitiveAction(
    "govConfig.allowHost",
    trpc.govConfig.allowHost.useMutation(),
    defaults
  );
}

// ── AI services ─────────────────────────────────────────────────────────

/** Turn a registered AI service on or off (Intelligence › its page). */
export function useUpdateIntelligenceService(
  defaults?: ActionHandlers<typeof trpc.intelligenceRegistry.update.useMutation>
) {
  return useSensitiveAction(
    "intelligenceRegistry.update",
    trpc.intelligenceRegistry.update.useMutation(),
    defaults
  );
}
