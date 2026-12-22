/**
 * The MAIL record's words (L2, design ef365da9 D3): one mail is an entity of
 * the system kind `mail`. A synced thread's shape writer emits one per
 * message and the connection sync lands it (gate, fact, refresh); the push
 * doors (L2b) will land theirs through their own governed door. The thread
 * stays a channel with its messages; the record is the message as a thing of
 * its own. Pure: the seeder and the stamps name the kind and its provenance
 * from here.
 */

/** The kind's slug. */
export const MAIL_KIND = "mail" as const;

/**
 * What a delivery came through, agreed with the trust-model lane (session
 * 4eb8c83c): a connection sync, a webhook subscription, a tool's own push
 * door (Mailgun), or an agent's key (the Hub messaging door).
 */
export const MAIL_SOURCE_KINDS = [
  "connection",
  "webhook_subscription",
  "tool_webhook",
  "agent_key",
] as const;
export type MailSourceKind = (typeof MAIL_SOURCE_KINDS)[number];

/** `data.sync.provenance` of the fact a new mail record owes. */
export interface MailProvenance {
  source: { kind: MailSourceKind; id: string };
  /** The provider's id of this delivery, when it has one. */
  deliveryId?: string | null;
}
