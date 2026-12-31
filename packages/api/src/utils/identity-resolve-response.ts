import { and, eq, isNull } from "drizzle-orm";
import {
  db,
  entities,
  type resolveIdentity,
  type IdentitySignal,
} from "@synap/database";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import {
  findPendingIdentityMatches,
  type PendingIdentityMatch,
} from "../services/duplicates/find-duplicate-candidates.js";

type IdentityResolution = Awaited<ReturnType<typeof resolveIdentity>>;

/** The resolver, run for one set of signals with the caller's name and scope. */
export type ResolveIdentityWith = (
  signals: IdentitySignal[]
) => Promise<IdentityResolution>;

async function mayRead(
  resolution: IdentityResolution,
  userId: string
): Promise<boolean> {
  if (resolution.match !== "strong" || !resolution.entity) return true;
  const visible = await db.query.entities.findFirst({
    columns: { id: true },
    where: and(
      eq(entities.id, resolution.entity.id),
      isNull(entities.deletedAt),
      entityReadVisibleWhere(userId)
    ),
  });
  return Boolean(visible);
}

/**
 * The resolution as if the records this person may not read did not exist: a
 * strong match on such a record answers exactly what a signal nobody holds
 * answers. Matching itself is unchanged; only what is said differs.
 */
async function resolveAsSeenBy(
  resolve: ResolveIdentityWith,
  userId: string,
  signals: IdentitySignal[]
): Promise<IdentityResolution> {
  const first = await resolve(signals);
  if (await mayRead(first, userId)) return first;

  // Another of the signals may still name a record this person reads.
  const otherKind = [];
  for (const signal of signals) {
    const one = await resolve([signal]);
    if (one.match !== "strong") {
      otherKind.push(...(one.crossKindCandidates ?? []));
    } else if (await mayRead(one, userId)) {
      return one;
    }
  }
  const byName = await resolve([]);
  const crossKind = new Map(
    [...(byName.crossKindCandidates ?? []), ...otherKind].map((c) => [c.id, c])
  );
  return { ...byName, crossKindCandidates: [...crossKind.values()] };
}

export async function buildIdentityResolveResponse(
  resolve: ResolveIdentityWith,
  userId: string,
  signals: IdentitySignal[] = []
): Promise<{
  match: "strong" | "weak" | "none";
  entityId?: string;
  entityTitle?: string | null;
  entityKind?: string;
  candidates: Array<{ entityId: string; title: string | null; kind: string }>;
  crossKindCandidates: Array<{
    entityId: string;
    title: string | null;
    kind: string;
  }>;
  pendingCandidates?: PendingIdentityMatch[];
}> {
  const resolution = await resolveAsSeenBy(resolve, userId, signals);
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
    ...(signals.length > 0
      ? await (async () => {
          // The duplicate door's own pending leg (one owner-floored scan).
          const pending = await findPendingIdentityMatches(db, userId, signals);
          return pending.length > 0 ? { pendingCandidates: pending } : {};
        })()
      : {}),
  };
}
