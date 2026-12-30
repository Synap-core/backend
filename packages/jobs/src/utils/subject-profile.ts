/**
 * The ONE reader of a subject profile's kind/role and declared lifecycle.
 * Its own module (not `session-process.ts`) so a suite that mocks the process
 * loader keeps the real reader, and the reverse.
 */
import {
  db,
  profiles,
  ProfileResolutionService,
  eq,
  type EffectiveLifecycle,
} from "@synap/database";

/** What a process (or an activator) needs to know about its subject profile. */
export interface SubjectLifecycle {
  profileKind: "kind" | "role";
  /** The property the profile's lifecycle is declared on; null = none. */
  lifecycleProperty: string | null;
}

/**
 * Read the subject profile's kind/role and declared lifecycle — the profile
 * the given workspace sees under that slug. A slug the pod does not know reads
 * as a kind with no lifecycle.
 *
 * The ONE reader of "is this process's subject a kind or a role, and where
 * does its lifecycle live" — the activators (@synap/api
 * `playbook-activators.ts`, which re-exports it), the stage door
 * (`stage-subject-status.ts`) and `loadSessionProcess` (`session-process.ts`)
 * all ask it, so they can never disagree about where the status lives. Here,
 * in @synap/jobs, because jobs cannot import api.
 */
export async function readSubjectProfile(
  profileSlug: string,
  workspaceId: string | null
): Promise<SubjectLifecycle> {
  const { profileKind, lifecycle } = await readSubjectKind(
    profileSlug,
    workspaceId
  );
  return { profileKind, lifecycleProperty: lifecycle?.propertySlug ?? null };
}

/**
 * The same read, whole: the lifecycle's OPTIONS too, for the write door that
 * refuses a status the kind does not declare. `known: false` = the pod has no
 * profile of that slug (nothing to judge against). `lifecycle: null` = the
 * kind (or role) declares none.
 */
export async function readSubjectLifecycleDeclaration(
  profileSlug: string,
  workspaceId: string | null
): Promise<{ known: boolean; lifecycle: EffectiveLifecycle | null }> {
  const { known, lifecycle } = await readSubjectKind(profileSlug, workspaceId);
  return { known, lifecycle };
}

async function readSubjectKind(
  profileSlug: string,
  workspaceId: string | null
): Promise<{
  known: boolean;
  profileKind: "kind" | "role";
  lifecycle: EffectiveLifecycle | null;
}> {
  const rows = await db
    .select({
      id: profiles.id,
      profileKind: profiles.profileKind,
      workspaceId: profiles.workspaceId,
    })
    .from(profiles)
    .where(eq(profiles.slug, profileSlug));
  // The space's own profile wins over the pod-wide one of the same slug.
  const row =
    rows.find((r) => workspaceId && r.workspaceId === workspaceId) ??
    rows.find((r) => r.workspaceId === null) ??
    rows[0];
  if (!row) return { known: false, profileKind: "kind", lifecycle: null };
  const lifecycle = await new ProfileResolutionService(
    db
  ).getEffectiveLifecycle(row.id, workspaceId);
  return {
    known: true,
    profileKind: row.profileKind === "role" ? "role" : "kind",
    lifecycle,
  };
}
