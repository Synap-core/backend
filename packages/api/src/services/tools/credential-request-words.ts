/**
 * Which tool and which credential a request to attach or detach one is about.
 * The payload carries ids only, so the words are looked up when it is filed.
 */
import { and, db, drizzleSql, eq } from "@synap/database";
import { entities, secrets, secretUsages, tools } from "@synap/database/schema";

/** The tools a secret is recorded as used by: what detaching it takes it off. */
export async function toolsUsingSecret(
  secretId: string
): Promise<Array<{ id: string; name: string; workspaceId: string | null }>> {
  return (
    db
      .select({
        id: tools.id,
        name: tools.name,
        workspaceId: tools.workspaceId,
      })
      .from(secretUsages)
      // `consumer_id` is text (a consumer is not always a row with a uuid).
      .innerJoin(
        tools,
        eq(secretUsages.consumerId, drizzleSql`${tools.id}::text`)
      )
      .where(
        and(
          eq(secretUsages.secretId, secretId),
          eq(secretUsages.consumerType, "tool")
        )
      )
      .orderBy(tools.name)
  );
}

export interface ToolCredentialNames {
  targetName?: string;
  toolNames?: string[];
  credentialName?: string;
  principalName?: string;
}

/** A secret is named only to its own person. */
export async function resolveToolCredentialNames(
  action: string,
  data: Record<string, unknown>,
  userId: string
): Promise<ToolCredentialNames> {
  const out: ToolCredentialNames = {};
  const secretId =
    typeof data.secretId === "string" ? data.secretId : undefined;

  if (secretId) {
    const [secret] = await db
      .select({ name: secrets.name, userId: secrets.userId })
      .from(secrets)
      .where(eq(secrets.id, secretId))
      .limit(1);
    if (secret?.userId === userId) out.credentialName = secret.name;
  }

  if (action === "bindCredential" && typeof data.id === "string") {
    const [tool] = await db
      .select({ name: tools.name })
      .from(tools)
      .where(eq(tools.id, data.id))
      .limit(1);
    if (tool) out.toolNames = [tool.name];
  } else if (action === "unbindCredential" && secretId) {
    const used = await toolsUsingSecret(secretId);
    if (used.length > 0) out.toolNames = used.map((t) => t.name);
  }
  out.targetName = out.toolNames?.[0];

  const principalId =
    typeof data.principalId === "string" ? data.principalId : undefined;
  if (principalId && data.principalType === "participant") {
    const { resolveActorNames } =
      await import("../../utils/resolve-actor-names.js");
    out.principalName = (await resolveActorNames([principalId])).get(
      principalId
    );
  } else if (principalId && data.principalType === "entity") {
    const { entityReadVisibleWhere } =
      await import("../../access/entity-read-floor.js");
    // A principal id is free text: only an entity's id can name one.
    if (/^[0-9a-f-]{36}$/i.test(principalId)) {
      const [entity] = await db
        .select({ title: entities.title })
        .from(entities)
        .where(
          and(eq(entities.id, principalId), entityReadVisibleWhere(userId))
        )
        .limit(1);
      out.principalName = entity?.title ?? undefined;
    }
  }
  return out;
}
