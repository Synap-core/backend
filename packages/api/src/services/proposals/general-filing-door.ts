/**
 * WHAT IS FILED AT THE GENERAL DOOR (`POST /proposals`): a closed list, each
 * kind with its shape. Everything else is asked through its own door, which
 * checks the person and the thing first and files the request when one is
 * needed; the refusal names that door.
 *
 * To file a new kind here: a caller of ours files it, an executor runs it, and
 * its shape holds nothing the reviewer is not shown.
 *
 * A key limited to spaces has its own list (`access/fenced-proposal.ts`), whose
 * grant is asked of the record itself.
 */
import { z } from "zod";
import { ACCESS_DOORS } from "./proposal-class.js";
import { doorOfRequest } from "./request-door.js";

export interface FilingRequest {
  targetType: string;
  proposalType: string;
  targetId: string;
  data: Record<string, unknown>;
}

export interface FilingRefusal {
  status: 400 | 403;
  error: string;
  code: string;
}

const words = z.string().trim().min(1);

/** `target/type` to what its data holds, and nothing else. */
export const FILED_HERE = {
  // The AI service's `send_message_external`: sent on the person's yes, in the
  // conversation the request is about.
  "messaging_conversation/messaging.external.send": z.strictObject({
    tool: z.literal("send_message_external").optional(),
    threadId: words,
    body: words,
    platform: words.optional(),
  }),
} as const;

/**
 * Each kind's own route, by its full name: a kind that is not here is sent to
 * its page. Never a neighbour's route, which would do another thing.
 */
export const ASKED_AT: Readonly<Record<string, string>> = {
  "agentTemplate/update": "POST /package-updates/{slug}/apply",
  "aiProvider/create": "POST /ai-providers",
  "aiProvider/delete": "DELETE /ai-providers/{id}",
  "aiProvider/update": "POST /ai-providers",
  "artifact/create": "POST /artifacts",
  "artifact/update": "PATCH /artifacts/{id}",
  "automation/activate": "POST /automations/{automationId}/activate",
  "automation/create": "POST /automations/create",
  "automation/execute": "POST /automations/{automationId}/trigger",
  "automation/update": "PATCH /automations/{automationId}",
  "capability/add_credential": "POST /capabilities/{capabilityId}/credentials",
  "capability/capability.update": "POST /package-updates/{slug}/apply",
  "capability/delete": "DELETE /capabilities/containers/{id}",
  "capability/delete_credential":
    "DELETE /capabilities/{capabilityId}/credentials/{id}",
  "capability/run": "POST /capabilities/execute",
  "capability/update_credential":
    "PATCH /capabilities/{capabilityId}/credentials/{id}",
  "cell/create": "POST /cell-instances",
  "cell/define": "POST /cells/define",
  "cell/install": "POST /cells/install",
  "cell/retire": "DELETE /cells/{typeKey}",
  "cell/update": "PATCH /cell-instances/{id}/config",
  "channel/bind": "POST /channels/{channelId}/bind",
  "channel/create_external": "POST /channels",
  "channel/delete_external": "DELETE /messaging/channels/{channelId}",
  "command/execute": "POST /commands/execute",
  "connection/delete_account": "DELETE /connectors/connections/{connectionId}",
  "document/create": "POST /documents",
  "document/update": "PATCH /documents/{documentId}",
  "entity/create": "POST /entities",
  "entity/delete": "DELETE /entities/{entityId}",
  "entity/delete_pack": "POST /entities/batch-delete",
  "entity/purge": "POST /entities/{entityId}/purge-request",
  "entity/transition": "PATCH /entities/{entityId}",
  "entity/update": "PATCH /entities/{entityId}",
  "entity/update_pack": "POST /entities/batch-update",
  "entity_facet/attach": "POST /entities/{entityId}/facets",
  "entity_facet/detach": "DELETE /facets/{facetId}",
  "entity_facet/update": "PATCH /facets/{facetId}",
  "facet/attach": "POST /entities/{entityId}/facets",
  "facet/detach": "DELETE /facets/{facetId}",
  "facet/update": "PATCH /facets/{facetId}",
  "focus_session/create": "POST /focus-sessions",
  "focus_session/orchestrate": "POST /focus-sessions/orchestrate",
  "focus_session/update": "PATCH /focus-sessions/{id}",
  "installation/request": "POST /installations/request",
  "knowledgeKey/archive": "DELETE /knowledge/{key}",
  "knowledgeKey/create": "POST /knowledge",
  "knowledgeKey/update": "PUT /knowledge/{key}",
  "library/organize": "POST /library/propose",
  "link/create": "POST /links",
  "messaging/delete_account": "DELETE /messaging/accounts/{accountId}",
  "messaging/import_history":
    "POST /messaging/accounts/{accountId}/import-history",
  "personality/archive": "POST /personalities/{slug}/archive",
  "personality/create": "POST /personalities",
  "personality/update": "PATCH /personalities/{slug}",
  "playbook/create": "POST /playbooks",
  "playbook/promote": "POST /playbooks/promote-from-session",
  "playbook/run": "POST /playbooks/{id}/run",
  "playbook/set_run_choice": "PUT /playbooks/{id}/run-choice",
  "playbook/update": "PATCH /playbooks/{id}",
  "profile/create": "POST /profiles",
  "profile/renderer.set": "POST /profiles/renderer",
  "project/create": "POST /projects",
  "project/delete": "DELETE /projects/{id}",
  "project/update": "PATCH /projects/{id}",
  "property_def/create": "POST /property-defs",
  "property_def/update": "PATCH /property-defs/{id}",
  "relation/create": "POST /relations",
  "relation/delete": "DELETE /relations/{relationId}",
  "relation_def/create": "POST /relation-defs",
  "rule/create": "POST /rules",
  "rule/update": "PATCH /rules/{id}",
  "secret/delete": "DELETE /vault/secrets/{id}",
  "skill/create": "POST /skills",
  "skill/delete": "DELETE /skills/{id}",
  "skill/update": "PATCH /agent-skills/{slug}",
  "surface/attach": "POST /surfaces/attach",
  "surface/create": "POST /surfaces",
  "surface/detach": "DELETE /surfaces/attach",
  "tool/bindCredential": "POST /tools/{id}/credentials",
  "tool/create": "POST /tools",
  "tool/delete": "DELETE /tools/{id}",
  "tool/provisionWebhook": "POST /tools/{id}/webhook",
  "tool/setAuthBinding": "POST /tools/{id}/auth-binding",
  "tool/unbindCredential": "DELETE /tools/{id}/credentials/{linkId}",
  "tool/update": "PATCH /tools/{id}",
  "track/create": "POST /tracks",
  "track/update": "PATCH /tracks/{id}",
  "vault/grant": "POST /vault/secrets/{id}/grant",
  "view/create": "POST /views",
  "view/update": "PATCH /views/{viewId}",
  "whiteboard/delete_shapes": "POST /whiteboards/{viewId}/placements",
  "whiteboard/place": "POST /whiteboards/{viewId}/placements",
  "whiteboard/update_shapes": "POST /whiteboards/{viewId}/placements",
  "widget/register": "POST /widget-definitions",
  "workspace/archive": "POST /workspaces/{workspaceId}/archive",
  "workspace/bind_need": "PUT /workspaces/{workspaceId}/needs/{need}",
  "workspace/create": "POST /workspaces/from-definition",
  "workspace/declare_source": "PATCH /workspaces/{workspaceId}/source-edges",
  "workspace/restore": "POST /workspaces/{workspaceId}/restore",
  "workspace/update": "PATCH /workspaces/{workspaceId}",
};

