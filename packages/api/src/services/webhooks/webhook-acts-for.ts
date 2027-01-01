/**
 * Whom a tool's incoming webhook acts for. ONE rule: a webhook brings things in
 * for the person who connected it (`tools.created_by`), in the space of its
 * tool.
 *
 *  - The person: `webhook.ownerUserId` may repeat them, never name another.
 *  - The space: the tool's own. A pod-wide tool may name a space
 *    (`webhook.workspaceId`), one where that person may write.
 *  - They must still be there: a writing seat in the tool's space, or a place
 *    in the pod for a pod-wide tool.
 *
 * When one of these does not hold, the delivery is HELD: stored under the
 * person who connected the tool, not acted on, and it says why. The doors that
 * receive, the acts run from a stored delivery, the backfills and the sources
 * list all read the rule here; so do the saves (`assertWebhookNames`,
 * `assertMayChangeWebhookTrust`) and the door that makes the address.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  ownedByPerson,
  personOfOwner,
  presentParticipantWhere,
} from "@synap/database";
import { tools, users } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";
import { canWriteSpace } from "../../utils/workspace-write-access.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import type { ChangedWebhookTrust } from "../tools/webhook-token.js";
import {
  INBOUND_WEBHOOK_PROVIDERS,
  inboundWebhookProviderForTool,
  type InboundWebhookProvider,
} from "./inbound-webhook-providers.js";

export interface WebhookTool {
  createdBy: string;
  workspaceId: string | null;
}

/** Why a delivery is held. */
export type WebhookHeld = "away" | "person" | "space";

/** What a held delivery says of itself, and the log line with it. */
export const WEBHOOK_HELD_NOTE: Record<WebhookHeld | "gone", string> = {
  away: "stored only: the person who connected this tool can no longer write there",
  person:
    "stored only: this webhook names another person than the one who connected the tool",
  space: "stored only: this webhook names a space that is not its tool's",
  gone: "stored only: this tool was removed",
};

export interface WebhookActsFor {
  userId: string;
  workspaceId: string | null;
  held: WebhookHeld | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** `metadata.<provider>.webhook` of a tool, `{}` when it holds none. */
export function webhookPartOf(
  provider: InboundWebhookProvider,
  metadata: unknown
): Record<string, unknown> {
  const { metadataKey } = INBOUND_WEBHOOK_PROVIDERS[provider];
  const part = isRecord(metadata) ? metadata[metadataKey] : null;
  return isRecord(part) && isRecord(part.webhook) ? part.webhook : {};
}

/** Can the person who connected the tool no longer write where it is? */
export async function connectorIsAway(tool: WebhookTool): Promise<boolean> {
  if (tool.workspaceId)
    return !(await canWriteSpace(db, tool.workspaceId, tool.createdBy));
  const person = await personOfOwner(db, tool.createdBy);
  if (!person) return true;
  const [here] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, person), presentParticipantWhere(person)))
    .limit(1);
  return !here;
}

/** Does the webhook name another person than the one who connected the tool? */
export async function namesAnotherPerson(
  tool: WebhookTool,
  webhook: ChangedWebhookTrust
): Promise<boolean> {
  const named = webhook.ownerUserId ?? null;
  if (named === null || named === tool.createdBy) return false;
  return (
    typeof named !== "string" ||
    !(await ownedByPerson(db, tool.createdBy, named))
  );
}

/** Does the webhook name a space its tool does not give it? */
export async function namesAnotherSpace(
  tool: WebhookTool,
  webhook: ChangedWebhookTrust
): Promise<boolean> {
  const named = webhook.workspaceId ?? null;
  if (named === null) return false;
  if (tool.workspaceId) return named !== tool.workspaceId;
  return !isUuid(named) || !(await canWriteSpace(db, named, tool.createdBy));
}

/** The rule, for one tool and its webhook part. A FAILED read throws. */
export async function webhookActsFor(
  tool: WebhookTool,
  webhook: ChangedWebhookTrust
): Promise<WebhookActsFor> {
  const held: WebhookHeld | null = (await namesAnotherPerson(tool, webhook))
    ? "person"
    : (await connectorIsAway(tool))
      ? "away"
      : (await namesAnotherSpace(tool, webhook))
        ? "space"
        : null;
  if (held)
    return { userId: tool.createdBy, workspaceId: tool.workspaceId, held };
  return {
    userId: (webhook.ownerUserId as string | null) ?? tool.createdBy,
    workspaceId:
      tool.workspaceId ?? (webhook.workspaceId as string | null) ?? null,
    held,
  };
}

