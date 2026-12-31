/** Which keys hold a credential: the one rule for storing, logging and showing. */

/**
 * A payload key whose VALUE is a credential: `authorization_token`,
 * `access_token`, `client_secret`, `apiKey`, `password`, `Authorization`…
 * Narrower than the install-param rule (`isSecretParamName`, which matches
 * any `key`): a stored provider body keeps `keyRef`, `idempotencyKey`,
 * `keyword` — redacting those would corrupt a legitimate replay.
 */
const SECRET_PAYLOAD_KEY =
  /token|secret|password|passwd|passphrase|private[_-]?key|api[_-]?key|authorization|credential|cookie/i;

/**
 * A key NAMED after a credential that holds a POINTER to it, not the
 * credential: `secretId`, `credential_ids`, `tokenRef`, `npmTokenVaultRef`.
 * Masking one hid which secret an audit line or a stored body was about, and
 * made `carriesRedactedSecret` refuse to replay a body that held only an id.
 */
const SECRET_POINTER_KEY = /(?:id|ids|uuid|ref|refs)$/i;

/**
 * Is `key` a payload key whose value is a credential? The ONE key rule, read by
 * the pod's redaction (`api/src/utils/redact-secrets.ts`) and by the reading of
 * a request's fields (`proposals/readings/fields.ts`); the free-text scrubber names the same words for a quoted
 * `"key":"value"` pair.
 */
export function isSecretPayloadKey(key: string): boolean {
  return SECRET_PAYLOAD_KEY.test(key) && !SECRET_POINTER_KEY.test(key);
}
