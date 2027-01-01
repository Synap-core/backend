/**
 * A key in use at the very moment it is rotated, on the real database: a
 * request on another connection still reads it live before the rotation
 * commits, and remembers it. Once rotated, it no longer works.
 *
 * Real: the screens' rotation, the key service and its memory of verified keys,
 * the rows. Stubbed: the governance gate, the audit log, the facts' delivery.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** Runs inside the rotation's transaction, once the old key is ended in it. */
  beforeCommit: async (): Promise<void> => undefined,
}));

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    dispatchOwed: async () => 0,
    oweEvent: async (...args: Parameters<typeof actual.oweEvent>) => {
      await h.beforeCommit();
      return actual.oweEvent(...args);
    },
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));

import { db, sql } from "@synap/database";
import { apiKeyService } from "../services/api-keys.js";
import { apiKeysRouter } from "./api-keys.js";

const PERSON = randomUUID();
const keyId = randomUUID();
const secret = `synap_user_${randomUUID().replaceAll("-", "")}`;
const sha = createHash("sha256").update(secret).digest("hex");

beforeAll(async () => {
  await sql`INSERT INTO users (id, email, user_type) VALUES (${PERSON}, ${`${PERSON}@example.test`}, 'human')`;
  await sql`INSERT INTO pod_members (user_id, pod_role) VALUES (${PERSON}, 'member')`;
  await sql`INSERT INTO api_keys (id, user_id, key_name, key_prefix, key_hash, key_lookup_hash)
    VALUES (${keyId}, ${PERSON}, 'Laptop', 'synap_user_', ${`hash-${keyId}`}, ${sha})`;
});
afterAll(async () => {
  await sql`DELETE FROM event_outbox WHERE user_id = ${PERSON}`;
  await sql`DELETE FROM api_keys WHERE user_id = ${PERSON}`;
  await sql`DELETE FROM pod_members WHERE user_id = ${PERSON}`;
  await sql`DELETE FROM users WHERE id = ${PERSON}`;
});

it("used just before the rotation commits, it does not work after", async () => {
  const status = async () =>
    (await apiKeyService.getApiKeyStatus(secret)).status;
  let meanwhile: string | undefined;
  h.beforeCommit = async () => {
    meanwhile = await status();
  };

  await apiKeysRouter
    .createCaller({ db, authenticated: true, userId: PERSON } as never)
    .rotate({ keyId });

  expect(meanwhile).toBe("valid");
  expect(await status()).toBe("revoked");
});
