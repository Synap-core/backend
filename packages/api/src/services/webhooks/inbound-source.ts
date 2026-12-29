/**
 * INBOUND WEBHOOK SOURCES — where an outside service (a GitHub org webhook, a
 * form tool, a CI) posts signed events INTO a space. Founder decisions
 * 2026-10-27 (f6852c36 / 4872b139): GitHub events reach the pod through ONE
 * generic door, and the integration is configuration.
 *
 * A source is a `webhook_subscriptions` row with `direction = 'inbound'`
 * (0362): no url, never delivered to (both outbound producers select
 * `outbound` only), one per (space, name). The outside service posts to
 * `/api/webhooks/inbound/:id` (`routers/webhooks-inbound.ts`), signed
 * `sha256=<hmac>` with the source's secret under `X-Synap-Signature` or
 * `X-Hub-Signature-256`; the door fires the space's automations whose
 * `triggerConfig.webhookSubscriptionId` is the source.
 *
 * A SOURCE IS A CREDENTIAL, minted only by a PERSON (a fresh-auth door), or
 * by a person's console approval of a named `inbound_source.connect` proposal
 * (decision abaaa696, amending f6852c36 / 4872b139;
 * `connect-inbound-source.ts`): the sender must hold its secret, and whoever
 * holds it can post events that fire the space's automations with no agent in
 * their causal chain. The secret is shown ONCE: on create, and again only by
 * replacing it (`rotateInboundWebhookSecret`, the old one stops at once). The
 * connect approval shows it to no one: it hands it to the host in the same
 * function and keeps it in memory only.
 *
 * The secret is KEPT in the source owner's vault (0562, design 2168f4cf §3):
 * `secret_ref` holds its `vault://<id>` reference, `secret` stays NULL, and
 * the inbound door redeems it as the owner (`webhook-secret-vault.ts`, the
 * same doors `provisionInboundWebhook` keeps a provider's secret with). A pod
 * whose vault has no server key cannot make or rotate a source. A source made
 * before 0562 keeps its plain `secret` until it is rotated.
 *
 * An automation (an agent's, a package install's, a template's) only
 * DECLARES the source it listens to, by name (`triggerConfig.webhookSource.name`):
 * its insert and update doors and the template install BIND to the space's
 * source of that name when it exists (`bindWebhookSourceDeclaration` in
 * @synap/database, which never creates one), and creating the source later
 * binds every automation in the space that declared it
 * (`createInboundWebhookSource`). Either order works; no door but a person's
 * (or a person's approval of a connect proposal) mints the credential.
 *
 * Every door here takes a workspace the caller has already been checked
 * against: the router's doors are POD ADMIN only. Creating a source binds
 * only its creator's own automations: whoever holds its secret feeds what it
 * binds (`bindDeclaringAutomations`).
 */

import { randomBytes, randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  drizzleSql,
  isUniqueViolation,
  automations,
  webhookSubscriptions,
  bindWebhookSourceDeclaration,
  findInboundWebhookSourceRow,
  readWebhookSourceDeclaration,
  INBOUND_WEBHOOK_SOURCE_COLUMNS,
  WebhookSourceDeclarationError,
  type InboundSourceService,
  type InboundWebhookSourceRow,
} from "@synap/database";
import {
  assertWebhookSecretVault,
  storeWebhookSecret,
  type WebhookSecretTx,
} from "./webhook-secret-vault.js";
import { ownedBySql } from "../automations/owner-rule.js";

/** The generic inbound door (apps/api mounts `webhooksInboundRouter` at `/api/webhooks`). */
export const INBOUND_WEBHOOK_PATH_PREFIX = "/api/webhooks/inbound/";

/**
 * Where the outside service posts. `url` is null when the pod does not know
 * its own public address (`PUBLIC_URL` unset): the path is still exact, and a
 * guessed host would be a confident wrong answer.
 */
export function inboundWebhookAddress(id: string): {
  path: string;
  url: string | null;
} {
  const path = `${INBOUND_WEBHOOK_PATH_PREFIX}${id}`;
  const origin = process.env.PUBLIC_URL?.trim().replace(/(?<!\/)\/+$/, "");
  return { path, url: origin ? `${origin}${path}` : null };
}

export interface InboundWebhookSource {
  id: string;
  name: string;
  workspaceId: string;
  active: boolean;
  createdAt: Date;
  lastTriggeredAt: Date | null;
  /**
   * The service the source belongs to (`github`): its deliveries are typed by
   * that service's package map and recorded as facts in the space (0577).
   * Null = a plain source.
   */
  service: InboundSourceService | null;
  /** The door's path, always known. */
  inboundPath: string;
  /** The full payload URL, or null when the pod has no `PUBLIC_URL`. */
  inboundUrl: string | null;
}

