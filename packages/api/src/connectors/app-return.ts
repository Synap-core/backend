/**
 * Where an app asks the person to be sent back after they connect a tool in
 * pod admin (`GET /connectors/providers?return=`, then the connect page).
 *
 * An https address is followed ONLY when it belongs to the app that asked:
 * its ORIGIN equals the origin of one of the redirect URIs that app
 * registered (the same exact-match rule `/authorize` applies, no prefix and no
 * wildcard). Anything else is refused whole, never trimmed into something
 * that would pass: another origin, a look-alike host, http, a non-web
 * scheme, a protocol-relative `//host`, userinfo, a backslash, a control
 * character, an encoded scheme. The page and its query stay the app's own.
 */

import { db, eq } from "@synap/database";
import { oauthClients } from "@synap/database/schema";
import { loadPersonTokenApp } from "../routers/oauth/app-client.js";

/** The longest address kept (matches what a query string can carry here). */
export const APP_RETURN_MAX_CHARS = 2000;

/** The origin of an https address, or null when it is not a plain one. */
function httpsOriginOf(raw: string): string | null {
  // eslint-disable-next-line no-control-regex -- control characters are the attack
  if (/[\\\u0000-\u001f\u007f\s]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;
  return url.origin;
}

/**
 * The address to send the person to, or null when `raw` may not be followed:
 * https, no userinfo, and its origin is the origin of a registered redirect URI.
 */
export function allowedAppReturn(
  raw: string | null | undefined,
  registeredRedirectUris: readonly string[]
): string | null {
  if (!raw || raw.length > APP_RETURN_MAX_CHARS) return null;
  const origin = httpsOriginOf(raw);
  if (!origin) return null;
  const registered = new Set(
    registeredRedirectUris.flatMap((uri) => {
      const o = httpsOriginOf(uri);
      return o ? [o] : [];
    })
  );
  if (!registered.has(origin)) return null;
  // What is followed is the parsed address, never the raw text.
  return new URL(raw).href;
}

/**
 * The redirect URIs the app registered (its client metadata document for a
 * pod app connection, its registered list for a Synap-registered app). Empty
 * when the app is unknown, revoked, or its document no longer holds.
 */
export async function registeredRedirectUrisOf(
  appPublicId: string
): Promise<string[]> {
  const app = await loadPersonTokenApp(appPublicId);
  if (!app) return [];
  if (app.mode === "specific") return [...(app.redirectUris ?? [])];
  if (!app.oauthClientId) return [];
  const [client] = await db
    .select({ redirectUris: oauthClients.redirectUris })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, app.oauthClientId))
    .limit(1);
  return client ? [...client.redirectUris] : [];
}

/** {@link allowedAppReturn} against the registered URIs of `appPublicId`. */
export async function appReturnFor(
  appPublicId: string,
  raw: string | null | undefined
): Promise<string | null> {
  if (!raw) return null;
  return allowedAppReturn(raw, await registeredRedirectUrisOf(appPublicId));
}
