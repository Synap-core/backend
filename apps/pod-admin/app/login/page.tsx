/**
 * /login — pod-admin's native sign-in surface.
 *
 * Server component. First does a server-side `checkSession` and skips
 * the form entirely when the operator already has a valid session — that
 * is the case when they've signed in elsewhere on the parent domain (Kratos
 * cookie is `Domain=<root>` so it crosses subdomains), and at the end of a
 * Synap Cloud round trip. Then `CloudPasskeyStep` sends them on, or first
 * offers a passkey to an account whose only way in is Synap Cloud.
 *
 * The actual flow handling lives in `LoginForm` (client). This page just
 * decides whether to render it: always when the address carries a Kratos
 * `?flow=` id, whatever the session.
 *
 * Why the flow is read in the browser, not here: Kratos v1.3.1 answers a
 * browser flow's GET only with its CSRF cookie
 * (`selfservice/flow/login/handler.go`, `nosurf.VerifyToken`), and the
 * installer sets no `cookies.domain` (only `session.cookie.domain`), so that
 * cookie is host-only on the pod's address and never reaches this server.
 */

import { headers } from "next/headers";
import { checkSession } from "../../lib/kratos";
import { safeReturnTo } from "../../lib/safe-return-to";
import { loginHintFor, signInHintFor } from "../../lib/login-hint";
import { autoStartsCloud } from "../../lib/cloud-auto-start";
import { LoginForm } from "./LoginForm";
import { CloudPasskeyStep } from "./CloudPasskeyStep";

export const dynamic = "force-dynamic";

interface LoginPageProps {
  searchParams: Promise<{
    return?: string;
    flow?: string;
    refresh?: string;
    login_hint?: string;
    /** `cloud`: the person just signed in to Synap Cloud and picked this pod. */
    synap_sign_in?: string;
    /** `pod`: only a credential at this pod may confirm (no Synap Cloud). */
    credential?: string;
  }>;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const sp = await searchParams;
  const returnTo = safeReturnTo(sp.return);

  // `?refresh=1`: a signed-in user re-confirms it's them (settings needs a
  // sign-in inside Kratos' privileged window) — do not bounce them on.
  const refresh = sp.refresh === "1";
  // `?flow=<id>`: Kratos sent the browser back with a flow to show (an error
  // on a Synap Cloud round trip, often a re-auth whose session is still
  // active). The form shows it; sending the person on would hide the error
  // and lose where they were going.
  const flowId = sp.flow ?? null;
  const session = await checkSession(await headers());
  if (session.state === "active" && !refresh && !flowId) {
    // Signed in already: almost always the end of a Synap Cloud round trip.
    // The step asks the pod about the account and goes straight on, unless
    // the account's only way in is Synap Cloud: then it offers a passkey
    // while the sign-in is fresh (`CloudPasskeyStep`).
    return (
      <CloudPasskeyStep returnTo={returnTo} identityId={session.identity.id} />
    );
  }

  return (
    <LoginForm
      returnTo={returnTo}
      initialFlowId={flowId}
      // Kratos' redirect carries only the flow id: the flow's own `return_to`
      // and `refresh` say where this sign-in leads (read in the browser,
      // `LoginForm`). An explicit `return` always wins.
      destinationFromFlow={flowId !== null && !sp.return}
      refresh={refresh}
      podCredentialOnly={refresh && sp.credential === "pod"}
      serverSession={session.state}
      loginHint={loginHintFor(sp.login_hint, returnTo)}
      // Only a sign-in that came from Synap Cloud's chooser, on a fresh page:
      // an error or cancel coming back carries `?flow=`, a re-auth `refresh=1`.
      autoStartCloud={autoStartsCloud({
        hint: signInHintFor(sp.synap_sign_in, returnTo),
        flowId,
        refresh,
        podCredentialOnly: refresh && sp.credential === "pod",
      })}
    />
  );
}
