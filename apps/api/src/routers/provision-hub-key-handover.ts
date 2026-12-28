/**
 * The pod hands the Intelligence Service the Hub key it just minted for it.
 *
 * `register-intelligence` mints this IS's `is_internal` Hub key and used to
 * return it ONLY to whoever called the door. The IS keeps that key in its
 * directory and presents it on every call it makes into the pod outside a
 * person's turn: the agent roster sync (`POST /api/hub/agents/sync`, the
 * only writer of the pod's orchestrator row) above all. On the install path
 * the caller is the installer, which kept nothing, so the IS never held a key
 * and a fresh pod never got its orchestrator (lane L9, menteo-test: "no
 * active orchestrator agent").
 *
 * So the pod hands the key over itself, to the IS it just registered:
 * `POST {serviceUrl}/api/pod-link/hub-key`, authenticated by the IS service
 * key (`serviceUrl` is already pinned to the CP-signed JWT's
 * `intelligenceHubUrl` by the caller). The IS stores it on that customer and
 * syncs the roster at once.
 *
 * Runs in the background (never blocks the registration) and retries a
 * transient failure (network, timeout, 5xx, 408, 429) on a short backoff. A
 * 4xx refusal is final: retrying cannot change the answer (an IS that has no
 * such door yet answers 404). Never throws.
 */

import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "provision-hub-key-handover" });

/** Wait before retry n (0-based): about 6.5 minutes in all. */
export const HUB_KEY_HANDOVER_RETRY_DELAYS_MS = [
  2_000, 5_000, 15_000, 60_000, 300_000,
] as const;

const ATTEMPT_TIMEOUT_MS = 15_000;

export type HubKeyHandoverResult =
  | { delivered: true; attempts: number }
  | { delivered: false; attempts: number; reason: string };

export async function handHubKeyToIntelligence(
  params: {
    serviceUrl: string;
    serviceApiKey: string;
    hubProtocolApiKey: string;
  },
  opts: {
    /** Injectable for tests. */
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    delaysMs?: readonly number[];
    /**
     * Asked before every attempt: false once a later registration replaced this
     * key. Handing a dead key over would leave the IS holding a revoked key.
     */
    stillLive?: () => Promise<boolean>;
  } = {}
): Promise<HubKeyHandoverResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const delays = opts.delaysMs ?? HUB_KEY_HANDOVER_RETRY_DELAYS_MS;
  const url = `${params.serviceUrl.replace(/\/$/, "")}/api/pod-link/hub-key`;

  let reason = "not attempted";
  for (let attempt = 1; attempt <= delays.length + 1; attempt++) {
    try {
      if (opts.stillLive && !(await opts.stillLive())) {
        logger.warn(
          { serviceUrl: params.serviceUrl, attempt },
          "Hub key replaced by a newer registration — hand-over dropped"
        );
        return {
          delivered: false,
          attempts: attempt - 1,
          reason: "superseded",
        };
      }
      const res = await doFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${params.serviceApiKey}`,
        },
        body: JSON.stringify({ hubProtocolApiKey: params.hubProtocolApiKey }),
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
      if (res.ok) {
        logger.info(
          { serviceUrl: params.serviceUrl, attempts: attempt },
          "Hub key handed to the intelligence service"
        );
        return { delivered: true, attempts: attempt };
      }
      reason = `HTTP ${res.status}`;
      const transient =
        res.status >= 500 || res.status === 408 || res.status === 429;
      if (!transient) {
        logger.warn(
          { serviceUrl: params.serviceUrl, status: res.status },
          "The intelligence service refused the Hub key hand-over — not retried"
        );
        return { delivered: false, attempts: attempt, reason };
      }
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    if (attempt <= delays.length) {
      const delay = delays[attempt - 1]!;
      logger.warn(
        { serviceUrl: params.serviceUrl, attempt, delayMs: delay, reason },
        "Hub key hand-over to the intelligence service failed — retrying"
      );
      await sleep(delay);
    }
  }
  logger.error(
    { serviceUrl: params.serviceUrl, reason },
    "Hub key hand-over to the intelligence service failed after every retry — the IS cannot sync this pod's agents until the AI service is registered again"
  );
  return { delivered: false, attempts: delays.length + 1, reason };
}
