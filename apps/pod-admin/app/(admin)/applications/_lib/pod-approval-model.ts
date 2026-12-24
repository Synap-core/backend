/**
 * What "Approve an app" names, from the one field a pod admin types
 * (`apps.adminApprovePodApp`): a pod app's client id (its https description
 * address), a self-registered client's id (`dcr_…`), or the host an AI client
 * that registers itself per sign-in redirects to (claude.ai). Pure, so the
 * card and its test read the same rule; the pod re-checks everything.
 */

/** A host as a person types it: `claude.ai`, `app.example.com:8443`. */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{1,5})?$/;

export type PodApprovalTarget =
  { clientId: string } | { redirectHost: string } | null;

/**
 * A URL is a client id (a pod app's description document); a bare name with
 * a dot is the host an AI client redirects to; anything else (no dot, no
 * scheme) is a self-registered client's id. Empty: nothing to approve.
 */
export function podApprovalTarget(text: string): PodApprovalTarget {
  const value = text.trim();
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return { clientId: value };
  const lower = value.toLowerCase();
  if (HOST.test(lower)) return { redirectHost: lower };
  return { clientId: value };
}

/** One approval as `apps.adminPolicy` lists it (the fields the card reads). */
export interface PodApprovalRow {
  clientId: string | null;
  redirectHost: string | null;
  name: string | null;
  domain: string | null;
  lapsed: boolean;
}

/** The input that names this approval again (approve again, end it). */
export function podApprovalKey(
  a: Pick<PodApprovalRow, "clientId" | "redirectHost">
): { clientId: string } | { redirectHost: string } {
  return a.clientId
    ? { clientId: a.clientId }
    : { redirectHost: a.redirectHost ?? "" };
}

/** How an approval is named: the domain it is proven by, else its own name. */
export function podApprovalName(row: PodApprovalRow): string {
  return row.domain ?? row.name ?? row.clientId ?? row.redirectHost ?? "";
}

/** Lapsed approvals first (they need the admin), then by name. */
export function sortPodApprovals<T extends PodApprovalRow>(
  rows: readonly T[]
): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.lapsed) - Number(a.lapsed) ||
      podApprovalName(a).localeCompare(podApprovalName(b))
  );
}
