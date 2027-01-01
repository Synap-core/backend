/**
 * The pod admin's policy for pod apps (spec 17 PB4) — server-owned, on the
 * singleton `pod_settings.settings.podApps` blob (the `machineDefaults`
 * pattern: no table, one jsonb key merged in place).
 *
 * `mode` (founder, 15 Dec 2026, decision 15a58e96): which apps a member may
 * connect at the pod's OAuth door.
 *  - `all`: any app, within the member's own floor;
 *  - `synap_only`: Synap apps only (`isSynapApp`). A self-registering MCP
 *    client (claude.ai, DCR) still connects, as under the switch it replaces;
 *  - `approved_only`: Synap apps, and the apps a pod admin approved for the
 *    whole pod (`approved[]`). It also covers self-registering clients,
 *    matched by client id or by the host their redirect URI points at.
 * A mode gates NEW connections only: connections made before stay until the
 * admin ends them from the Apps page (`apps.adminRevokeClient`).
 *
 * Read from older rows: `allowUnverified` (founder decision F4) absent =
 * `all`, false = `synap_only`. A MANAGED pod (`managedBy`, "Change the
 * owner") with no stored mode is `approved_only`; a self-serve pod is
 * unchanged.
 *
 * Pod approval (`approved[]`): every member connects that app with NO consent
 * screen (oauth/consent.ts `podConsentDecision`), within its `template` ∩ what
 * the member may give ∩ the member's own spaces. An approval holds only for
 * the description document it was given on (`documentSha256`): a changed
 * document makes it lapse (the screen shows again, the admin sees it flagged)
 * until an admin approves again.
 *
 * What an app's people may approve inside it (`trusted[].decides`, founder,
 * 1 Jan 2027) is part of the trust: it holds for the document it was chosen on,
 * and trusting the app again opens the default, less what an admin had closed.
 *
 * Written only by a signed-in pod admin through `apps.adminSetPolicy`,
 * `apps.adminApprovePodApp`, `apps.adminRevokePodApproval`,
 * `apps.adminTrustApp`, `apps.adminUntrustApp` and `apps.adminSetAppDecides`,
 * which refuse an agent's credential. One more writer: a managed pod's manager
 * may RENEW an approval that exists (`pod-app-renewal.ts`), unless the owner
 * turned that off (`apps.setManagerMayRenew`). Nothing else writes it.
 */

import {
  db,
  eq,
  and,
  isNull,
  drizzleSql,
  readPodManagedMark,
} from "@synap/database";
import {
  apps,
  podSettings,
  type PodAppApproval,
  type PodAppTrust,
  type PodAppsMode,
  type PodAppsPolicySetting,
} from "@synap/database/schema";
import {
  APP_DECIDES_DEFAULT,
  normalizeAppDecides,
  type AppDecidesGroup,
} from "@synap-core/types/app-decides";
import { isSynapApp } from "../routers/oauth/config.js";

export type { PodAppApproval, PodAppTrust, PodAppsMode };

export const POD_APPS_MODES = [
  "all",
  "synap_only",
  "approved_only",
] as const satisfies readonly PodAppsMode[];

export interface PodAppPolicy {
  mode: PodAppsMode;
  /** The mode is derived (no admin chose it): from the old switch or the managed default. */
  modeIsDefault: boolean;
  /** The pod is managed for its owner (`managedBy`). */
  managed: boolean;
  /** Members may connect an app that is not a Synap app without an approval (`mode === "all"`). */
  allowUnverified: boolean;
  approved: PodAppApproval[];
  /** Apps a pod admin marked trusted, as stored (see `podAppTrusted` for whether one holds now). */
  trusted: PodAppTrust[];
  /** On a managed pod, its manager may renew an app already approved (default true). */
  managerMayRenew: boolean;
  /** Who last changed it, and when; null while it is the default. */
  changedBy: string | null;
  changedAt: string | null;
}

function isMode(value: unknown): value is PodAppsMode {
  return (POD_APPS_MODES as readonly unknown[]).includes(value);
}

/** The stored blob, or undefined (no row, or never set). A failed read throws. */
async function readStored(): Promise<PodAppsPolicySetting | undefined> {
  const [pod] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return pod?.settings?.podApps;
}

