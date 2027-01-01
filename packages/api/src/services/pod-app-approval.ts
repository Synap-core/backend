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
import { randomUUID } from "node:crypto";
import { db, eq, EventRepository, sql } from "@synap/database";
import { oauthClients } from "@synap/database/schema";
import {
  approvePodApp,
  readPodAppPolicy,
  redirectHostOf,
  DECIDABLE_GROUPS,
  decidesOnTrust,
  resolveAppDecides,
  sameChoice,
  setAppDecides,
  trustPodApp,
  untrustPodApp,
  type PodAppApproval,
  type PodAppTrust,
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
  podAppTrustNow,
} from "../routers/oauth/app-client.js";
import {
  normalizeAppDecides,
  type AppDecidesGroup,
} from "@synap-core/types/app-decides";

/** A host as a pod admin types it (`app.example.com`, optionally with a port). */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/;

/**
 * What an approval may give of what an app's document declares: never a
 * review verb for an app that is not a Synap app.
 */
export function approvablePermissions(
  clientId: string,
  declared: readonly string[]
): string[] {
  return declared.filter((p) => isSynapApp(clientId) || !grantsDecision(p));
}

/**
 * The app's document as the pod reads it now, or null when it cannot. Only for
 * a client id ALREADY approved for the pod (the manager's renewal,
 * `pod-app-renewal.ts`), never for a URL a caller chose.
 */
export async function readPodAppDocumentNow(
  clientId: string
): Promise<{ sha256: string; permissions: string[] } | null> {
  try {
    const client = await resolveCimdClient(
      clientId,
      resolveIssuer(),
      undefined,
      undefined,
      { rereadIf: () => true }
    );
    const sha256 = await currentDocumentSha256(clientId);
    return sha256
      ? {
          sha256,
          permissions: approvablePermissions(
            clientId,
            client.requestedPermissions
          ),
        }
      : null;
  } catch {
    return null;
  }
}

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
  /** Approve only if the document the pod holds now hashes to this. */
  expectedDocumentSha256?: string;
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
    const declared = approvablePermissions(
      clientId!,
      client.requestedPermissions
    );
    const asked = input.permissions ?? declared;
    const beyond = asked.filter((p) => !declared.includes(p));
    if (beyond.length > 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `This app does not ask for ${beyond.join(", ")}, so it cannot be approved for it.`,
      });
    }
    const documentSha256 = await currentDocumentSha256(clientId!);
    if (
      input.expectedDocumentSha256 !== undefined &&
      documentSha256 !== input.expectedDocumentSha256
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "This app's description changed again.",
      });
    }
    return approvePodApp({
      approval: {
        clientId,
        redirectHost: null,
        name: client.clientName,
        template: { permissions: [...new Set(asked)] },
        documentSha256,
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

/** The audit event of a trust change, or of what is approved inside the app. */
async function recordTrustEvent(
  type: "pod_app.trusted" | "pod_app.untrusted" | "pod_app.decides_changed",
  userId: string,
  data: Record<string, unknown>
): Promise<void> {
  await new EventRepository(sql).append({
    id: randomUUID(),
    version: "v1",
    type,
    subjectType: "pod_app",
    userId,
    source: "api",
    timestamp: new Date(),
    data,
  });
}

/**
 * Mark one pod app trusted (founder, 20 Dec 2026): it may open the pod's
 * confirm sheet and hear the person's answer. It never holds approve: only a
 * person's tap approves (`appSignInReach` rule 3 is unchanged). Named by the
 * exact client id of an app with a description document, never a Synap app
 * (official) nor a host. The document is read again now and its hash stored:
 * trust holds for that document only.
 */
export async function trustPodAppFor(input: {
  clientId: string;
  adminUserId: string;
}): Promise<PodAppPolicy> {
  const clientId = input.clientId.trim();
  if (isSynapApp(clientId)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A Synap app is already official; it needs no trust.",
    });
  }
  if (!isClientMetadataUrl(clientId)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Only an app with a description page can be trusted.",
    });
  }
  try {
    await resolveCimdClient(clientId, resolveIssuer(), undefined, undefined, {
      rereadIf: () => true,
    });
  } catch (err) {
    if (err instanceof ClientMetadataError) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `This app's description could not be read: ${err.message}`,
      });
    }
    throw err;
  }
  const documentSha256 = await currentDocumentSha256(clientId);
  if (!documentSha256) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This app's description could not be read.",
    });
  }
  const policy = await trustPodApp({
    trust: { clientId, documentSha256, trustedBy: input.adminUserId },
  });
  await recordTrustEvent("pod_app.trusted", input.adminUserId, {
    clientId,
    documentSha256,
    decides: resolveAppDecides(
      policy.trusted.find((t) => t.clientId === clientId)?.decides
    ),
  });
  return policy;
}

