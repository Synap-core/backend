/**
 * An added destination's credentials in the pod's secrets vault (W2b, design
 * 427051bd §1.3: secrets never in settings, a destination carries a
 * `vault://` reference). Stored the way `secretsVault.create` stores a value
 * a person typed (server-side encryption, the row id as AAD), and resolved
 * only to render the host plan for the backup loop.
 */
import { randomUUID } from "node:crypto";
import {
  db,
  sql,
  encryptServerSide,
  isServerVaultAvailable,
  parseVaultReference,
  resolveVaultSecret,
  SecretsVaultRepository,
  EventRepository,
} from "@synap/database";
import { makeVaultReference } from "@synap-core/types/vault";
import { resticEnvFromSecret } from "./destination-test.js";
import type { BackupAddedDestination, HostRepository } from "./plan.js";

export async function storeBackupCredential(input: {
  name: string;
  value: string;
  userId: string;
}): Promise<string> {
  if (!isServerVaultAvailable())
    throw new Error("the secrets vault is not available on this pod");
  const secretId = randomUUID();
  const blob = encryptServerSide(input.value, {
    column: "secrets.encrypted_data",
    rowId: secretId,
  });
  const repo = new SecretsVaultRepository(db, new EventRepository(sql));
  const secret = await repo.create(
    {
      id: secretId,
      name: input.name.slice(0, 255),
      type: "env_variable",
      category: "Backups",
      encryptedData: blob.encryptedData,
      iv: blob.iv,
      authTag: blob.authTag,
      hasTotp: false,
      passwordFingerprint: null,
    },
    input.userId
  );
  return makeVaultReference(secret.id);
}

/**
 * The added destinations with their credentials resolved, for plan.json.
 * Throws when one cannot be resolved: a host plan that silently drops a
 * destination would stop its copies with nothing said.
 */
export async function resolveHostRepositories(
  added: BackupAddedDestination[],
  resolve: (secretId: string, userId: string) => Promise<string | null> = (
    id,
    user
  ) => resolveVaultSecret(id, user)
): Promise<Omit<HostRepository, "files">[]> {
  return Promise.all(
    added.map(async (d) => {
      const ref = parseVaultReference(d.credentialRef);
      if (!ref) throw new Error(`destination ${d.id}: not a vault reference`);
      const value = await resolve(ref.secretId, d.addedBy);
      if (!value) throw new Error(`destination ${d.id}: credential unreadable`);
      return {
        id: d.id,
        repository: d.repository,
        env: resticEnvFromSecret(value),
      };
    })
  );
}