/** The approvals as stored, each kept only when it names an app. */
function approvalsOf(
  stored: PodAppsPolicySetting | undefined
): PodAppApproval[] {
  const list = Array.isArray(stored?.approved) ? stored!.approved : [];
  return list.filter(
    (a): a is PodAppApproval =>
      !!a &&
      (typeof a.clientId === "string" || typeof a.redirectHost === "string")
  );
}

/** The trust entries as stored, each kept only when it names an app and a document. */
function trustedOf(stored: PodAppsPolicySetting | undefined): PodAppTrust[] {
  const list = Array.isArray(stored?.trusted) ? stored!.trusted : [];
  return list.filter(
    (t): t is PodAppTrust =>
      !!t &&
      typeof t.clientId === "string" &&
      t.clientId.length > 0 &&
      typeof t.documentSha256 === "string" &&
      t.documentSha256.length > 0
  );
}

export async function readPodAppPolicy(): Promise<PodAppPolicy> {
  const stored = await readStored();
  const managed = (await readPodManagedMark(db)) !== null;
  let mode: PodAppsMode;
  let modeIsDefault = false;
  if (isMode(stored?.mode)) {
    mode = stored!.mode!;
  } else {
    modeIsDefault = true;
    mode =
      stored?.allowUnverified === false
        ? "synap_only"
        : managed
          ? "approved_only"
          : "all";
  }
  return {
    mode,
    modeIsDefault,
    managed,
    allowUnverified: mode === "all",
    approved: approvalsOf(stored),
    trusted: trustedOf(stored),
    managerMayRenew: stored?.managerMayRenew !== false,
    changedBy: stored?.changedBy ?? null,
    changedAt: stored?.changedAt ?? null,
  };
}

/** The host a redirect URI points at (lowercase), or null when it is not a URL. */
export function redirectHostOf(
  redirectUri: string | null | undefined
): string | null {
  if (!redirectUri) return null;
  try {
    return new URL(redirectUri).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * The pod approval that names this client: by its `client_id` first, else
 * (when `redirectUri` is given) by the host it redirects to. null = none.
 */
export function findPodApproval(
  policy: Pick<PodAppPolicy, "approved">,
  clientId: string,
  redirectUri?: string | null
): PodAppApproval | null {
  const byId = policy.approved.find((a) => a.clientId === clientId);
  if (byId) return byId;
  const host = redirectHostOf(redirectUri);
  if (!host) return null;
  return (
    policy.approved.find(
      (a) => !a.clientId && a.redirectHost?.toLowerCase() === host
    ) ?? null
  );
}

/**
 * May an app connect right now, under the pod's mode? `clientId` is its OAuth
 * `client_id` (a CIMD URL, or a DCR id); `redirectUri` the one it asked to be
 * answered at (matched by host for an approval made by redirect host);
 * `selfRegistered` a client that registered itself (DCR, or a CIMD document
 * that declares only `mcp.*`): `synap_only` lets it through, as the switch
 * it replaces did; only `approved_only` covers it.
 */
export function podAppAdmits(
  policy: Pick<PodAppPolicy, "mode" | "approved">,
  client: {
    clientId: string;
    redirectUri?: string | null;
    selfRegistered: boolean;
  }
): boolean {
  if (isSynapApp(client.clientId)) return true;
  switch (policy.mode) {
    case "all":
      return true;
    case "synap_only":
      return client.selfRegistered;
    case "approved_only":
      return (
        findPodApproval(policy, client.clientId, client.redirectUri) !== null
      );
  }
}

/**
 * May a pod app with this OAuth `client_id` (a CIMD URL) connect right now?
 * Asked before its document is fetched; `redirectUri` is the one the request
 * names (verified against the document right after).
 */
export async function podAppMayConnect(
  clientId: string,
  redirectUri?: string | null
): Promise<boolean> {
  if (isSynapApp(clientId)) return true;
  return podAppAdmits(await readPodAppPolicy(), {
    clientId,
    redirectUri,
    selfRegistered: false,
  });
}

/**
 * The ONE writer of this blob. It reads what is stored with the row locked, in
 * the transaction that writes it, so two changes made at once follow each
 * other and neither puts back what the other took away. `change` gets the
 * stored blob and answers only the fields it owns; every other field stays as
 * stored. It answers null to write nothing. Returns whether it wrote. The
 * caller has checked the pod admin.
 */
async function changePodApps(
  change: (
    stored: PodAppsPolicySetting | undefined
  ) => (Partial<PodAppsPolicySetting> & { changedBy: string }) | null
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: podSettings.id, settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1)
      .for("update");
    const stored = row?.settings?.podApps;
    const own = change(stored);
    if (!own) return false;
    const podApps: PodAppsPolicySetting = {
      ...stored,
      ...own,
      changedAt: new Date().toISOString(),
    };
    if (row) {
      await tx
        .update(podSettings)
        .set({
          settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(
            { podApps }
          )}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(podSettings.id, row.id));
    } else {
      await tx.insert(podSettings).values({ settings: { podApps } });
    }
    return true;
  });
}