/** End an app's trust at once. */
export async function untrustPodAppFor(input: {
  clientId: string;
  adminUserId: string;
}): Promise<PodAppPolicy> {
  const clientId = input.clientId.trim();
  const { removed, policy } = await untrustPodApp({
    clientId,
    changedBy: input.adminUserId,
  });
  if (!removed) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This app is not trusted.",
    });
  }
  await recordTrustEvent("pod_app.untrusted", input.adminUserId, { clientId });
  return policy;
}

/** One choice of what people may approve inside an app, checked and not stored. */
export interface AppDecidesChange {
  clientId: string;
  /** The document the app is trusted on now: the choice holds for it only. */
  documentSha256: string;
  current: AppDecidesGroup[];
  next: AppDecidesGroup[];
}

const notTrustedNow = () =>
  new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      "This app is not trusted now. Trust it first, then choose what is approved inside it.",
  });

const choiceMoved = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "Somebody changed this meanwhile. Look at what is chosen now, then choose again.",
  });

/**
 * What changing it would do, before any proof is asked: refused when the app
 * is not trusted now (a lapsed trust is none), when the choice shown is no longer
 * the one held, and for a group this pod cannot open.
 */
export async function readAppDecidesChange(input: {
  clientId: string;
  from: readonly AppDecidesGroup[];
  decides: readonly AppDecidesGroup[];
}): Promise<AppDecidesChange> {
  const clientId = input.clientId.trim();
  const now = await podAppTrustNow(clientId);
  if (!now) throw notTrustedNow();
  if (!sameChoice(input.from, now.decides)) throw choiceMoved();
  const next = normalizeAppDecides(input.decides);
  const closed = next.filter((group) => !DECIDABLE_GROUPS.includes(group));
  if (closed.length > 0) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This pod cannot open this inside an app yet: ${closed.join(", ")}.`,
    });
  }
  return {
    clientId,
    documentSha256: now.documentSha256,
    current: now.decides,
    next,
  };
}

/** Store a checked choice, on the trust it was checked against. */
export async function setAppDecidesFor(input: {
  change: AppDecidesChange;
  adminUserId: string;
}): Promise<PodAppPolicy> {
  const { clientId, documentSha256, current, next } = input.change;
  // Asked again after the proof: the document may have changed meanwhile.
  const now = await podAppTrustNow(clientId);
  if (now?.documentSha256 !== documentSha256) throw notTrustedNow();
  if (!sameChoice(current, now.decides)) throw choiceMoved();
  const { changed, policy } = await setAppDecides({
    clientId,
    documentSha256,
    from: current,
    decides: next,
    changedBy: input.adminUserId,
  });
  if (!changed) {
    // Another change came first: the trust ended, or the choice moved.
    throw (await podAppTrustNow(clientId)) ? choiceMoved() : notTrustedNow();
  }
  await recordTrustEvent("pod_app.decides_changed", input.adminUserId, {
    clientId,
    documentSha256,
    from: current,
    to: next,
  });
  return policy;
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

/** A trust as the pod admin reads it. */
export interface AdminPodTrust extends PodAppTrust {
  domain: string | null;
  /** The app's description changed since it was trusted: trust is paused until trusted again. */
  lapsed: boolean;
  /** What people may approve inside it. Lapsed: what trusting it again opens. */
  decides: AppDecidesGroup[];
}

export async function podTrustsForAdmin(
  policy: Pick<PodAppPolicy, "trusted">
): Promise<AdminPodTrust[]> {
  const out: AdminPodTrust[] = [];
  for (const t of policy.trusted) {
    const lapsed =
      (await currentDocumentSha256(t.clientId)) !== t.documentSha256;
    out.push({
      ...t,
      domain: redirectHostOf(t.clientId),
      lapsed,
      decides: lapsed
        ? decidesOnTrust(t.decides)
        : resolveAppDecides(t.decides),
    });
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
