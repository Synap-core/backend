/**
 * The secret-body pattern of the write wrapper.
 *
 * The opt-in Hub `Idempotency-Key` MIDDLEWARE that lived here is retired
 * (plan 7684aee5 A, PR 3; finding 31a0529b): it claimed a receipt around
 * `next()` and read `c.res` afterwards, so when the request guard answered
 * 503 first it took that 503 for the handler's answer and released its claim,
 * and a timed-out keyed write ran again on retry. Every Hub write route now
 * runs under the one write wrapper (`guarded-write.ts`,
 * `services/write-receipts/write-requests.ts`), which reads the
 * `Idempotency-Key` header itself and holds the handler's own answer.
 *
 * What remains:
 *  - {@link DEFAULT_SECRET_BODY_PATTERN}: a response body that looks like it
 *    carries a secret is never kept for a replay (`guarded-write.ts`).
 *
 * The body-keyed in-memory store (`entities.updateMany`) and every other
 * per-door dedup are retired (plan 7684aee5 A, PR 4): the one wrapper holds a
 * retry.
 */

/**
 * Default regex for response bodies that should never be cached. Matches the
 * common secret field names emitted by the hub protocol surface — kept in
 * sync with the auth/setup/vault routes — and a JSON key named exactly
 * `"token"` (every Hub response carrying one is a credential: magic link,
 * device and key-request tokens, the IS delegation, the GitHub pass). Add new
 * field names here if a new endpoint starts returning a one-shot secret.
 */
export const DEFAULT_SECRET_BODY_PATTERN =
  /\b(hubApiKey|subToken|apiKey|provisioningToken|sessionToken|secret|privateKey|kratosSecret)\b|"token"\s*:/i;
