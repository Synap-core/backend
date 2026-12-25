"use client";

/**
 * /accounts — My secrets: the person's OWN vault, on one page. Connecting an
 * account is not here: Sources is the one place (`/sources`, "Add a source";
 * `/accounts/connect` redirects there). The route keeps its name so a deep
 * link (`/accounts#secrets`, `/my-vault`) never breaks; one secret's page
 * stays `/my-vault/<id>`. AI and app access is not here: that is "My
 * connections".
 *
 * Self-service (`isSelfService`): `secretsVault.*` are scoped to `ctx.userId`.
 */

import { PageHeader } from "../(admin)/components/page-header";
import { useT } from "../../lib/i18n/locale-provider";
import { ACCOUNTS_CATALOGS } from "./_lib/copy";
import { SecretsSection } from "./_lib/secrets-section";

export default function AccountsPage() {
  const t = useT(ACCOUNTS_CATALOGS);
  return (
    <div className="mx-auto max-w-[900px] px-4 py-10 sm:px-6">
      <PageHeader title={t("page.title")} description={t("page.description")} />
      <div className="flex flex-col gap-5">
        <SecretsSection />
      </div>
    </div>
  );
}
