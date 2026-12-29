/**
 * How a client names itself over HTTP (`synap-bridge/0.6.0`,
 * `synap-cli/1.13.0`). One parser: usage telemetry, the access log and the
 * MCP door read it here. A self-declared label, never an authorization fact.
 */

/** The header a client names itself with: `<name>/<version>`. */
export const CLIENT_HEADER = "x-synap-client";

/** A usable `X-Synap-Client` value (visible ASCII, capped), else undefined. */
export function normalizeClient(
  raw: string | null | undefined
): string | undefined {
  const v = raw?.trim();
  return v && v.length <= 64 && /^[\x21-\x7E]+$/.test(v) ? v : undefined;
}
