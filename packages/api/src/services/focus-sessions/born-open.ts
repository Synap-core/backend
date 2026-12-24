/**
 * BORN OPEN (founder decision 6207d8da, 22 Dec 2026): a session an agent
 * starts is open and visible from birth. The draft (`triage.ts`: an agent- or
 * automation-origin open session with no `metadata.triage.acceptedAt`) hid it
 * from the person's lists and needs-you while guarding nothing: every write
 * in it still goes through governance. So the triage receipt is stamped at
 * birth, as if the person had accepted it, unless the start asked to stay a
 * draft (`draft: true`). `origin: "agent"` stays: the session still says who
 * started it.
 *
 * Pure: the caller merges the patch into the row's metadata.
 */

/** How a receipt stamped at birth says it was not a person's click. */
export const BORN_OPEN_VIA = "agent_start";

/**
 * The metadata patch that makes an agent's start open: `{ triage }`, or `{}`
 * when nothing is stamped (not an agent's start, a draft asked for, or a row
 * that already carries an acceptance, which is kept as it is).
 */
export function bornOpenReceipt(p: {
  /** The person the session belongs to: the one who would have accepted it. */
  acceptedBy: string;
  /** An agent started it (the start's `agentUserId`), as `origin: "agent"`. */
  agentStarted: boolean;
  /** The start asked to stay the person's draft. */
  draft?: boolean;
  /** The row's metadata, when the start adopts an existing row. */
  existing?: unknown;
}): { triage: Record<string, unknown> } | Record<string, never> {
  if (!p.agentStarted || p.draft === true) return {};
  const prior =
    p.existing && typeof p.existing === "object"
      ? (p.existing as { triage?: unknown }).triage
      : undefined;
  const triage =
    prior && typeof prior === "object"
      ? (prior as Record<string, unknown>)
      : {};
  if (typeof triage.acceptedAt === "string") return {};
  return {
    triage: {
      ...triage,
      acceptedAt: new Date().toISOString(),
      acceptedBy: p.acceptedBy,
      via: BORN_OPEN_VIA,
    },
  };
}
