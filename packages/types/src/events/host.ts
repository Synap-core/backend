/**
 * THE HOST EVENT CONTRACT — a computer or server reporting its own health.
 *
 * `host.health` arrives through the ONE observation door
 * (`hubProtocol.observations.append`), which checks it against
 * `HostHealthPayload` (`fact-catalog/payloads.ts`, the one declaration).
 * The host decides `healthy` with its own policy; the pod relays it to the
 * automations that trigger on `host.health`.
 *
 * `host.silent.completed` and `host.recovered.completed` are the POD's own
 * facts (it noticed, or stopped noticing, silence). They end in a reserved
 * phase, so the door refuses them from any producer: a host cannot report
 * its own freeze, and nothing else may say it for the pod.
 */

import { HostHealthPayload } from "../fact-catalog/payloads.js";

export const HOST_EVENT_TYPES = {
  health: "host.health",
  silent: "host.silent.completed",
  recovered: "host.recovered.completed",
} as const;

export type HostPayloadCheck =
  | { contract: false }
  | { contract: true; ok: true }
  | { contract: true; ok: false; error: string };

/** Check a `host.health` observation's payload; any other type is outside the contract. */
export function checkHostPayload(
  type: string,
  data: unknown
): HostPayloadCheck {
  if (type !== HOST_EVENT_TYPES.health) return { contract: false };
  const parsed = HostHealthPayload.safeParse(data);
  if (parsed.success) return { contract: true, ok: true };
  return {
    contract: true,
    ok: false,
    error: `${type}: ${parsed.error.issues
      .map((i) => `${i.path.join(".") || "data"}: ${i.message}`)
      .join("; ")}`,
  };
}
