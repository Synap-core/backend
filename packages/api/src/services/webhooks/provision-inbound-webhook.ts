/**
 * The ONE door that mints the token of a token-in-path inbound webhook
 * (`POST /api/webhooks/<provider>/:token`) and hands back the full URL.
 *
 * Before it, no code wrote `metadata.<provider>.webhook.token`: the templates
 * said "provisioned at install time" and the only writer was `tools.update`,
 * which REPLACES metadata wholesale. Every caller goes through here — the tRPC
 * `tools.provisionWebhook` (apps), Hub REST `POST /tools/:id/webhook` (Eve,
 * CLI, IS) and the capability install (`applyCapabilityDefinition`).
 *
 * - The provider is derived from the tool row's NAME through
 *   `INBOUND_WEBHOOK_PROVIDERS` (the name the route resolves), never passed in,
 *   so the caller cannot mint a token the route will never read.
 * - Authorization: the row must be visible to the caller (else 404, existence
 *   is not leaked), then the address is shown to, and renewed by, the person
 *   who connected the tool, or a pod admin for a pod-wide tool. Anybody else is
 *   told whom to ask.
 * - Connecting it again: once that person can no longer write where the tool is,
 *   whoever may write there renews the address (`rotate`) and the tool becomes
 *   theirs: `created_by`, a new address, no signing secret of the former one.
 * - Idempotent: an existing token is returned unchanged unless `rotate`.
 * - Merge, never clobber: only `metadata[key].webhook.token` changes; every
 *   other metadata key and webhook field (secretVaultRef, seen, …) survives.
 *   Read and written under a row lock, so two concurrent first mints converge
 *   on one token.
 * - The token (32 random bytes, base64url) is returned to this caller only. It
 *   is never logged, and the audit row records the provider, not the token.
 * - `signingSecret` (the secret the provider signs its deliveries with, e.g.
 *   Cal.com's webhook secret): for a provider whose route verifies one
 *   (`INBOUND_WEBHOOK_PROVIDERS[...].signingSecret`), it is encrypted into the
 *   vault and `webhook.secretVaultRef` is MERGED in, under the same row lock
 *   — before this door nothing wrote that key, so a Cal.com or Mailgun webhook
 *   could never be accepted. The route redeems the secret as the person who
 *   connected the tool, so only they may set it, into their own vault. Setting
 *   it again rewrites the
 *   same vault row. It is never logged, returned, or put in the audit row.
 */
import { randomBytes } from "crypto";
import { TRPCError } from "@trpc/server";
import { and, db, eq, ownedByPerson } from "@synap/database";
import { tools } from "@synap/database/schema";
import { userVisibleWhere } from "../../utils/user-visible-where.js";
import { getWorkspaceRole } from "../../utils/workspace-role.js";
import { podPublicOrigin } from "../../utils/deep-links.js";
import { auditLog } from "../../utils/audit-log.js";
import { isFormToolMetadata } from "../forms/form-definition.js";
import { standingMark } from "../capabilities/shared-key-target.js";
import {
  INBOUND_WEBHOOK_PROVIDERS,
  inboundWebhookProviderForTool,
  type InboundWebhookProvider,
} from "./inbound-webhook-providers.js";
import {
  mayConnectAsOwn,
  namesAnotherPerson,
  namesAnotherSpace,
  ownsToolWebhook,
  refuseNotConnector,
} from "./webhook-acts-for.js";
import {
  assertWebhookSecretVault,
  storeWebhookSecret,
  type WebhookSecretTx,
} from "./webhook-secret-vault.js";

export interface ProvisionInboundWebhookInput {
  userId: string;
  toolId: string;
  /** Replace an existing token. The old URL stops working at once. */
  rotate?: boolean;
  /**
   * The provider's webhook signing secret, given by a person. Stored in the
   * vault; only its reference lands on the tool. Never echoed back.
   */
  signingSecret?: string;
}