/**
 * Set the mode (or, from an older surface, the old switch: on = `all`, off =
 * `synap_only`). The caller has checked the pod admin; this only stores.
 */
export async function setPodAppPolicy(input: {
  mode?: PodAppsMode;
  allowUnverified?: boolean;
  changedBy: string;
}): Promise<PodAppPolicy> {
  const mode: PodAppsMode =
    input.mode ?? (input.allowUnverified === false ? "synap_only" : "all");
  await changePodApps(() => ({
    // The old switch follows the mode, so a reader that knows only it agrees.
    allowUnverified: mode === "all",
    mode,
    changedBy: input.changedBy,
  }));
  return readPodAppPolicy();
}

/** The pod owner's choice: may the manager renew apps already approved. The caller checked the owner. */
export async function setPodAppManagerMayRenew(input: {
  allowed: boolean;
  changedBy: string;
}): Promise<PodAppPolicy> {
  await changePodApps(() => ({
    managerMayRenew: input.allowed,
    changedBy: input.changedBy,
  }));
  return readPodAppPolicy();
}

/**
 * Approve one app for the whole pod (replacing an earlier approval of the
 * same client id or redirect host). The caller has checked the pod admin and
 * built the approval from what the pod read itself (the document's hash and
 * declared permissions), never from the request alone.
 */
export async function approvePodApp(input: {
  approval: Omit<PodAppApproval, "approvedAt">;
}): Promise<PodAppPolicy> {
  const a = input.approval;
  await changePodApps((stored) => ({
    approved: [
      ...approvalsOf(stored).filter((x) =>
        a.clientId
          ? x.clientId !== a.clientId
          : !(!x.clientId && x.redirectHost === a.redirectHost)
      ),
      { ...a, approvedAt: new Date().toISOString() },
    ],
    changedBy: a.approvedBy,
  }));
  return readPodAppPolicy();
}

/**
 * The groups THIS pod can open inside an app. `sends` and `deletions` are not
 * among them: such a request is approved on the pod's page.
 */
export const DECIDABLE_GROUPS: readonly AppDecidesGroup[] = [
  "changes",
  "followups",
  "imports",
];

/**
 * A stored choice, as it is enforced and shown. Absent or not a list = the
 * default; else its known groups, and of those only what the pod can open.
 */
export function resolveAppDecides(stored: unknown): AppDecidesGroup[] {
  return normalizeAppDecides(
    Array.isArray(stored) ? stored : APP_DECIDES_DEFAULT
  ).filter((group) => DECIDABLE_GROUPS.includes(group));
}

/** Are two choices the same one, whatever the order they are written in? */
export function sameChoice(
  a: readonly AppDecidesGroup[],
  b: readonly AppDecidesGroup[]
): boolean {
  return normalizeAppDecides(a).join() === normalizeAppDecides(b).join();
}

/**
 * What trusting an app again opens: the default, less each of its groups an
 * admin had closed. Never a group outside the default.
 */
export function decidesOnTrust(previous: unknown): AppDecidesGroup[] {
  return resolveAppDecides(previous).filter((group) =>
    APP_DECIDES_DEFAULT.includes(group)
  );
}

/**
 * The trust of this exact app that holds right now, or null. `clientId` is matched whole
 * (never a redirect host), and `currentDocumentSha256` is the hash of the
 * description document the pod holds NOW: trust lapses when it differs from
 * the one trusted, or when either is missing. Never true for a Synap app (it
 * needs no trust: it is official).
 */
