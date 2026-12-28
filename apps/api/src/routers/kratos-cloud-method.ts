/**
 * Does THIS pod's Kratos actually run "Continue with Synap Cloud"?
 *
 * Discovery used to answer from the pod's own settings alone (a CP-pushed
 * issuer, approved, not switched off). Kratos has its own switch: its `oidc`
 * method is enabled only when the pod's `kratos.yml` was generated with the
 * pod's Cloud client, and stays off when provisioning failed. With it off,
 * every Cloud submit is a 404 ("This endpoint was disabled by system
 * administrator"), so the invite page's first and default way was a dead end
 * while discovery said `available: true` (founder, 22 Dec 2026).
 *
 * The one honest probe is Kratos itself: a login flow lists a `provider`
 * button (group `oidc`, value `cp`) exactly when the method is live and the
 * provider is configured. That is the same fact `RecoveryView` already reads
 * client-side.
 *
 * Three answers, never folded:
 *   - `live`    the flow offers the `cp` provider;
 *   - `off`     the flow came back and does not offer it (method disabled, or
 *               no `cp` provider): the Cloud door cannot work;
 *   - `unknown` Kratos did not answer in a way that says either (down, slow,
 *               not JSON). Not "off": the caller keeps its other answer and
 *               the submit's own fallback catches a real failure.
 */
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "kratos-cloud-method" });

export const CP_PROVIDER = "cp";

export type KratosCloudMethod = "live" | "off" | "unknown";

type FlowNode = {
  group?: string;
  attributes?: { name?: string; value?: unknown };
};

/** Pure: does this login flow's UI offer the Synap Cloud provider button? */
export function flowOffersCloud(flow: unknown): boolean {
  const nodes = (flow as { ui?: { nodes?: unknown } } | null)?.ui?.nodes;
  if (!Array.isArray(nodes)) return false;
  return (nodes as FlowNode[]).some(
    (n) =>
      n?.group === "oidc" &&
      n.attributes?.name === "provider" &&
      n.attributes.value === CP_PROVIDER
  );
}

const PROBE_TIMEOUT_MS = 3000;
/** A live answer is kept briefly: the page asks on every open, a probe makes a flow. */
const ANSWER_TTL_MS = 30_000;

let remembered: { at: number; answer: "live" | "off" } | null = null;

/** Tests only: forget the remembered answer. */
export function resetKratosCloudMethodCache(): void {
  remembered = null;
}

export async function probeKratosCloudMethod(
  kratosPublicUrl: string | undefined = process.env.KRATOS_PUBLIC_URL,
  now: () => number = Date.now
): Promise<KratosCloudMethod> {
  // No Kratos (LOCAL_MODE): there is no Cloud sign-in to be wrong about.
  if (!kratosPublicUrl) return "unknown";
  if (remembered && now() - remembered.at < ANSWER_TTL_MS) {
    return remembered.answer;
  }
  try {
    const res = await fetch(
      `${kratosPublicUrl.replace(/(?<!\/)\/+$/, "")}/self-service/login/browser`,
      {
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      }
    );
    // A browser that already holds a session is redirected, not given a
    // flow; the probe carries no cookie, so a non-200 here is Kratos' own
    // trouble and says nothing about the method.
    if (!res.ok) {
      logger.warn({ status: res.status }, "Kratos login-flow probe refused");
      return "unknown";
    }
    const answer = flowOffersCloud(await res.json()) ? "live" : "off";
    remembered = { at: now(), answer };
    return answer;
  } catch (err) {
    logger.warn({ err }, "Kratos login-flow probe failed");
    return "unknown";
  }
}
