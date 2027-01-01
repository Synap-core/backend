/**
 * THE write of a knowledge key, for every door that writes one by name: Hub
 * `POST` / `PUT` / `DELETE /knowledge…` and the MCP capture global lane, and
 * the approve executors that replay it (`executors/knowledge-key.ts`).
 *
 *   - a NEW key is a create (`knowledgeKey/create`);
 *   - an EXISTING key is updated (`knowledgeKey/update`) or archived
 *     (`knowledgeKey/archive`) only by a person who may change it
 *     (`mayChangeKnowledgeKey`: a writer in its space; a pod-wide key, its
 *     author or a pod admin). It keeps its stored space and author;
 *   - every write is governed (`checkPermissionOrPropose`): an agent's follows
 *     its review rules (`proposed` is success), a person's applies, a key's
 *     grant bounds both. The proposal carries what the reviewer reads: the
 *     key, its space, the value it replaces and the new one;
 *   - the author is the person writing; a sent `author` that names someone
 *     else is refused.
 */

import {
  db,
  eq,
  knowledgeKeysRepository,
  workspaces,
  type KnowledgeKeyRow,
} from "@synap/database";
import {
  checkPermissionOrPropose,
  type PermissionResult,
} from "../../utils/permission-check.js";
import { actingPerson } from "../../utils/stored-row-write.js";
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
  /** The author the caller sent, if any: it must be the one writing. */
  author?: string | null;
}

/** Create a key (Hub `POST /knowledge`). An existing key is returned as it is. */
export async function createKnowledgeKey(
  input: KnowledgeKeyWriteInput
): Promise<KnowledgeKeyWrite> {
  const authorRefused = await authorRefusal(input);
  if (authorRefused) return authorRefused;
  const workspaceId = input.workspaceId || null;
  const fields = {
    key: input.key,
    value: input.value ?? "",
    status: input.status ?? "active",
    workspaceId: workspaceId ?? undefined,
    author: input.userId,
  };
  const gate = gateOutcome(
    await checkPermissionOrPropose({
      ...gateCaller(input),
      workspaceId,
      subjectType: "knowledgeKey",
      action: "create",
      data: {
        ...fields,
        namespace: input.namespace,
        slug: input.slug,
        spaceName: await spaceNameOf(workspaceId),
      },
    })
  );
  if (gate) return gate;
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
  const authorRefused = await authorRefusal(input);
  if (authorRefused) return authorRefused;
  const value = input.value ?? "";
  const status = input.status ?? "active";
  const refused = await changeRefusal(input, existing, "Updating");
  if (refused) return refused;
  const gate = gateOutcome(
    await checkPermissionOrPropose({
      ...gateCaller(input),
      workspaceId: existing.workspaceId,
      subjectType: "knowledgeKey",
      action: "update",
      data: {
        key: input.key,
        value,
        status,
        workspaceId: existing.workspaceId,
        spaceName: await spaceNameOf(existing.workspaceId),
        before: existing.value,
      },
    })
  );
  if (gate) return gate;
  const record = await applyKnowledgeKeyUpdate(input.key, value, status);
  return record ? { status: "written", record } : { status: "not_found" };
}

/** Archive a key by name (Hub `DELETE`). */
export async function archiveKnowledgeKey(
  input: KnowledgeKeyWriteInput
): Promise<KnowledgeKeyWrite> {
  const existing = await knowledgeKeysRepository.getByKey(input.key);
  if (!existing) return { status: "not_found" };
  const refused = await changeRefusal(input, existing, "Archiving");
  if (refused) return refused;
  const gate = gateOutcome(
    await checkPermissionOrPropose({
      ...gateCaller(input),
      workspaceId: existing.workspaceId,
      subjectType: "knowledgeKey",
      action: "archive",
      data: {
        key: input.key,
        workspaceId: existing.workspaceId,
        spaceName: await spaceNameOf(existing.workspaceId),
        before: existing.value,
      },
    })
  );
  if (gate) return gate;
  await knowledgeKeysRepository.archive(input.key);
  return { status: "written", record: { ...existing, status: "archived" } };
}

/**
 * Apply an update to an existing key: its value and status; its space and
 * author stay as stored. The direct path and the approve executor both write
 * through here. Null when the key no longer exists.
 */
export async function applyKnowledgeKeyUpdate(
  key: string,
  value: string,
  status: string
): Promise<KnowledgeKeyRow | null> {
  return knowledgeKeysRepository.update(key, { value, status });
}

/** Who the gate judges: the person, and the agent when one acts. */
function gateCaller(input: KnowledgeKeyWriteInput) {
  return {
    userId: input.userId,
    agentUserId: input.agentUserId ?? undefined,
  };
}

/** The gate's answer as this write's: refused, proposed, or null (apply). */
function gateOutcome(perm: PermissionResult): KnowledgeKeyWrite | null {
  if ("denied" in perm && perm.denied) {
    return { status: "refused", reason: perm.reason ?? "Not permitted" };
  }
  if ("proposalId" in perm && perm.proposalId) {
    return { status: "proposed", perm };
  }
  return null;
}

/** Asked by the direct write of the caller, and by an approval of the approver. */
export async function changeRefusal(
  input: Pick<KnowledgeKeyWriteInput, "userId" | "key">,
  existing: KnowledgeKeyRow,
  verb: "Updating" | "Archiving"
): Promise<Extract<KnowledgeKeyWrite, { status: "refused" }> | null> {
  if (await mayChangeKnowledgeKey(input.userId, existing)) return null;
  return {
    status: "refused",
    reason: `${verb} the knowledge key '${input.key}' needs write access in its space, or to be its author. Nothing was changed.`,
  };
}

async function authorRefusal(
  input: KnowledgeKeyWriteInput
): Promise<KnowledgeKeyWrite | null> {
  const sent = input.author;
  if (!sent || sent === input.userId || sent === input.agentUserId) {
    return null;
  }
  if ((await actingPerson(sent)) === (await actingPerson(input.userId))) {
    return null;
  }
  return {
    status: "refused",
    reason: `The author of a knowledge key is the person writing it; 'author' names someone else. Nothing was changed.`,
  };
}

/** The space's name, for the reviewer; null for a pod-wide key. */
async function spaceNameOf(workspaceId: string | null): Promise<string | null> {
  if (!workspaceId) return null;
  const [row] = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return row?.name ?? null;
}
