"use client";

/**
 * THE writer of an AI's grant from pod admin (founder decision 5, "one limit
 * per AI"; #2226): `access.change {kind: 'grants'}` with the agent as the
 * holder. It writes every live key the agent holds, releases the hold the
 * fold put on a held agent and clears its "Review this AI's access" row: no
 * other door does all three, so every agent save goes through it, Synap AI
 * included (the access chooser, the Permissions banner's one tap).
 *
 * The access chooser gives a role (`saveRole`); the banner's one tap writes
 * the default grant (`save`).
 *
 * An older pod (before #2226) refuses an agent's grants (BAD_REQUEST): with
 * the AI's one key in hand, the grant is saved on it (`apiKeys.setGrants`,
 * what pod admin did before); without one, the refusal goes back to the
 * caller (the screen then says why). A key that is no agent's
 * (a person's own) is saved on the key. Both doors carry the proof of
 * presence (`useSensitiveAction`).
 */

import {
  useChangeAccess,
  useSetKeyGrants,
} from "../presence/use-sensitive-actions";
import { isPresetRefusal, type RoleWrite } from "./agent-access-model";

export type GrantWrite = {
  permissions: string[];
  workspaceIds?: string[];
  presetId?: string;
};

export function useAgentGrants() {
  const changeAccess = useChangeAccess();
  const setGrants = useSetKeyGrants();

  async function save(args: {
    /** The agent whose one limit this is; null for a person's own key. */
    agentUserId: string | null;
    /** The AI's one key when the screen has it (Synap AI's), else null. */
    keyId?: string | null;
    grants: GrantWrite[];
  }): Promise<"applied" | "proposed"> {
    if (args.agentUserId) {
      try {
        const out = await changeAccess.mutateAsync({
          holder: { kind: "agent", id: args.agentUserId },
          change: { kind: "grants", grants: args.grants },
        });
        return (out as { status?: string } | undefined)?.status === "proposed"
          ? "proposed"
          : "applied";
      } catch (err) {
        if (!isPresetRefusal(err) || !args.keyId) throw err;
      }
    }
    if (!args.keyId) throw new Error("There is no key to save this on.");
    await setGrants.mutateAsync({ keyId: args.keyId, grants: args.grants });
    return "applied";
  }

  /** Give an AI a role (`access.change {kind: 'role'}`): the pod builds the grant. */
  async function saveRole(
    agentUserId: string,
    role: RoleWrite
  ): Promise<"applied" | "proposed"> {
    const out = await changeAccess.mutateAsync({
      holder: { kind: "agent", id: agentUserId },
      change: { kind: "role", ...role },
    });
    return (out as { status?: string } | undefined)?.status === "proposed"
      ? "proposed"
      : "applied";
  }

  return {
    save,
    saveRole,
    isPending: changeAccess.isPending || setGrants.isPending,
  };
}
