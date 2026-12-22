/**
 * What `resolveVaultSecret` (@synap/database) does, read from a PGlite
 * `secrets` table — for a suite that mocks `@synap/database` with a PGlite
 * `db`: the real resolver reads the pod's own pg client (`client-pg.js`),
 * which such a suite has none of, so it never sees the suite's rows.
 *
 * Same rules as the real one: the person's OWN row (`user_id`), live
 * (`deleted_at` null), server-mode, decrypted with its row id as the binding;
 * anything else is null. `decrypt` is the real `decryptServerSide`, passed in
 * by the mock factory (importing `@synap/database` here would import the
 * module being mocked).
 */

type Query = <T>(sql: string, params: unknown[]) => Promise<{ rows: T[] }>;
type Decrypt = (
  blob: { encryptedData: string; iv: string; authTag: string },
  ref: { column: string; rowId: string }
) => string;

export function pgliteResolveVaultSecret(
  client: () => { query: Query },
  decrypt: Decrypt
): (secretId: string, userId: string) => Promise<string | null> {
  return async (secretId, userId) => {
    const { rows } = await client().query<{
      id: string;
      encrypted_data: string;
      iv: string;
      auth_tag: string;
    }>(
      `select id, encrypted_data, iv, auth_tag from secrets
       where id = $1 and user_id = $2 and deleted_at is null and encryption_mode = 'server'`,
      [secretId, userId]
    );
    const row = rows[0];
    if (!row) return null;
    try {
      return decrypt(
        {
          encryptedData: row.encrypted_data,
          iv: row.iv,
          authTag: row.auth_tag,
        },
        { column: "secrets.encrypted_data", rowId: row.id }
      );
    } catch {
      return null;
    }
  };
}
