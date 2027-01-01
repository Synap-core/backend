/**
 * WHO MAY FOLLOW A SOURCE, and so read what it brings. A source kept in no
 * space is its owner's alone, like every other record of a person. One source
 * is the pod's: the control plane's relay (`isCpRelayCredentialRow`: its
 * provider type and the name the control plane seeds it under), kept in no
 * space.
 *
 * Asked by the subscription door, by the doors that name a followed source,
 * and by the executor at each fetch.
 */
import { and, eq, isNull, or, type SQL } from "drizzle-orm";
import { sourceConfigs, type SourceConfig } from "../schema/source-configs.js";
import {
  cpRelayCredentialRows,
  isCpRelayCredentialRow,
} from "./cp-relay-credential.js";

export function mayFollowSource(
  source: Pick<
    SourceConfig,
    "userId" | "workspaceId" | "providerType" | "name"
  >,
  personId: string
): boolean {
  return (
    source.userId === personId ||
    (source.workspaceId === null && isCpRelayCredentialRow(source))
  );
}

/** The same rule as {@link mayFollowSource}, over `source_configs` rows. */
export function followableSourcesWhere(personId: string): SQL {
  return or(
    eq(sourceConfigs.userId, personId),
    and(isNull(sourceConfigs.workspaceId), cpRelayCredentialRows())
  )!;
}

/** Said on a subscription, and in place of the source's name, once refused. */
export const SOURCE_KEPT_BY_ITS_OWNER =
  "This source is kept by its owner. Ask them if you need what it brings.";
