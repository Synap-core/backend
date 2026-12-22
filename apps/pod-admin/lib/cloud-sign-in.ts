/**
 * The pod's own answer to "does it offer Synap Cloud sign-in?"
 * (`GET /api/federation/discovery`), read server-side by the pages that need
 * it: `/connect` (the approved issuer) and `/invite/[token]` (whether to show
 * "Continue with Synap Cloud"). `available` is false when Cloud is not set up,
 * its issuer is not approved, or the owner turned Cloud sign-in off.
 *
 * A failed read is `null`, never `available: false`: each caller decides what
 * a failure means for it (both hide the Cloud door, failing closed; the pod's
 * Kratos hooks refuse a Cloud sign-in it does not allow anyway).
 */
import { podCallerHeaders } from "./pod-caller-headers";

const INTERNAL_POD_URL = process.env.POD_URL ?? "http://localhost:4000";

/** Why the pod does not offer Cloud sign-in (set only when `available` is false). */
export type CloudOffReason =
  | "not_configured"
  | "issuer_not_approved"
  | "turned_off"
  | "sign_in_unavailable";

export interface CloudSignInDiscovery {
  available: boolean;
  issuerUrl: string | null;
  reason?: CloudOffReason | null;
}

/**
 * Why Cloud is not offered, when the person should be told. Discovery says why
 * (`reason`); two reasons are the admin's doing and the invitee is told
 * ("turned off", "not working"). A pod that never set Cloud up
 * (`not_configured`, `issuer_not_approved`) just does not show the way: there
 * is nothing to explain to someone who never expected it. A failed discovery
 * read (`null`) hides the way quietly too.
 */
export type CloudNotice = "turned_off" | "sign_in_unavailable";
export function cloudNotice(
  cloud: CloudSignInDiscovery | null
): CloudNotice | null {
  if (!cloud || cloud.available) return null;
  return cloud.reason === "turned_off" || cloud.reason === "sign_in_unavailable"
    ? cloud.reason
    : null;
}

export async function readCloudSignIn(
  incoming: Headers
): Promise<CloudSignInDiscovery | null> {
  try {
    const res = await fetch(`${INTERNAL_POD_URL}/api/federation/discovery`, {
      headers: podCallerHeaders(incoming),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      cloudSignIn?: {
        available?: boolean;
        issuerUrl?: string | null;
        reason?: CloudOffReason;
      };
    };
    if (!body.cloudSignIn) return null;
    return {
      available: body.cloudSignIn.available === true,
      issuerUrl: body.cloudSignIn.issuerUrl ?? null,
      reason: body.cloudSignIn.reason ?? null,
    };
  } catch {
    return null;
  }
}
