/**
 * The real doors behind `convertStartersToActivators`
 * (`services/playbooks/convert-starters.ts`): the governed playbook update and
 * the governed automation archive, called AS the identity. An agent's calls
 * file proposals; a person's apply. Nothing here writes a table.
 */
import { automationsRouter } from "../automations.js";
import {
  updatePlaybookDoor,
  type PlaybookDoorIdentity,
} from "./playbook-doors.js";
import { createHubProtocolCallerContext } from "./utils.js";
import {
  activatorInForce,
  type StarterConversionDeps,
} from "../../services/playbooks/convert-starters.js";

function writeOf(result: unknown): {
  status: "proposed" | "applied";
  proposalId?: string;
} {
  const r = (result ?? {}) as { status?: string; proposalId?: string };
  return r.status === "proposed"
    ? { status: "proposed", proposalId: r.proposalId }
    : { status: "applied" };
}

export function starterConversionDeps(
  identity: PlaybookDoorIdentity
): StarterConversionDeps {
  return {
    activatorInForce,
    async declareActivator({ playbookId, subjectProfile, reasoning }) {
      const out = await updatePlaybookDoor(identity, {
        playbookId,
        patch: { subjectProfile, reasoning },
      });
      if (out.kind !== "result")
        throw new Error(
          "error" in out ? out.error : "no workspace to write the playbook in"
        );
      return writeOf(out.result);
    },
    async archiveStarter({ automationId, workspaceId }) {
      const ctx = await createHubProtocolCallerContext(
        identity.userId,
        identity.scopes,
        workspaceId,
        undefined,
        identity.sessionId ?? null,
        identity.agentUserId ?? null,
        identity.keyType ?? null,
        identity.keyWorkspaceId ?? null
      );
      const res = await automationsRouter
        .createCaller(ctx)
        .archive({ id: automationId, workspaceId });
      return writeOf(res);
    },
  };
}
