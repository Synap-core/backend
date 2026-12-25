/**
 * What an entity IS: its kind, then the kind's ancestors ("webinar" extends
 * "event"), nearest first. The roles it wears are not here: they are read under
 * a caller's lens (`services/playbooks/assert-subject-kind.ts`, @synap/api,
 * which adds them). In @synap/jobs because jobs cannot import api.
 */
import { profiles, eq, type db as Database } from "@synap/database";

/** Profile inheritance is shallow in practice; the walk is bounded anyway. */
const MAX_ANCESTOR_DEPTH = 8;

export async function entityKindSlugs(
  db: Pick<typeof Database, "select">,
  entity: { type: string | null; profileId: string | null }
): Promise<string[]> {
  const slugs = new Set<string>();
  if (entity.type) slugs.add(entity.type);
  let profileId = entity.profileId;
  for (let depth = 0; profileId && depth < MAX_ANCESTOR_DEPTH; depth++) {
    const [p] = await db
      .select({
        slug: profiles.slug,
        parentProfileId: profiles.parentProfileId,
      })
      .from(profiles)
      .where(eq(profiles.id, profileId))
      .limit(1);
    if (!p) break;
    if (p.slug) slugs.add(p.slug);
    profileId = p.parentProfileId ?? null;
  }
  return [...slugs];
}
