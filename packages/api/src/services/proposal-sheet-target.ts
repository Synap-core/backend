/**
 * Where the proposal confirm sheet may send its result (plan 2f9239a2).
 *
 * An app opens `<pod-admin>/proposal/<id>?sheet=1&client_id=<id>` in a popup;
 * the person decides on the pod. The sheet reports the decision back to the
 * app ONLY when the pod marks that client_id trusted, and only to what the
 * app REGISTERED: its redirect URIs. Neither the origin nor the return
 * address ever comes from the URL (a link is attacker-writable).
 *
 * ONE trust rule: `podAppTrusted` (routers/oauth/app-client.ts: exact
 * client_id, lapses with the document, never a Synap app). This file adds
 * only the registered redirect URIs of a trusted client.
 *
 * Fail closed: untrusted, or trusted with no registered redirect URI, answers
 * `{ trusted: false }` and carries nothing (an untrusted app learns nothing
 * about its registration from this read).
 */

import { db, eq } from "@synap/database";
import { oauthClients } from "@synap/database/schema";

import { podAppTrusted } from "../routers/oauth/app-client.js";

export type SheetTarget =
  { trusted: false } | { trusted: true; redirectUris: string[] };

interface SheetTargetDeps {
  trusted: (clientId: string) => Promise<boolean>;
  redirectUris: (clientId: string) => Promise<string[]>;
}

async function loadRedirectUris(clientId: string): Promise<string[]> {
  const [row] = await db
    .select({ redirectUris: oauthClients.redirectUris })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId))
    .limit(1);
  return [...(row?.redirectUris ?? [])];
}

/** The sheet's one read: trusted, and where the result may go. */
export async function resolveSheetTarget(
  clientId: string,
  deps: SheetTargetDeps = {
    trusted: podAppTrusted,
    redirectUris: loadRedirectUris,
  }
): Promise<SheetTarget> {
  if (!(await deps.trusted(clientId))) return { trusted: false };
  const redirectUris = await deps.redirectUris(clientId);
  if (redirectUris.length === 0) return { trusted: false };
  return { trusted: true, redirectUris };
}