/**
 * The same rule at the moment a STORED delivery is acted on, which may be long
 * after it came: why it is held, or null when it may act.
 */
export async function storedDeliveryHeld(
  provider: InboundWebhookProvider,
  toolId: string,
  stored: { userId: string; workspaceId: string | null }
): Promise<WebhookHeld | "gone" | null> {
  const tool = await db.query.tools.findFirst({
    where: eq(tools.id, toolId),
    columns: { id: true, createdBy: true, workspaceId: true, metadata: true },
  });
  if (!tool) return "gone";
  const now = await webhookActsFor(
    tool,
    webhookPartOf(provider, tool.metadata)
  );
  if (now.held) return now.held;
  if (now.userId !== stored.userId) return "person";
  return now.workspaceId === (stored.workspaceId ?? null) ? null : "space";
}

/** The person who connected the tool, or for a pod-wide tool a pod admin. */
export async function ownsToolWebhook(
  userId: string,
  tool: WebhookTool
): Promise<boolean> {
  if (await ownedByPerson(db, tool.createdBy, userId)) return true;
  return !tool.workspaceId && (await isPodAdmin(userId));
}

/** The name of the person who connected the tool; null when they have none. */
async function connectedBy(tool: WebhookTool): Promise<string | null> {
  const person = (await personOfOwner(db, tool.createdBy)) ?? tool.createdBy;
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, person))
    .limit(1);
  return row?.name?.trim() || null;
}

/**
 * May this person connect the tool as their own? Only once the person who
 * connected it can no longer write where it is, and they themselves can.
 */
export async function mayConnectAsOwn(
  userId: string,
  tool: WebhookTool
): Promise<boolean> {
  if (tool.createdBy === userId || !(await connectorIsAway(tool))) return false;
  return tool.workspaceId
    ? canWriteSpace(db, tool.workspaceId, userId)
    : isPodAdmin(userId);
}

/** "Connected by Ada. Ask them …", for whoever cannot do it themselves. */
export async function refuseNotConnector(
  userId: string,
  tool: WebhookTool,
  askFor: string
): Promise<never> {
  const name = (await connectedBy(tool)) ?? "another person";
  const next = (await mayConnectAsOwn(userId, tool))
    ? "Make a new address to connect this tool as your own."
    : tool.workspaceId
      ? "Ask somebody who can write in this space to connect it again."
      : "Ask a pod admin to connect it again.";
  throw new TRPCError({
    code: "FORBIDDEN",
    message: (await connectorIsAway(tool))
      ? `Connected by ${name}, who can no longer write here. ${next}`
      : `Connected by ${name}. Ask them ${askFor}.`,
  });
}

/** A save may name only the person who connected the tool, and its space. */
export async function assertWebhookNames(
  tool: WebhookTool,
  changed: readonly ChangedWebhookTrust[]
): Promise<void> {
  for (const webhook of changed) {
    if (await namesAnotherPerson(tool, webhook))
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "A webhook brings things in for the person who connected its tool: it cannot name another person.",
      });
    if (await namesAnotherSpace(tool, webhook))
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "A webhook brings things in to the space of its tool: it cannot name another space.",
      });
  }
}

/** Only who connected the tool changes what its webhook trusts. */
export async function assertMayChangeWebhookTrust(
  userId: string,
  tool: WebhookTool,
  changed: readonly ChangedWebhookTrust[]
): Promise<void> {
  if (changed.length === 0 || (await ownsToolWebhook(userId, tool))) return;
  await refuseNotConnector(userId, tool, "to change its webhook");
}

/** What a tool's page says of its webhook; null when it has no address. */
export async function webhookStanding(
  userId: string,
  tool: WebhookTool & { name: string; metadata: unknown }
): Promise<{
  connectedBy: string | null;
  yours: boolean;
  held: "away" | "person" | "space" | null;
  /** Its provider signs what it sends, and no signing secret is set. */
  secretMissing: boolean;
} | null> {
  const provider = inboundWebhookProviderForTool(tool.name);
  if (!provider) return null;
  const webhook = webhookPartOf(provider, tool.metadata);
  if (!webhook.token) return null;
  return {
    connectedBy: await connectedBy(tool),
    yours: await ownedByPerson(db, tool.createdBy, userId),
    held: (await webhookActsFor(tool, webhook)).held,
    secretMissing:
      INBOUND_WEBHOOK_PROVIDERS[provider].signingSecret === "required" &&
      !webhook.secretVaultRef,
  };
}
