/**
 * "Continue with Synap Cloud", pressed for the person when they came from a
 * Synap Cloud pod chooser (the app sent `synap_sign_in=cloud`; `/authorize`
 * carried it; `/login` reads it back from its `return` URL). They already
 * signed in to Synap Cloud one tap ago: asking again is friction, not safety.
 *
 * A HINT that grants nothing (see `SIGN_IN_HINT_CLOUD`). The pod's own checks
 * still decide everything: Kratos runs the Cloud sign-in and refuses an
 * account the pod does not allow, and the consent still follows.
 *
 * AT MOST ONCE per sign-in. If Synap Cloud comes back with no session
 * (cancelled, account not linked, refused), `/login` must show its form, never
 * start again: a loop would trap the person on Cloud's door. Two things stop
 * it. Kratos' own failures return with `?flow=<id>`, which never auto-starts
 * (`autoStartsCloud`). A return with neither session nor flow (cancelled on
 * Cloud, Back, reload) is caught by a mark in this tab's sessionStorage, kept
 * per `return` URL (it holds the app's own `state`, new for every sign-in),
 * written BEFORE leaving and never cleared. Storage that cannot be read or
 * written counts as "already tried".
 */
import { cleanSignInHint } from "@synap-core/types/sign-in";
import { CLOUD_PROVIDER, flowOffersCloud, type KratosFlow } from "./kratos-flow";

const MARK_KEY = "synap.cloud-sign-in.started";

/** The page-level conditions (no flow id, no refresh, a Cloud-allowed credential). */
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

/**
 * Claim this sign-in's one automatic start. True exactly once per `key` in a
 * tab; false after, or when storage fails.
 */
export function claimCloudAutoStart(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  key: string
): boolean {
  if (!storage) return false;
  try {
    if (storage.getItem(MARK_KEY) === key) return false;
    storage.setItem(MARK_KEY, key);
    return storage.getItem(MARK_KEY) === key;
  } catch {
    return false;
  }
}

/** The body that presses the flow's Synap Cloud button, or null when it has none. */
export function cloudSignInBody(
  flow: KratosFlow
): Record<string, string> | null {
  if (!flowOffersCloud(flow)) return null;
  const body: Record<string, string> = {};
  for (const n of flow.ui.nodes) {
    const name = n.attributes?.name;
    if (typeof name === "string" && n.attributes?.type === "hidden") {
      const v = n.attributes.value;
      body[name] = typeof v === "string" ? v : "";
    }
  }
  return { ...body, method: "oidc", provider: CLOUD_PROVIDER };
}