function toSource(row: InboundWebhookSourceRow): InboundWebhookSource {
  const address = inboundWebhookAddress(row.id);
  return {
    id: row.id,
    name: row.name,
    // Every inbound source is created in a space (the doors below require it).
    workspaceId: row.workspaceId as string,
    active: row.active,
    createdAt: row.createdAt,
    lastTriggeredAt: row.lastTriggeredAt,
    service: row.service,
    inboundPath: address.path,
    inboundUrl: address.url,
  };
}

const newSecret = () => randomBytes(32).toString("hex");

/** The vault row of a source's secret: named for the source, bound to its id. */
export function sourceSecretLabel(id: string, name: string) {
  return {
    name: `Webhook source "${name}" signing secret`,
    description: `Verifies the signature of deliveries to this pod's inbound webhook source ${id}.`,
    serviceId: `webhook:inbound:${id}`,
  };
}

const isInboundIn = (workspaceId: string) =>
  and(
    eq(webhookSubscriptions.workspaceId, workspaceId),
    eq(webhookSubscriptions.direction, "inbound")
  );

/** A space's inbound sources, newest first. Never the secret. */
export async function listInboundWebhookSources(
  workspaceId: string
): Promise<InboundWebhookSource[]> {
  const rows = await db
    .select(INBOUND_WEBHOOK_SOURCE_COLUMNS)
    .from(webhookSubscriptions)
    .where(isInboundIn(workspaceId))
    .orderBy(drizzleSql`${webhookSubscriptions.createdAt} desc`);
  return rows.map(toSource);
}

/** The space's source with this name (case-insensitive), or null. */
export async function findInboundWebhookSourceByName(
  workspaceId: string,
  name: string
): Promise<InboundWebhookSource | null> {
  const row = await findInboundWebhookSourceRow(db, workspaceId, name);
  return row ? toSource(row) : null;
}

/**
 * Create a source in a space (a PERSON's door: the routers guard it with fresh
 * authentication). Returns the secret — the ONLY time it is read back; the
 * caller shows it to the person once. The secret goes into the creator's
 * vault and the row keeps only its reference, in ONE transaction with the
 * row and the binding below. A name the space already uses is a 409 naming
 * the holder. Binds the space's automations that declared this name
 * (`boundAutomations`).
 */
export async function createInboundWebhookSource(input: {
  userId: string;
  workspaceId: string;
  name: string;
  /** Mark the source as a service's (`github`) from the start. */
  service?: InboundSourceService;
}): Promise<{
  source: InboundWebhookSource;
  secret: string;
  boundAutomations: number;
}> {
  const name = input.name.trim();
  if (!name) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A webhook source needs a name.",
    });
  }
  assertWebhookSecretVault();
  const secret = newSecret();
  const id = randomUUID();
  try {
    return await db.transaction(async (tx) => {
      const secretRef = await storeWebhookSecret(tx, {
        userId: input.userId,
        workspaceId: input.workspaceId,
        currentRef: null,
        ...sourceSecretLabel(id, name),
        plaintext: secret,
      });
      const [row] = await tx
        .insert(webhookSubscriptions)
        .values({
          id,
          userId: input.userId,
          workspaceId: input.workspaceId,
          direction: "inbound",
          name,
          url: null,
          eventTypes: [],
          secret: null,
          secretRef,
          service: input.service ?? null,
          active: true,
        })
        .returning(INBOUND_WEBHOOK_SOURCE_COLUMNS);
      const source = toSource(row!);
      const boundAutomations = await bindDeclaringAutomations(
        tx,
        source,
        input.userId
      );
      return { source, secret, boundAutomations };
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const holder = await findInboundWebhookSourceByName(
      input.workspaceId,
      name
    );
    throw new TRPCError({
      code: "CONFLICT",
      message: `This space already has a webhook source named "${holder?.name ?? name}". Replace its secret instead of creating a second one.`,
    });
  }
}

/**
 * Replace a source's secret and return the new one, ONCE. The old secret
 * stops verifying at once (the door reads the row on every request). The new
 * one is kept in the source OWNER's vault (the door redeems it as the owner),
 * rewriting the vault row the source already points at; a source made before
 * 0562 moves its secret into the vault here and loses its plain one.
 */
export async function rotateInboundWebhookSecret(input: {
  id: string;
  workspaceId: string;
}): Promise<{ source: InboundWebhookSource; secret: string }> {
  assertWebhookSecretVault();
  const secret = newSecret();
  const row = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        userId: webhookSubscriptions.userId,
        name: webhookSubscriptions.name,
        secretRef: webhookSubscriptions.secretRef,
      })
      .from(webhookSubscriptions)
      .where(
        and(
          eq(webhookSubscriptions.id, input.id),
          isInboundIn(input.workspaceId)
        )
      )
      .for("update")
      .limit(1);
    if (!current) return null;
    const secretRef = await storeWebhookSecret(tx, {
      userId: current.userId,
      workspaceId: input.workspaceId,
      currentRef: current.secretRef,
      ...sourceSecretLabel(input.id, current.name),
      plaintext: secret,
    });
    const [updated] = await tx
      .update(webhookSubscriptions)
      .set({ secret: null, secretRef })
      .where(eq(webhookSubscriptions.id, input.id))
      .returning(INBOUND_WEBHOOK_SOURCE_COLUMNS);
    return updated ?? null;
  });
  if (!row) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Webhook source not found in this space.",
    });
  }
  return { source: toSource(row), secret };
}

