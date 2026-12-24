"use client";

/**
 * /accounts — Accounts and secrets (P2 slice 6): the person's OWN provider
 * accounts and vault, on one page. Replaces `/my-vault` (which redirects
 * here); one secret's page stays `/my-vault/<id>`. Connecting one account
 * opens its landing (`/accounts/connect`), the same page Synap AI's ask
 * opens. AI and app access is not here: that is "My connections".
 *
 * Self-service (`isSelfService`): `connectors.*` run as the signed-in person,
 * `secretsVault.*` are scoped to `ctx.userId`.
 */

import { PageHeader } from "../(admin)/components/page-header";
import { useT } from "../../lib/i18n/locale-provider";
import { ACCOUNTS_CATALOGS } from "./_lib/copy";
import { AccountsSection } from "./_lib/accounts-section";
import { SecretsSection } from "./_lib/secrets-section";

export default function AccountsPage() {
  const t = useT(ACCOUNTS_CATALOGS);
  return (
    <div className="mx-auto max-w-[900px] px-4 py-10 sm:px-6">
      <PageHeader title={t("page.title")} description={t("page.description")} />
      <div className="flex flex-col gap-5">
        <AccountsSection />
        <SecretsSection />
      </div>
    </div>
  );
}
