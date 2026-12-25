/**
 * Email through a person's OWN Google connection, behind the one send door
 * (`sendExternalMessage`). The connection is the one the Google tools already
 * use (`nango://google`); nothing new is connected here.
 *
 *  - MAILBOXES. Each of the person's Google connections is a messaging account
 *    (`messaging_accounts`, provider `gmail`, `external_id` = the connection's
 *    id, `metadata.via = "google"`), named by its address. The list is read
 *    live for THAT person (`listConnectionsResult(userId)`): a colleague's
 *    mailbox is never in it. A connection that is gone is marked disconnected,
 *    so a request made for it does not go out from another one.
 *  - THE RIGHT TO SEND. `metadata.canSend` is false only when Google said which
 *    rights were granted and none of them sends mail; unknown stays unknown and
 *    Google's own refusal decides.
 *  - THE CONVERSATION. A sent mail's thread and message ids are Gmail's, the
 *    ids the Gmail sync stores, so a mail sent here and read back later is one
 *    message in one conversation.
 */
import { db, and, eq, isNull, drizzleSql } from "@synap/database";
import { messagingAccounts, tools } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import type { ConnectionBroker } from "./ConnectionBroker.js";
import type { SentMessage, StartedChat } from "./MessagingConnector.js";
import { plainMailRaw } from "./mail-mime.js";
import { resolveBroker } from "./index.js";
import { MessagingAccountService } from "../services/messaging-account-service.js";

const logger = createLogger({ module: "google-mail" });

/** The provider tag of a Google mailbox and its conversations. */
export const GMAIL_PROVIDER = "gmail";
const GOOGLE_REF = "nango://google";
const GMAIL_HOST = "https://gmail.googleapis.com";
const SEND_SCOPES: ReadonlySet<string> = new Set([
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
]);

/** The words `messaging.send` and the playbooks use for a mail. */
export const isMailProvider = (provider: string | null | undefined): boolean =>
  ["email", GMAIL_PROVIDER].includes((provider ?? "").toLowerCase());

/** The enabled Google tool's connection key, or null when there is none. */
async function googleConfigKey(): Promise<string | null> {
  const [tool] = await db
    .select({ config: tools.config })
    .from(tools)
    .where(
      and(
        eq(tools.credentialRef, GOOGLE_REF),
        eq(tools.approved, true),
        isNull(tools.workspaceId)
      )
    )
    .limit(1);
  if (!tool) return null;
  const key = (tool.config as Record<string, unknown> | null)
    ?.providerConfigKey;
  return typeof key === "string" && key ? key : "google";
}

/** The broker, or null when this pod has none. A broker fault throws. */
async function googleBroker(): Promise<ConnectionBroker | null> {
  const resolved = await resolveBroker("nango");
  if (resolved.ok) return resolved.broker;
  if (resolved.reason === "not-configured") return null;
  throw new Error(
    `The connection service could not be read: ${resolved.error}`
  );
}

/**
 * Bring the person's Google mailboxes up to date. Throws when the connections
 * could not be read: "not read" is never "none connected".
 */
export async function refreshGoogleMailboxes(userId: string): Promise<void> {
  const key = await googleConfigKey();
  const broker = key ? await googleBroker() : null;
  const known = await db
    .select({
      externalId: messagingAccounts.externalId,
      displayName: messagingAccounts.displayName,
      status: messagingAccounts.status,
      metadata: messagingAccounts.metadata,
    })
    .from(messagingAccounts)
    .where(
      and(
        eq(messagingAccounts.userId, userId),
        eq(messagingAccounts.provider, GMAIL_PROVIDER),
        drizzleSql`${messagingAccounts.metadata} ->> 'via' = 'google'`
      )
    );
  if (!key || !broker) {
    if (known.length === 0) return;
  }
  const listed =
    key && broker
      ? await broker.listConnectionsResult(userId)
      : { ok: true as const, connections: [] };
  if (!listed.ok) {
    throw new Error(
      `Your Google connections could not be read: ${listed.error}`
    );
  }
  const live = listed.connections.filter((c) => c.provider === key);
  for (const connection of live) {
    const id = connection.connectionId;
    const before = known.find((k) => k.externalId === id);
    const read = await broker!.getConnectionResult(userId, key!, id);
    const status =
      connection.hasError || (!read.ok && read.reason === "needs_reauth")
        ? ("reconnection_required" as const)
        : ("connected" as const);
    const scopes = read.ok ? read.connection?.grantedScopes : undefined;
    const canSend = scopes ? scopes.some((s) => SEND_SCOPES.has(s)) : null;
    const meta = (before?.metadata ?? {}) as Record<string, unknown>;
    const address =
      typeof meta.address === "string"
        ? meta.address
        : status === "connected"
          ? await addressOf(broker!, userId, key!, id)
          : null;
    const displayName = address ?? "Google account (address not readable)";
    if (
      before?.status === status &&
      before.displayName === displayName &&
      (meta.canSend ?? null) === canSend
    ) {
      continue;
    }
    await MessagingAccountService.upsert({
      userId,
      provider: GMAIL_PROVIDER,
      externalId: id,
      displayName,
      status,
      metadata: {
        via: "google",
        providerConfigKey: key!,
        canSend,
        ...(address ? { address } : {}),
      },
    });
  }
  for (const gone of known) {
    if (
      gone.status !== "disconnected" &&
      !live.some((c) => c.connectionId === gone.externalId)
    ) {
      await MessagingAccountService.setStatusForUser({
        userId,
        provider: GMAIL_PROVIDER,
        externalId: gone.externalId,
        status: "disconnected",
      });
    }
  }
}

