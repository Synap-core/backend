/**
 * Who a connection is and what kind it is, in words: one derivation for the
 * card and the connection's page.
 */

import type { TFunction } from "@synap-core/types/i18n";
import { isCodeHostProvider } from "../connect/provider-connect-model";
import type { CONNECTION_CATALOGS } from "./connection-copy";
import type { ConnectionKind } from "./connection-model";

export interface ConnectionIdentity {
  store: string;
  provider: string;
  kind: ConnectionKind;
  name: string;
  account: string | null;
  ownerName: string | null;
  ownedByCaller: boolean;
}

type T = TFunction<typeof CONNECTION_CATALOGS.en>;

export function kindLabelOf(c: ConnectionIdentity, t: T): string {
  if (c.store === "code_host")
    return c.ownedByCaller
      ? t("kind.codeHost")
      : t("kind.codeHostOther", { login: c.account ?? c.name });
  // A service with a verified code host also signs in the older way.
  if (
    c.store === "connection" &&
    c.kind === "account" &&
    isCodeHostProvider(c.provider)
  )
    return t("kind.githubApp");
  return t(`kind.${c.kind}`);
}

export function personOf(c: ConnectionIdentity, t: T): string {
  if (c.ownedByCaller) return t("person.you");
  return c.ownerName ?? t("person.unknown");
}
