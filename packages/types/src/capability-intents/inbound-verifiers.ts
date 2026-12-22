/**
 * THE CLOSED INBOUND-VERIFIER LIST: how the pod knows who sent a delivery.
 *
 * The intake type says what comes in; the provider picks one of these (see
 * `intake-types.ts`). Adding a member is a reviewed change: its test pins the
 * set. No route reads this list yet.
 *
 * Pure and dependency-free, like the rest of this leaf subpath.
 */
export const INBOUND_VERIFIERS = [
  /** GitHub's `X-Hub-Signature-256` over the raw body, with the connection's own secret. */
  "github-hmac",
  /**
   * The control plane checked the sender; the pod checks the CP's signed token.
   * Not the `cp-relay` source-config provider type, which is outbound.
   */
  "cp-relay",
  /** `sha256=<hex>` HMAC of the raw body, with a webhook subscription's secret. */
  "hmac-sha256",
  /** Cal.com's `x-cal-signature-256`: bare hex HMAC of the raw body. */
  "calcom-hmac",
  /** Fireflies' `x-hub-signature`: `sha256=<hex>` HMAC of the raw body. */
  "fireflies-hmac",
  /** Mailgun's `signature` field: HMAC of its timestamp and token, not of the body. */
  "mailgun-hmac",
  /** Unipile's `unipile-signature`: HMAC of the raw body, with the endpoint's secret. */
  "unipile-hmac",
  /** No signature: the unguessable token in the URL path is the secret. */
  "url-token",
] as const;

export type InboundVerifier = (typeof INBOUND_VERIFIERS)[number];

/** True when `value` is a verifier of the closed list. */
export function isInboundVerifier(value: unknown): value is InboundVerifier {
  return (INBOUND_VERIFIERS as readonly unknown[]).includes(value);
}
