/**
 * A vault reference, `vault://<secret-uuid>` or `vault://<secret-uuid>/<field>`:
 * the pure parser, with no database client, so a repository or a pure helper
 * can read one. `vault-resolver.ts` re-exports both functions (their public
 * door, `@synap/database`).
 */

/** Pattern: vault://secret-uuid or vault://secret-uuid/field-name */
const VAULT_REF_PATTERN = /^vault:\/\/([0-9a-f-]{36})(?:\/(.+))?$/;

/**
 * Check if a string is a vault reference.
 */
export function isVaultReference(value: string): boolean {
  return VAULT_REF_PATTERN.test(value);
}

/**
 * Parse a vault reference string.
 * Returns null if the string is not a valid vault reference.
 */
export function parseVaultReference(
  value: string
): { secretId: string; fieldName?: string } | null {
  const match = value.match(VAULT_REF_PATTERN);
  if (!match) return null;
  return {
    secretId: match[1],
    fieldName: match[2] || undefined,
  };
}