/**
 * Mark an existing source as a service's, or clear the mark (`null`): the
 * one-call "adopt as GitHub" for a hook a person made by hand. From then on
 * its deliveries are typed (`services/github/github-webhook-delivery.ts`);
 * deliveries it already received stay as they were (never re-typed). The
 * secret, the name and the automations bound to it are untouched.
 */
export async function setInboundWebhookSourceService(input: {
  id: string;
  workspaceId: string;
  service: InboundSourceService | null;
}): Promise<InboundWebhookSource> {
  const [updated] = await db
    .update(webhookSubscriptions)
    .set({ service: input.service })
    .where(
      and(eq(webhookSubscriptions.id, input.id), isInboundIn(input.workspaceId))
    )
    .returning(INBOUND_WEBHOOK_SOURCE_COLUMNS);
  if (!updated) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Webhook source not found in this space.",
    });
  }
  return toSource(updated);
}

/** A refused declaration as the doors' 400. */
function asBadRequest(err: unknown): never {
  if (err instanceof WebhookSourceDeclarationError) {
    throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
  }
  throw err;
}

/**
 * The declared source of a trigger config (`triggerConfig.webhookSource`), or
 * null; a malformed one is a 400 (`readWebhookSourceDeclaration`).
 */
export function declaredWebhookSource(
  triggerType: string | undefined,
  triggerConfig: Record<string, unknown> | undefined
): { name: string } | null {
  try {
    return readWebhookSourceDeclaration(triggerType, triggerConfig);
  } catch (err) {
    return asBadRequest(err);
  }
}

/**
 * Bind an automation's DECLARED source to this space's source of that name
 * (`bindWebhookSourceDeclaration`, which never creates one): the config with
 * `webhookSubscriptionId` set and the source, or the config as is and
 * `source: null` while the space has none. Called by the automation insert
 * and update doors AFTER governance.
 */
export async function bindDeclaredWebhookSource(input: {
  workspaceId: string | null | undefined;
  triggerType: string | undefined;
  triggerConfig: Record<string, unknown>;
}): Promise<{
  triggerConfig: Record<string, unknown>;
  source: InboundWebhookSource | null;
}> {
  const bound = await bindWebhookSourceDeclaration(db, input).catch(
    asBadRequest
  );
  return {
    triggerConfig: bound.triggerConfig,
    source: bound.source ? toSource(bound.source) : null,
  };
}

/**
 * The other half of the binding: a source a person just created binds every
 * automation of its space that declared its name and that is theirs — installed before the
 * source existed, or bound to a source of that name since deleted (the name
 * is unique per space, so the declaration means THIS source). A derived value
 * of the person's own act, written with a version bump like any
 * definition-affecting change. Returns how many automations it bound.
 */
async function bindDeclaringAutomations(
  tx: WebhookSecretTx,
  source: InboundWebhookSource,
  /** The person creating the source. */
  creatorId: string
): Promise<number> {
  const bound = await tx
    .update(automations)
    .set({
      triggerConfig: drizzleSql`${automations.triggerConfig} || jsonb_build_object('webhookSubscriptionId', ${source.id}::text)`,
      version: drizzleSql`${automations.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(automations.workspaceId, source.workspaceId),
        eq(automations.triggerType, "webhook"),
        drizzleSql`lower(${automations.triggerConfig}->'webhookSource'->>'name') = lower(${source.name})`,
        // Whoever holds the source's secret feeds what it binds, and an
        // automation runs as its owner: a source binds only its creator's
        // automations (`owner-rule.ts`). Another member's binds when its
        // owner saves it (`bindDeclaredWebhookSource` in the update door).
        ownedBySql(automations.createdBy, creatorId)
      )
    )
    .returning({ id: automations.id });
  return bound.length;
}