export function trustHeld(
  trusted: readonly PodAppTrust[],
  clientId: string,
  currentDocumentSha256: string | null | undefined
): PodAppTrust | null {
  if (!clientId || !currentDocumentSha256 || isSynapApp(clientId)) return null;
  return (
    trusted.find(
      (t) =>
        t.clientId === clientId && t.documentSha256 === currentDocumentSha256
    ) ?? null
  );
}

/** Is this exact app trusted on this pod right now ({@link trustHeld})? */
export function trustHolds(
  trusted: readonly PodAppTrust[],
  clientId: string,
  currentDocumentSha256: string | null | undefined
): boolean {
  return trustHeld(trusted, clientId, currentDocumentSha256) !== null;
}

/**
 * Mark one app trusted (replacing an earlier trust of the same client id;
 * {@link decidesOnTrust} says what people may then approve inside it). The
 * caller checked the admin and read the hash itself.
 */
export async function trustPodApp(input: {
  trust: Omit<PodAppTrust, "trustedAt" | "decides">;
}): Promise<PodAppPolicy> {
  const t = input.trust;
  await changePodApps((stored) => ({
    trusted: [
      ...trustedOf(stored).filter((x) => x.clientId !== t.clientId),
      {
        ...t,
        decides: decidesOnTrust(
          trustedOf(stored).find((x) => x.clientId === t.clientId)?.decides
        ),
        trustedAt: new Date().toISOString(),
      },
    ],
    changedBy: t.trustedBy,
  }));
  return readPodAppPolicy();
}

/**
 * Store what an app's people may approve inside it, on the trust given for
 * this very document. `changed` is false, and nothing is written, when there
 * is no such trust or when it no longer holds the choice `from`. The caller
 * checked the admin, the document and the list.
 */
export async function setAppDecides(input: {
  clientId: string;
  documentSha256: string;
  from: readonly AppDecidesGroup[];
  decides: AppDecidesGroup[];
  changedBy: string;
}): Promise<{ changed: boolean; policy: PodAppPolicy }> {
  const changed = await changePodApps((stored) => {
    const trusted = trustedOf(stored);
    const held = trustHeld(trusted, input.clientId, input.documentSha256);
    if (!held || !sameChoice(resolveAppDecides(held.decides), input.from))
      return null;
    return {
      trusted: trusted.map((t) =>
        t === held ? { ...t, decides: input.decides } : t
      ),
      changedBy: input.changedBy,
    };
  });
  return { changed, policy: await readPodAppPolicy() };
}

/** End one app's trust at once. */
export async function untrustPodApp(input: {
  clientId: string;
  changedBy: string;
}): Promise<{ removed: boolean; policy: PodAppPolicy }> {
  const removed = await changePodApps((stored) => {
    const trusted = trustedOf(stored);
    const kept = trusted.filter((x) => x.clientId !== input.clientId);
    return kept.length === trusted.length
      ? null
      : { trusted: kept, changedBy: input.changedBy };
  });
  return { removed, policy: await readPodAppPolicy() };
}

/**
 * End one pod approval (by client id, or redirect host). Members who already
 * connected keep their connection (their own now); new members see the
 * consent screen, or under `approved_only` cannot connect it.
 */
export async function revokePodApproval(input: {
  clientId?: string | null;
  redirectHost?: string | null;
  changedBy: string;
}): Promise<{ removed: boolean; policy: PodAppPolicy }> {
  const host = input.redirectHost?.toLowerCase() ?? null;
  const removed = await changePodApps((stored) => {
    const approved = approvalsOf(stored);
    const kept = approved.filter((x) =>
      input.clientId
        ? x.clientId !== input.clientId
        : !(!x.clientId && x.redirectHost?.toLowerCase() === host)
    );
    return kept.length === approved.length
      ? null
      : { approved: kept, changedBy: input.changedBy };
  });
  return { removed, policy: await readPodAppPolicy() };
}

/**
 * How many live connections of apps that are NOT Synap apps this pod holds —
 * what a stricter mode leaves running (it gates new connections only).
 */
export async function countLiveUnverifiedConnections(): Promise<number> {
  const rows = await db
    .select({ clientId: apps.oauthClientId })
    .from(apps)
    .where(
      and(
        eq(apps.mode, "oauth"),
        isNull(apps.revokedAt),
        isNull(apps.removedAt)
      )
    );
  return rows.filter((r) => r.clientId && !isSynapApp(r.clientId)).length;
}
