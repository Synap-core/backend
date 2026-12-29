/**
 * THE write of a knowledge key, for every door that writes one by name: Hub
 * `POST` / `PUT` / `DELETE /knowledge…` and the MCP capture global lane.
 *
 *   - a NEW key is a create, governed (`checkPermissionOrPropose`,
 *     `knowledgeKey/create`): an agent's create follows its review rules
 *     (`proposed` is success), a person writes it; its author is the acting
 *     person, never a name the caller sends;
 *   - an EXISTING key is changed (updated or archived) only by its author or a
 *     writer in its space, or a pod admin for a pod-wide key
 *     (`mayChangeKnowledgeKey`), within the calling key's grant. It keeps its
 *     stored space and author. Changing one that exists is a person's act: an
 *     agent is refused, not proposed (no `knowledgeKey/update` or `/archive`
 *     door is declared).
 */

import { knowledgeKeysRepository, type KnowledgeKeyRow } from "@synap/database";
import {
  checkPermissionOrPropose,
  type PermissionResult,
} from "../../utils/permission-check.js";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { mayChangeKnowledgeKey } from "./may-change-knowledge-key.js";

export type KnowledgeKeyWrite =
  | { status: "written"; record: KnowledgeKeyRow }
  | { status: "not_found" }
  | { status: "refused"; reason: string }
  | {
      status: "proposed";
      perm: Extract<PermissionResult, { proposalId: string }>;
    };

export interface KnowledgeKeyWriteInput {
  /** The acting person (an agent key acts as its person). */
  userId: string;
  /** The acting agent, when an agent writes. */
  agentUserId?: string | null;
  key: string;
  value?: string;
  status?: string;
  /** Where a NEW key lands; null = pod-wide. An existing key keeps its own. */
  workspaceId?: string | null;
  namespace?: string;
  slug?: string;
}

const CHANGE_REFUSED =
  "needs write access in its space, or to be its author. Nothing was changed.";
const AGENT_REFUSED =
  "is a person's act: an agent may propose a new key, not change one that exists. Nothing was changed.";

/**
 * Create a key (Hub `POST /knowledge`): governed as `knowledgeKey/create`. An
 * existing key is returned as it is, unchanged (the repository's create).
 */
export async function createKnowledgeKey(
  input: KnowledgeKeyWriteInput
): Promise<KnowledgeKeyWrite> {
  const fields = {
    key: input.key,
    value: input.value ?? "",
    status: input.status ?? "active",
    workspaceId: input.workspaceId || undefined,
    author: input.userId,
  };
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId: input.agentUserId ?? undefined,
    workspaceId: fields.workspaceId ?? null,
    subjectType: "knowledgeKey",
    action: "create",
    data: { ...fields, namespace: input.namespace, slug: input.slug },
  });
  if ("denied" in perm && perm.denied) {
    return { status: "refused", reason: perm.reason ?? "Not permitted" };
  }
  if ("proposalId" in perm && perm.proposalId) {
    return { status: "proposed", perm };
  }
  return {
    status: "written",
    record: await knowledgeKeysRepository.create(fields),
  };
}

/** Write a key's value by name (Hub `PUT`, MCP global capture). */
export async function upsertKnowledgeKey(
  input: KnowledgeKeyWriteInput
): Promise<KnowledgeKeyWrite> {
  const existing = await knowledgeKeysRepository.getByKey(input.key);
  if (!existing) return createKnowledgeKey(input);

  const refusal = await changeRefusal(input, existing, "update", "Updating");
  if (refusal) return refusal;
  return {
    status: "written",
    record: await knowledgeKeysRepository.upsert(input.key, {
      key: input.key,
      value: input.value ?? "",
      status: input.status ?? "active",
      workspaceId: existing.workspaceId,
      author: existing.author ?? undefined,
    }),
  };
}

/** Archive a key by name (Hub `DELETE`). */
export async function archiveKnowledgeKey(
  input: KnowledgeKeyWriteInput
): Promise<KnowledgeKeyWrite> {
  const existing = await knowledgeKeysRepository.getByKey(input.key);
  if (!existing) return { status: "not_found" };

  const refusal = await changeRefusal(input, existing, "archive", "Archiving");
  if (refusal) return refusal;
  await knowledgeKeysRepository.archive(input.key);
  return {
    status: "written",
    record: { ...existing, status: "archived" },
  };
}

async function changeRefusal(
  input: KnowledgeKeyWriteInput,
  existing: KnowledgeKeyRow,
  action: "update" | "archive",
  verb: string
): Promise<KnowledgeKeyWrite | null> {
  if (!(await mayChangeKnowledgeKey(input.userId, existing))) {
    return {
      status: "refused",
      reason: `${verb} the knowledge key '${input.key}' ${CHANGE_REFUSED}`,
    };
  }
  if (input.agentUserId) {
    return {
      status: "refused",
      reason: `${verb} the knowledge key '${input.key}' ${AGENT_REFUSED}`,
    };
  }
  const denial = await grantWriteDenial({
    subjectType: "knowledgeKey",
    action,
    workspaceId: existing.workspaceId,
  });
  return denial ? { status: "refused", reason: denial } : null;
}
