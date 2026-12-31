/**
 * The email /login pre-fills from an OAuth `login_hint` (OIDC Core §3.1.2.1).
 * A Synap app opening the pod's sign-in already knows who is signing in (the
 * invite's email, the account it held); /authorize forwards the hint to the
 * consent screen, and the sign-in that consent bounces to reads it back from
 * its `return` URL (or from its own `?login_hint=`).
 *
 * A HINT, never trusted (`cleanLoginHint`, shared with the pod's
 * /authorize, decides what is kept).
 */
import {
  cleanLoginHint,
  cleanSignInHint,
  type SignInHint,
} from "@synap-core/types/sign-in";
import { FIRST_PARTY_CLIENT_NAMES } from "@synap-core/types/vocabulary";
import { signInT } from "./sign-in-copy";

const CONSENT_PATH = "/oauth/consent";

/** The consent request this sign-in returns to, or null. */
function consentRequest(returnTo: string): URLSearchParams | null {
  let url: URL;
  try {
    url = new URL(returnTo, "http://x");
  } catch {
    return null;
  }
  return url.pathname === CONSENT_PATH ? url.searchParams : null;
}

/**
 * Why a signed-in person is asked to sign in again (`/login?refresh=1`): the
 * app that asked, when it is a consent's re-confirmation; else the console's
 * own settings.
 */
export function signInAgainReason(returnTo: string): string {
  const consent = consentRequest(returnTo);
  const t = signInT();
  if (!consent) return t("signInAgain.settings");
  const clientId = consent.get("client_id");
  // A Synap app is named; any other app is not (its name is its own words).
  const name = clientId ? FIRST_PARTY_CLIENT_NAMES[clientId] : undefined;
  return name ? t("signInAgain.app", { name }) : t("signInAgain.anApp");
}

/** The hint for this sign-in: `?login_hint=`, else the consent it returns to. */
export function loginHintFor(
  direct: string | undefined,
  returnTo: string
): string | null {
  if (direct !== undefined) return cleanLoginHint(direct);
  return cleanLoginHint(consentRequest(returnTo)?.get("login_hint"));
}

/**
 * The app's `synap_sign_in` hint for this sign-in (`cloud`: it came from a
 * Synap Cloud pod chooser): `?synap_sign_in=`, else the consent it returns to
 * (where `/authorize` put it). Only that value is read.
 */
export function signInHintFor(
  direct: string | undefined,
  returnTo: string
): SignInHint | null {
  if (direct !== undefined) return cleanSignInHint(direct);
  return cleanSignInHint(consentRequest(returnTo)?.get("synap_sign_in"));
}

/**
 * May `/login` press Synap Cloud by itself: the page-level conditions (no flow
 * id, no refresh, a Cloud-allowed credential). Here, not beside the start it
 * allows (`lib/cloud-auto-start.ts`): the page asks it on the server, and that
 * file reads browser-only code.
 */
export function autoStartsCloud(opts: {
  hint: string | null;
  flowId: string | null;
  refresh: boolean;
  podCredentialOnly: boolean;
}): boolean {
  return (
    cleanSignInHint(opts.hint) === "cloud" &&
    opts.flowId === null &&
    !opts.refresh &&
    !opts.podCredentialOnly
  );
}

interface FlowNodes {
  ui: { nodes: Array<{ type?: string; attributes?: { name?: unknown } }> };
}

/**
 * The flow's first values with the hint in its `identifier` field, when the
 * flow has one and Kratos left it empty (a re-confirmation fills it itself).
 */
export function withLoginHint(
  values: Record<string, string>,
  flow: FlowNodes,
  hint: string | null
): Record<string, string> {
  if (!hint || values.identifier) return values;
  const hasIdentifier = flow.ui.nodes.some(
    (n) => n.type === "input" && n.attributes?.name === "identifier"
  );
  return hasIdentifier ? { ...values, identifier: hint } : values;
}

/**
 * A "Confirm it's you" that only a credential AT this pod can answer
 * (`?credential=pod`): the flow without its federated methods. Synap Cloud
 * may sign a person in without asking anything, so the pod does not count it
 * as a confirmation (the consent answers POD_CREDENTIAL_REQUIRED).
 */
export function withoutFederatedSignIn<
  F extends { ui: { nodes: Array<{ group?: string }> } },
>(flow: F): F {
  return {
    ...flow,
    ui: { ...flow.ui, nodes: flow.ui.nodes.filter((n) => n.group !== "oidc") },
  };
}
