/**
 * Apps approved for the WHOLE pod (founder, 15 Dec 2026, decision 15a58e96):
 * a pod admin approves an app once, and every member then connects it with no
 * consent screen, within what the approval lets it do, in their own spaces
 * (oauth/consent.ts `podConsentDecision`). The approvals live in the pod's app
 * policy (`pod-app-policy.ts`, `pod_settings.settings.podApps.approved`).
 *
 * This module builds an approval from what the POD reads itself (the app's
 * description document, read again now, and its hash), never from the
 * request alone, and reads the approvals back for the two audiences:
 *  - the pod admin (`apps.adminPolicy`): every approval, flagged `lapsed`
 *    when the app's document changed since (the screen shows again until
 *    the admin approves it once more);
 *  - every member (`apps.podApproved`, "Apps your company uses"): each app's
 *    name, domain, what it may do and its link. Nobody's connections.
 */

import { TRPCError } from "@trpc/server";
import { db, eq } from "@synap/database";
import { oauthClients } from "@synap/database/schema";
import {
  approvePodApp,
  readPodAppPolicy,
  redirectHostOf,
  type PodAppApproval,
  type PodAppPolicy,
} from "./pod-app-policy.js";
import { isSynapApp, resolveIssuer } from "../routers/oauth/config.js";
import {
  ClientMetadataError,
  isClientMetadataUrl,
  resolveCimdClient,
} from "../routers/oauth/client-metadata.js";
import { findClient } from "../routers/oauth/store.js";
import {
  currentDocumentSha256,
  grantsDecision,
} from "../routers/oauth/app-client.js";

/** A host as a pod admin types it (`app.example.com`, optionally with a port). */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/;

/**
 * Build and store a pod approval. Named by an OAuth `client_id` (a pod app's
 * description URL, or a self-registered client's id) or, for a client that
 * registers itself per sign-in (claude.ai), by the host it redirects to.
 *
 * A pod app's template is what its document declares (re-read now), never a
 * review verb for an app that is not a Synap app; `permissions`, when given,
 * may only narrow it. A client with no document (approved by redirect host,
 * or a self-registered id) gets an empty template: it may connect under
 * `approved_only`, and still shows its screen.
 */
export async function approvePodAppFor(input: {
  clientId?: string | null;
  redirectHost?: string | null;
  permissions?: readonly string[] | null;
  adminUserId: string;
}): Promise<PodAppPolicy> {
  const clientId = input.clientId?.trim() || null;
  const redirectHost = input.redirectHost?.trim().toLowerCase() || null;
  if (!clientId === !redirectHost) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Name the app by its client id or by its redirect host.",
    });
  }
  if (redirectHost) {
    if (!HOST.test(redirectHost)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "That is not a host name (for example app.example.com).",
      });
    }
    return approvePodApp({
      approval: {
        clientId: null,
        redirectHost,
        name: redirectHost,
        template: { permissions: [] },
        documentSha256: null,
        approvedBy: input.adminUserId,
      },
    });
  }
  if (isClientMetadataUrl(clientId!)) {
    let client;
    try {
      // The document as the app serves it NOW: the approval is for this one.
      client = await resolveCimdClient(
        clientId!,
        resolveIssuer(),
        undefined,
        undefined,
        { rereadIf: () => true }
      );
    } catch (err) {
      if (err instanceof ClientMetadataError) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This app's description could not be read: ${err.message}`,
        });
      }
      throw err;
    }
    const declared = client.requestedPermissions.filter(
      (p) => isSynapApp(clientId!) || !grantsDecision(p)
    );
    const asked = input.permissions ?? declared;
    const beyond = asked.filter((p) => !declared.includes(p));
    if (beyond.length > 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `This app does not ask for ${beyond.join(", ")}, so it cannot be approved for it.`,
      });
    }
    return approvePodApp({
      approval: {
        clientId,
        redirectHost: null,
        name: client.clientName,
        template: { permissions: [...new Set(asked)] },
        documentSha256: await currentDocumentSha256(clientId!),
        approvedBy: input.adminUserId,
      },
    });
  }
  const registered = await findClient(clientId!);
  if (!registered || registered.clientKind === "cimd") {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "No app with this client id has registered with this pod.",
    });
  }
  return approvePodApp({
    approval: {
      clientId,
      redirectHost: null,
      name: registered.clientName,
      template: { permissions: [] },
      documentSha256: null,
      approvedBy: input.adminUserId,
    },
  });
}

/** The domain an approval names: the description URL's host, else its redirect host. */
function domainOf(a: PodAppApproval): string | null {
  if (a.clientId && isClientMetadataUrl(a.clientId)) {
    return redirectHostOf(a.clientId);
  }
  return a.redirectHost;
}

/** An approval as the pod admin reads it. */
export interface AdminPodApproval extends PodAppApproval {
  domain: string | null;
  verified: boolean;
  /**
   * The app's description document changed since it was approved: members
   * see the consent screen again until an admin approves it once more.
   */
  lapsed: boolean;
}

/** Every pod approval, each flagged when its document changed since. */
export async function podApprovalsForAdmin(
  policy: Pick<PodAppPolicy, "approved">
): Promise<AdminPodApproval[]> {
  const out: AdminPodApproval[] = [];
  for (const a of policy.approved) {
    const verified = !!a.clientId && isSynapApp(a.clientId);
    const lapsed =
      !verified &&
      a.documentSha256 !== null &&
      !!a.clientId &&
      (await currentDocumentSha256(a.clientId)) !== a.documentSha256;
    out.push({ ...a, domain: domainOf(a), verified, lapsed });
  }
  return out;
}

/** An app the company uses, as every member reads it (`apps.podApproved`). */
export interface PodApprovedApp {
  /** Its OAuth client id, or null for an app approved by redirect host. */
  clientId: string | null;
  name: string;
  domain: string | null;
  /** Where to open it: its own https home page, or null. */
  href: string | null;
  verified: boolean;
  /** What it may do for each member, in their own spaces (grant permissions). */
  permissions: string[];
}

/** Only an https page, as a link the console may show. */
function httpsOrigin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * "Apps your company uses": what a pod admin approved for the whole pod, for
 * any member to read. Names, domains, what each may do and its link; never
 * who connected it.
 */
export async function podApprovedApps(): Promise<PodApprovedApp[]> {
  const policy = await readPodAppPolicy();
  const out: PodApprovedApp[] = [];
  for (const a of policy.approved) {
    let home: string | null = null;
    if (a.clientId && isClientMetadataUrl(a.clientId)) {
      const [row] = await db
        .select({ clientUri: oauthClients.clientUri })
        .from(oauthClients)
        .where(eq(oauthClients.clientId, a.clientId))
        .limit(1);
      home = httpsOrigin(row?.clientUri) ?? httpsOrigin(a.clientId);
    } else if (a.redirectHost) {
      home = httpsOrigin(`https://${a.redirectHost}`);
    }
    const domain = domainOf(a);
    out.push({
      clientId: a.clientId,
      name: a.name || domain || "An app",
      domain,
      href: home,
      verified: !!a.clientId && isSynapApp(a.clientId),
      permissions: [...a.template.permissions],
    });
  }
  return out.sort((x, y) => x.name.localeCompare(y.name));
}
