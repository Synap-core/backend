/**
 * Where the proposal confirm sheet may send its result (plan 2f9239a2).
 *
 * An app opens `<pod-admin>/proposal/<id>?sheet=1&client_id=<id>` in a popup;
 * the person decides on the pod. The sheet reports the decision back to the
 * app ONLY when the pod marks that client_id trusted
 * (`podSettings.settings.podApps.trusted[]`), and only to what the app
 * REGISTERED: its redirect URIs. Neither the origin nor the return address
 * ever comes from the URL (a link is attacker-writable).
 *
 * Fail closed: an unknown client, a revoked or removed app, an app with no
 * registered redirect URI, a client not marked trusted, or a trusted mark
 * given for a document the client no longer serves, all answer untrusted
 * and carry nothing (an untrusted app learns nothing about its registration
 * from this read).
 *
 * The trusted[] read is local and minimal: the trust flag's writer and its
 * policy read live with the Apps routes. This file reads the same stored key
 * and names it here so the two stay one rule.
 */

import { db, eq } from "@synap/database";
import { oauthClients, podSettings } from "@synap/database/schema";

import { isAppClientId, loadLiveApp } from "../routers/oauth/app-client.js";

export type SheetTarget =
  { trusted: false } | { trusted: true; redirectUris: string[] };

interface TrustedEntry {
  clientId?: unknown;
  documentSha256?: unknown;
}

/**
 * Is this client marked trusted? The entry matches the EXACT client_id; one
 * that names a document holds only while the client still serves it
 * (`currentSha`; a client with no document never matches an entry that
 * names one).
 */
export function isTrustedEntryFor(
  entries: unknown,
  clientId: string,
  currentSha: string | null
): boolean {
  if (!Array.isArray(entries)) return false;
  return entries.some((raw) => {
    const e = (raw ?? {}) as TrustedEntry;
    if (typeof e.clientId !== "string" || e.clientId !== clientId) return false;
    if (e.documentSha256 == null) return true;
    return (
      typeof e.documentSha256 === "string" && e.documentSha256 === currentSha
    );
  });
}

/** The pure decision: the client's registration + the pod's trusted list. */
export function sheetTargetOf(input: {
  clientId: string;
  trustedEntries: unknown;
  client: {
    redirectUris: readonly string[];
    documentSha256: string | null;
  } | null;
}): SheetTarget {
  const { client } = input;
  if (!client || client.redirectUris.length === 0) return { trusted: false };
  if (
    !isTrustedEntryFor(
      input.trustedEntries,
      input.clientId,
      client.documentSha256
    )
  )
    return { trusted: false };
  return { trusted: true, redirectUris: [...client.redirectUris] };
}

async function loadClient(
  clientId: string
): Promise<{ redirectUris: string[]; documentSha256: string | null } | null> {
  if (isAppClientId(clientId)) {
    const app = await loadLiveApp(clientId);
    if (!app) return null;
    return {
      redirectUris: [...(app.redirectUris ?? [])],
      documentSha256: null,
    };
  }
  const [row] = await db
    .select({
      redirectUris: oauthClients.redirectUris,
      sha: oauthClients.metadataSha256,
    })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId))
    .limit(1);
  if (!row) return null;
  return {
    redirectUris: [...(row.redirectUris ?? [])],
    documentSha256: row.sha ?? null,
  };
}

/** The sheet's one read: trusted, and where the result may go. */
export async function resolveSheetTarget(
  clientId: string
): Promise<SheetTarget> {
  const [pod] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  const podApps = (pod?.settings?.podApps ?? {}) as { trusted?: unknown };
  return sheetTargetOf({
    clientId,
    trustedEntries: podApps.trusted,
    client: await loadClient(clientId),
  });
}
