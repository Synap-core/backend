/**
 * Test seed: every computer whose "Installs from the pod" switch is on gets
 * a live key carrying `host.runner`, as `setMachineHostsServices` leaves it.
 * The install doors refuse a computer whose switch is on but whose key does
 * not carry the scope (`INSTALLS_KEY_MISSING`), so a test that seeds the
 * switch on its own users row runs this after it. Idempotent.
 */
export const HOST_RUNNER_KEYS_SQL = `INSERT INTO api_keys (id, user_id, key_type, is_active, scope, created_at)
  SELECT gen_random_uuid(), u.id, 'user_pat', true, ARRAY['host.runner']::text[], now() - interval '1 day'
  FROM users u
  WHERE u.agent_type = 'machine'
    AND u.agent_metadata ->> 'hostsServices' = 'true'
    AND NOT EXISTS (
      SELECT 1 FROM api_keys k
      WHERE k.user_id = u.id AND k.revoked_at IS NULL AND 'host.runner' = ANY(k.scope)
    )`;
