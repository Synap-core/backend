/**
 * A managed pod's MANAGER (who handed it to its client, `managedBy`) renews an
 * app that is ALREADY approved for the whole pod, when the app's description
 * document changed. It never adds an app, and the pod owner can turn it off
 * (`apps.setManagerMayRenew`). Asked by the pod's Control Plane
 * (`POST /api/provision/pod-apps-status` and `/pod-app-renew`); the approval
 * itself is built by `approvePodAppFor`, as an admin's own is.
 */

import { TRPCError } from "@trpc/server";
import { db, eq, readPodManagedMark } from "@synap/database";
import { users } from "@synap/database/schema";

import {
  findPodApproval,
  readPodAppPolicy,
  type PodAppPolicy,
} from "./pod-app-policy.js";
import { approvablePermissions, approvePodAppFor } from "./pod-app-approval.js";
import { isSynapApp, resolveIssuer } from "../routers/oauth/config.js";
import {
  isClientMetadataUrl,
  resolveCimdClient,
} from "../routers/oauth/client-metadata.js";
import { currentDocumentSha256 } from "../routers/oauth/app-client.js";
import { isPodAdmin } from "../utils/workspace-role.js";

export type PodAppRenewalRefusal =
  | "pod_not_managed"
  | "renewal_turned_off"
  | "manager_not_admin"
  | "app_not_approved"
  | "app_has_no_document"
  | "document_unreadable"
  | "document_changed"
  | "nothing_to_renew";

/** The app's document as the pod reads it now, or null when it cannot. */
async function readDocumentNow(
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

/** The renewal switch as the pod owner reads it: who the manager is, and whether they may. */
export async function managedRenewalFor(
  policy: Pick<PodAppPolicy, "managerMayRenew">
): Promise<{ managerName: string | null; allowed: boolean } | null> {
  const mark = await readPodManagedMark(db);
  if (!mark) return null;
  const [manager] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, mark.userId))
    .limit(1);
  return {
    managerName: manager?.name || manager?.email || null,
    allowed: policy.managerMayRenew,
  };
}

/** Every pod approval named by a client id, with what its app serves now. */
export async function podAppsStatusForManager() {
  const policy = await readPodAppPolicy();
  const apps = [];
  for (const a of policy.approved) {
    const clientId = a.clientId;
    if (!clientId) continue;
    const hasDocument = isClientMetadataUrl(clientId);
    const now = hasDocument ? await readDocumentNow(clientId) : null;
    apps.push({
      clientId,
      name: a.name,
      approvedSha256: a.documentSha256,
      currentSha256: now?.sha256 ?? null,
      // As the admin's screen flags it (`podApprovalsForAdmin`); null = unread.
      lapsed: !hasDocument
        ? false
        : !now
          ? null
          : !isSynapApp(clientId) &&
            a.documentSha256 !== null &&
            now.sha256 !== a.documentSha256,
      permissionsApproved: [...a.template.permissions],
      permissionsNow: now?.permissions ?? null,
    });
  }
  return {
    managed: policy.managed,
    managerMayRenew: policy.managerMayRenew,
    apps,
  };
}

/** Renew one approval on the exact document the person saw, or say why not. */
export async function renewPodAppForManager(input: {
  clientId: string;
  documentSha256: string;
}): Promise<
  | { ok: false; code: PodAppRenewalRefusal }
  | { ok: true; managerUserId: string; fromSha256: string | null }
> {
  const refuse = (code: PodAppRenewalRefusal) => ({
    ok: false as const,
    code,
  });
  const mark = await readPodManagedMark(db);
  if (!mark) return refuse("pod_not_managed");
  const policy = await readPodAppPolicy();
  if (!policy.managerMayRenew) return refuse("renewal_turned_off");
  if (!(await isPodAdmin(mark.userId))) return refuse("manager_not_admin");
  const approval = findPodApproval(policy, input.clientId);
  if (!approval) return refuse("app_not_approved");
  if (!isClientMetadataUrl(input.clientId)) {
    return refuse("app_has_no_document");
  }
  const now = await readDocumentNow(input.clientId);
  if (!now) return refuse("document_unreadable");
  if (now.sha256 !== input.documentSha256) return refuse("document_changed");
  // An unchanged document keeps the approval as the admin gave it (which may
  // be narrower than what the app declares).
  if (approval.documentSha256 === now.sha256) return refuse("nothing_to_renew");
  try {
    await approvePodAppFor({
      clientId: input.clientId,
      adminUserId: mark.userId,
      expectedDocumentSha256: input.documentSha256,
    });
  } catch (err) {
    if (err instanceof TRPCError && err.code === "CONFLICT") {
      return refuse("document_changed");
    }
    throw err;
  }
  return {
    ok: true,
    managerUserId: mark.userId,
    fromSha256: approval.documentSha256,
  };
}
