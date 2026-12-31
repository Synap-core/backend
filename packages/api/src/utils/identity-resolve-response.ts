import { db, type resolveIdentity, type IdentitySignal } from "@synap/database";
import {
  findPendingIdentityMatches,
  type PendingIdentityMatch,
} from "../services/duplicates/find-duplicate-candidates.js";

type IdentityResolution = Awaited<ReturnType<typeof resolveIdentity>>;

/**
 * Build the wire response for an identity-resolve lookup (the Hub REST
 * POST /identity/resolve route and the MCP synap_resolve_identity tool).
 *
 * What a person may read is decided by the resolver, for the strong match
 * (its default) and the weak path (`userScope`): nothing is filtered here.
 */
export async function buildIdentityResolveResponse(
  resolution: IdentityResolution,
  userId: string,
  /**
   * The strong signals this lookup was built from. When supplied, the response
   * also carries `pendingCandidates` — matches in the caller's OWN pending
   * queue (see below). Optional so callers that don't have the signals handy
   * simply omit the pending scan.
   */
  signals?: IdentitySignal[]
): Promise<{
  match: "strong" | "weak" | "none";
  entityId?: string;
  entityTitle?: string | null;
  entityKind?: string;
  candidates: Array<{ entityId: string; title: string | null; kind: string }>;
  /**
   * Entities of a DIFFERENT kind that look like the same subject: the same
   * title (a `question` and a `research` sharing one), or one of the strong
   * signals (a company owning the website a person carries — a strong match
   * never crosses kinds). ADVISORY ONLY — title similarity must never
   * auto-merge, and strong signals (email/phone/url) merge only within the
   * requested kind. Present so a caller stops treating "none" as "safe to
   * create" and can propose a LINK instead of minting a duplicate. Both
   * sources are floored by the resolver's `userScope`, so they carry the same
   * caller-scoping as `candidates`.
   */
  crossKindCandidates: Array<{
    entityId: string;
    title: string | null;
    kind: string;
  }>;
  /**
   * Strong-signal matches in the caller's OWN pending capture/import proposals
   * — a duplicate already IN-FLIGHT but not yet committed (so `resolveIdentity`,
   * which only sees committed entities, returns "none"). ADVISORY ONLY and
   * carries a `proposalId`, never an `entityId`: the pending proposal can still
   * be rejected, so a caller must NOT link to it — it should wait for review or
   * revise, not file a second copy. Owner-floored; present only when signals
   * were supplied and something collided.
   */
  pendingCandidates?: PendingIdentityMatch[];
}> {
  return {
    match: resolution.match ?? "none",
    entityId: resolution.entity?.id,
    entityTitle: resolution.entity?.title,
    entityKind: resolution.entity?.type,
    candidates: resolution.candidates.map((cand) => ({
      entityId: cand.id,
      title: cand.title,
      kind: cand.type,
    })),
    crossKindCandidates: (resolution.crossKindCandidates ?? []).map((cand) => ({
      entityId: cand.id,
      title: cand.title,
      kind: cand.type,
    })),
    // Owner-floored pending scan — only when the caller passed the signals and a
    // committed match wasn't the whole story. Additive: never alters `match`.
    ...(signals && signals.length > 0
      ? await (async () => {
          // The duplicate door's own pending leg (one owner-floored scan).
          const pending = await findPendingIdentityMatches(db, userId, signals);
          return pending.length > 0 ? { pendingCandidates: pending } : {};
        })()
      : {}),
  };
}