/** The types whose route is the same whatever they are filed on. */
export const ASKED_AT_BY_TYPE: Readonly<Record<string, string>> = {
  // The run plans the send, and files it for the automation's owner.
  "automation.send": "POST /automations/{automationId}/trigger",
  "capability.install": "POST /capabilities/apply",
  "capability.run": "POST /capabilities/execute",
  "dev.deploy_approval": "POST /proposals/dev-approval",
  "dev.plan_approval": "POST /proposals/dev-approval",
  "messaging.external.send": "POST /messaging/conversations/{threadId}/send",
  "provider.action": "POST /connectors/tool-execute",
};

/** Asked nowhere on the pod: said as it is, so nobody waits for a yes. */
const ASKED_NOWHERE: Readonly<Record<string, string>> = {
  "channel/channel.mcp.add":
    "An agent cannot have an MCP server added to a conversation, so nothing was asked. Go on with the tools you have, and tell the person what is missing.",
};

function whereItIsAsked(request: FilingRequest): string {
  const { targetType, proposalType } = request;
  // `entity.update` and `entities.update` say `update` of an entity.
  const said = `${targetType}/${proposalType.split(".").pop()}`;
  const own =
    (Object.hasOwn(ASKED_AT_BY_TYPE, proposalType) &&
      ASKED_AT_BY_TYPE[proposalType]) ||
    [doorOfRequest(request), said]
      .filter((kind) => Object.hasOwn(ASKED_AT, kind))
      .map((kind) => ASKED_AT[kind])[0];
  return own
    ? `This is not asked here, so nothing was asked. Use ${own}: it asks for an approval when one is needed.`
    : "This is not asked here, so nothing was asked. A person does it from its own page on the pod.";
}

/** Is a change to who may act: asked through its own door, by every key. */
export function refusesAccessChange(
  request: FilingRequest
): FilingRefusal | null {
  if (!ACCESS_DOORS.has(doorOfRequest(request))) return null;
  return {
    status: 403,
    error:
      "A change to who may act is asked through its own door, never filed as a proposal here.",
    code: "CREDENTIAL_PROPOSAL_NOT_FILED_HERE",
  };
}

/** Why this is not filed at the general door, or null. */
export function refusesToFileHere(
  request: FilingRequest
): FilingRefusal | null {
  const kind = doorOfRequest(request);
  if (!Object.hasOwn(FILED_HERE, kind))
    return {
      status: 403,
      error: Object.hasOwn(ASKED_NOWHERE, kind)
        ? ASKED_NOWHERE[kind]!
        : whereItIsAsked(request),
      code: "PROPOSAL_NOT_FILED_HERE",
    };
  const shape = FILED_HERE[kind as keyof typeof FILED_HERE].safeParse(
    request.data
  );
  if (shape.success && shape.data.threadId === request.targetId) return null;
  return {
    status: 400,
    error:
      "A message is asked for with threadId (the same as targetId), body and platform, and nothing else.",
    code: "PROPOSAL_SHAPE",
  };
}