/** The mailbox's own address, or null when Google does not let us read it. */
async function addressOf(
  broker: ConnectionBroker,
  userId: string,
  providerConfigKey: string,
  connectionId: string
): Promise<string | null> {
  try {
    const res = await broker.proxyRequest({
      userId,
      connectionId,
      providerConfigKey,
      method: "GET",
      path: "/gmail/v1/users/me/profile",
      baseUrlOverride: GMAIL_HOST,
    });
    const email = (res.body as { emailAddress?: unknown } | null)?.emailAddress;
    return res.status === 200 && typeof email === "string" ? email : null;
  } catch (err) {
    logger.warn({ err }, "a Google mailbox's address could not be read");
    return null;
  }
}

/** A person's Google mailbox by its connection, or null when it is not one. */
export async function googleMailboxOf(
  userId: string,
  accountId: string
): Promise<{
  address: string | null;
  canSend: boolean | null;
  key: string;
} | null> {
  const [row] = await db
    .select({ metadata: messagingAccounts.metadata })
    .from(messagingAccounts)
    .where(
      and(
        eq(messagingAccounts.userId, userId),
        eq(messagingAccounts.provider, GMAIL_PROVIDER),
        eq(messagingAccounts.externalId, accountId)
      )
    )
    .limit(1);
  const meta = (row?.metadata ?? {}) as Record<string, unknown>;
  if (meta.via !== "google") return null;
  return {
    address: typeof meta.address === "string" ? meta.address : null,
    canSend: typeof meta.canSend === "boolean" ? meta.canSend : null,
    key:
      typeof meta.providerConfigKey === "string"
        ? meta.providerConfigKey
        : "google",
  };
}

/** What a reply needs of the conversation it answers. */
export interface MailReply {
  threadId: string;
  subject: string | null;
  inReplyTo: string | null;
  references: string | null;
}

const messageOf = (status: number, body: unknown): string => {
  const m = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return `Gmail send failed: ${status} — ${typeof m === "string" ? m : "no reason given"}`;
};

/** Gmail for one person's mailbox. The send door owns every decision. */
export class GoogleMail {
  constructor(
    private readonly broker: ConnectionBroker,
    private readonly userId: string,
    private readonly key: string
  ) {}

  static async for(userId: string, key: string): Promise<GoogleMail> {
    const broker = await googleBroker();
    if (!broker)
      throw new Error("No connection service is set up on this pod.");
    return new GoogleMail(broker, userId, key);
  }

  private call(
    connectionId: string,
    method: string,
    path: string,
    body?: unknown
  ) {
    return this.broker.proxyRequest({
      userId: this.userId,
      connectionId,
      providerConfigKey: this.key,
      method,
      path,
      ...(body === undefined ? {} : { body }),
      baseUrlOverride: GMAIL_HOST,
    });
  }

  /** READ: the last message of a thread, for the reply's headers. */
  async readReply(connectionId: string, threadId: string): Promise<MailReply> {
    const res = await this.call(
      connectionId,
      "GET",
      `/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References`
    );
    if (res.status !== 200) throw new Error(messageOf(res.status, res.body));
    const list = (res.body as { messages?: unknown[] } | null)?.messages ?? [];
    const last = list[list.length - 1] as
      | { payload?: { headers?: Array<{ name?: string; value?: string }> } }
      | undefined;
    const header = (name: string) =>
      last?.payload?.headers?.find(
        (h) => h.name?.toLowerCase() === name.toLowerCase()
      )?.value ?? null;
    const id = header("Message-ID");
    return {
      threadId,
      subject: header("Subject"),
      inReplyTo: id,
      references: [header("References"), id].filter(Boolean).join(" ") || null,
    };
  }

  /**
   * Send one mail. A 4xx is Gmail refusing (nothing went out); anything else
   * that is not a clear answer throws without a 4xx status, so the caller never
   * sends it a second time.
   */
  async send(
    connectionId: string,
    mail: { to: string; subject: string; body: string },
    reply?: MailReply | null
  ): Promise<StartedChat & SentMessage> {
    const res = await this.call(
      connectionId,
      "POST",
      "/gmail/v1/users/me/messages/send",
      {
        raw: plainMailRaw({
          ...mail,
          inReplyTo: reply?.inReplyTo,
          references: reply?.references,
        }),
        ...(reply ? { threadId: reply.threadId } : {}),
      }
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(messageOf(res.status, res.body));
    }
    const sent = res.body as { id?: unknown; threadId?: unknown } | null;
    if (typeof sent?.threadId !== "string") {
      throw new Error(
        "Gmail send: the mail was sent but the answer names no thread"
      );
    }
    return {
      chatId: sent.threadId,
      messageId: typeof sent.id === "string" ? sent.id : null,
    };
  }
}
