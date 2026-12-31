/**
 * A public link's token as its row keeps it (0613), sealed through the
 * field-crypto door:
 *   - with SYNAP_FIELD_KEYS, an envelope bound to its row;
 *   - with SYNAP_SERVICE_ENCRYPTION_KEY alone, the older format: encrypted, but
 *     NOT bound to a row;
 *   - with neither, nothing is kept.
 * So what refuses another row's value, whatever the format, is the check of the
 * opened token against this row's own hash. Who may open one is
 * `public-link.ts`, its only reader.
 */

import { FieldCryptoError, decryptField, encryptField } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { verifyToken } from "../../utils/share-token.js";

const logger = createLogger({ module: "kept-token" });

/** The token as its row keeps it; null when this pod cannot encrypt it. */
export function sealShareToken(token: string, shareId: string): string | null {
  try {
    return encryptField(token, {
      column: "resource_shares.token_encrypted",
      rowId: shareId,
    });
  } catch (err) {
    if (!(err instanceof FieldCryptoError)) throw err;
    logger.warn(
      { shareId, code: err.code },
      "A public link was not kept: this pod cannot encrypt it"
    );
    return null;
  }
}

/** The token a row keeps, or null: none kept, or not the row's token. */
export function openShareToken(row: {
  id: string;
  tokenHash: string | null;
  tokenEncrypted: string | null;
}): string | null {
  if (!row.tokenEncrypted || !row.tokenHash) return null;
  try {
    const token = decryptField(row.tokenEncrypted, {
      column: "resource_shares.token_encrypted",
      rowId: row.id,
    });
    return verifyToken(token, row.tokenHash) ? token : null;
  } catch (err) {
    if (!(err instanceof FieldCryptoError)) throw err;
    logger.warn(
      { shareId: row.id, code: err.code },
      "A kept public link could not be read"
    );
    return null;
  }
}
