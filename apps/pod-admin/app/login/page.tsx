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
 * decides whether to render it.
 */

import { headers } from "next/headers";
import { checkSession } from "../../lib/kratos";
import { safeReturnTo } from "../../lib/safe-return-to";
import { loginHintFor } from "../../lib/login-hint";
import { LoginForm } from "./LoginForm";
import { CloudPasskeyStep } from "./CloudPasskeyStep";

export const dynamic = "force-dynamic";

interface LoginPageProps {
  searchParams: Promise<{
    return?: string;
    flow?: string;
    refresh?: string;
    login_hint?: string;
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
  const session = await checkSession(await headers());
  if (session.state === "active" && !refresh) {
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
      initialFlowId={sp.flow ?? null}
      refresh={refresh}
      podCredentialOnly={refresh && sp.credential === "pod"}
      serverSession={session.state}
      loginHint={loginHintFor(sp.login_hint, returnTo)}
    />
  );
}
