/**
 * /accounts/connect — the ONE landing for "connect your <service>" (P2 slice
 * 6). Synap AI's ask (the pod's `needs_person` answer carries a `connectUrl`
 * here), Settings → Accounts, onboarding and Review all end on it. Never
 * `/connect`: that route mints keys.
 *
 * Params (`_lib/landing-model.ts`, read and checked there): `service`, an
 * owed ask (`session` + `label` + `fp`), an install `proposal`, `return`.
 *
 * Self-service (`isSelfService`): every door it calls is the signed-in
 * person's own (`connectors.*`, `proposals.get` re-check the reader).
 */

import { headers } from "next/headers";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import { podAdminRole } from "../../../lib/kratos";
import { opensHome } from "../../../lib/route-policy";
import { AccountsConnect } from "./_lib/accounts-connect";
import { readLandingParams } from "./_lib/landing-model";

export const dynamic = "force-dynamic";

export default async function AccountsConnectPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = readLandingParams(await searchParams);
  const h = await headers();
  const answer = await podAdminRole(h);
  const role = answer === "admin" ? "admin" : "member";
  return (
    <ConsoleRoleProvider role={role}>
      <AccountsConnect
        params={params}
        podHost={h.get("host") ?? undefined}
        identity={h.get("x-pod-admin-email") ?? undefined}
        canGoHome={opensHome(answer)}
        viewerIsPodAdmin={answer === "admin"}
      />
    </ConsoleRoleProvider>
  );
}