export interface ProvisionedInboundWebhook {
  provider: InboundWebhookProvider;
  /** `<PUBLIC_URL origin>/api/webhooks/<provider>/<token>`. */
  url: string;
  /** True when an existing token was replaced. */
  rotated: boolean;
  /** Keys the route still needs before it accepts a delivery. */
  missingConfig: string[];
  /** True when this call stored a signing secret (never the secret itself). */
  signingSecretSet?: true;
  /** The manual step on the provider's side, or null when unchecked. */
  setupStep: string | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function provisionInboundWebhook(
  input: ProvisionInboundWebhookInput
): Promise<ProvisionedInboundWebhook> {
  const origin = podPublicOrigin();
  if (!origin) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This pod has no PUBLIC_URL, so it has no address a webhook can be sent to. Set PUBLIC_URL and try again.",
    });
  }

  const tool = await db.query.tools.findFirst({
    where: and(
      eq(tools.id, input.toolId),
      userVisibleWhere(tools.workspaceId, input.userId)
    ),
    columns: {
      id: true,
      name: true,
      workspaceId: true,
      createdBy: true,
      metadata: true,
    },
  });
  if (!tool) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Tool ${input.toolId} not found`,
    });
  }
  if (isFormToolMetadata(tool.metadata)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This tool is a public form. Manage it through the forms door (forms.*), not the generic tool doors.",
    });
  }
  const provider = inboundWebhookProviderForTool(tool.name);
  if (!provider) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Tool "${tool.name}" does not receive webhooks.`,
    });
  }
  const reconnects =
    input.rotate === true && (await mayConnectAsOwn(input.userId, tool));
  if (!reconnects && !(await ownsToolWebhook(input.userId, tool)))
    await refuseNotConnector(input.userId, tool, "for its address");
  const connected = {
    createdBy: reconnects ? input.userId : tool.createdBy,
    workspaceId: tool.workspaceId,
  };

  const spec = INBOUND_WEBHOOK_PROVIDERS[provider];
  const signingSecret = input.signingSecret?.trim() || undefined;
  if (input.signingSecret !== undefined && !signingSecret) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The signing secret is empty.",
    });
  }
  if (signingSecret && spec.signingSecret === "none") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `The ${provider} webhook is not signed with a secret, so there is none to set.`,
    });
  }
  if (signingSecret) assertWebhookSecretVault();

  const notTheirs =
    input.rotate || signingSecret
      ? await namedForOthers(
          asRecord(asRecord(asRecord(tool.metadata)[spec.metadataKey]).webhook),
          connected,
          reconnects
        )
      : [];
  // A tool that changes hands stays on only when its new person may turn it on.
  const mayTurnOn =
    !tool.workspaceId ||
    (await getWorkspaceRole(input.userId, tool.workspaceId)) === "owner";

  const minted = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        metadata: tools.metadata,
        createdBy: tools.createdBy,
        workspaceId: tools.workspaceId,
        approved: tools.approved,
        methodOf: tools.methodOf,
        credentialRef: tools.credentialRef,
        config: tools.config,
        executor: tools.executor,
        kind: tools.kind,
        targetVouchedBy: tools.targetVouchedBy,
      })
      .from(tools)
      .where(eq(tools.id, tool.id))
      .for("update")
      .limit(1);
    if (!locked) return null;
    if (locked.createdBy !== tool.createdBy)
      throw new TRPCError({
        code: "CONFLICT",
        message: "Somebody else has just connected this tool.",
      });
    const metadata = asRecord(locked.metadata);
    const domain = asRecord(metadata[spec.metadataKey]);
    const before = asRecord(domain.webhook);
    // A new address or a new secret starts from who connected the tool.
    const webhook =
      input.rotate || signingSecret ? without(before, notTheirs) : before;
    const current =
      typeof webhook.token === "string" && webhook.token.length > 0
        ? webhook.token
        : null;
    const secretVaultRef = signingSecret
      ? await storeSigningSecret(tx, {
          userId: input.userId,
          webhookOwnerId:
            typeof webhook.ownerUserId === "string"
              ? webhook.ownerUserId
              : connected.createdBy,
          toolId: tool.id,
          workspaceId: tool.workspaceId,
          provider,
          signingSecret,
          currentRef:
            typeof webhook.secretVaultRef === "string"
              ? webhook.secretVaultRef
              : null,
        })
      : null;
    if (current && !input.rotate && !secretVaultRef) {
      return { token: current, rotated: false, wrote: false, webhook };
    }
    const token =
      current && !input.rotate
        ? current
        : randomBytes(32).toString("base64url");
    const next: Record<string, unknown> = {
      ...webhook,
      token,
      // Whose vault the route reads it from: an agent's tool is its person's.
      ...(secretVaultRef ? { secretVaultRef } : {}),
      ...(secretVaultRef && connected.createdBy !== input.userId
        ? { ownerUserId: input.userId }
        : {}),
    };
    await tx
      .update(tools)
      .set({
        metadata: {
          ...metadata,
          [spec.metadataKey]: { ...domain, webhook: next },
        },
        ...(reconnects
          ? {
              createdBy: input.userId,
              agentUserId: null,
              // Where it sends a shared key was set under the former creator.
              targetVouchedBy: await standingMark(tx, locked),
              approved: locked.approved && mayTurnOn,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(tools.id, tool.id));
    return {
      token,
      rotated: current !== null && token !== current,
      wrote: true,
      webhook: next,
    };
  });
  if (!minted) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Tool ${input.toolId} not found`,
    });
  }

  if (minted.wrote) {
    void auditLog({
      subjectType: "tool",
      action: "update",
      phase: "completed",
      subjectId: tool.id,
      userId: input.userId,
      workspaceId: tool.workspaceId,
      data: {
        webhook: provider,
        rotated: minted.rotated,
        ...(reconnects ? { connectedBefore: tool.createdBy } : {}),
        ...(signingSecret ? { signingSecret: "set" } : {}),
      },
    });
  }

  return {
    provider,
    url: `${origin}/api/webhooks/${provider}/${minted.token}`,
    rotated: minted.rotated,
    missingConfig: spec.requiredConfig.filter((k) => !minted.webhook[k]),
    setupStep: spec.setupStep,
    ...(signingSecret ? { signingSecretSet: true as const } : {}),
  };
}

/**
 * What a webhook holds that is not of the person who connected the tool:
 * another person or space it names, and a signing secret kept in another vault.
 */
async function namedForOthers(
  webhook: Record<string, unknown>,
  tool: { createdBy: string; workspaceId: string | null },
  reconnects: boolean
): Promise<string[]> {
  return [
    ...(reconnects || (await namesAnotherPerson(tool, webhook))
      ? ["ownerUserId", "secretVaultRef"]
      : []),
    ...(reconnects || (await namesAnotherSpace(tool, webhook))
      ? ["workspaceId"]
      : []),
  ];
}

function without(
  webhook: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(webhook).filter(([key]) => !keys.includes(key))
  );
}

/**
 * Encrypt a webhook signing secret into the vault of the person the route
 * redeems it as (`storeWebhookSecret`), and return its `vault://<id>`
 * reference. Setting it again rewrites the row the tool already points at.
 */
async function storeSigningSecret(
  tx: WebhookSecretTx,
  input: {
    userId: string;
    webhookOwnerId: string;
    toolId: string;
    workspaceId: string | null;
    provider: InboundWebhookProvider;
    signingSecret: string;
    currentRef: string | null;
  }
): Promise<string> {
  if (!(await ownedByPerson(tx, input.webhookOwnerId, input.userId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the person who connected this tool can set its signing secret: it is kept in their vault, where the webhook reads it.",
    });
  }
  return storeWebhookSecret(tx, {
    userId: input.userId,
    workspaceId: input.workspaceId,
    currentRef: input.currentRef,
    name: `${input.provider} webhook signing secret`,
    description: `Verifies the signature of ${input.provider} webhook deliveries to this pod (tool ${input.toolId}).`,
    serviceId: `webhook:${input.provider}:${input.toolId}`,
    plaintext: input.signingSecret,
  });
}

/** One installed tool's webhook, as a capability install reports it. */
export type InstalledToolWebhook =
  | ({ tool: string; toolId: string } & ProvisionedInboundWebhook)
  | {
      tool: string;
      toolId: string;
      provider: InboundWebhookProvider;
      error: string;
    };

/**
 * The capability-install step: provision the webhook of every installed tool
 * whose provider calls the pod with a token in the path. A tool still waiting
 * on a proposal (no id yet) has nothing to provision. A failure is REPORTED
 * per tool, never thrown: the tools and skills are already written, so
 * throwing would abort a finished install, and swallowing it would hand back
 * an install that silently has no webhook.
 */
export async function provisionInstalledToolWebhooks(
  installed: ReadonlyArray<{ name: string; toolId: string | null }>,
  userId: string
): Promise<InstalledToolWebhook[]> {
  const out: InstalledToolWebhook[] = [];
  for (const t of installed) {
    const provider = inboundWebhookProviderForTool(t.name);
    if (!provider || !t.toolId) continue;
    try {
      const provisioned = await provisionInboundWebhook({
        userId,
        toolId: t.toolId,
      });
      out.push({ tool: t.name, toolId: t.toolId, ...provisioned });
    } catch (err) {
      out.push({
        tool: t.name,
        toolId: t.toolId,
        provider,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}
