/**
 * WHO ALREADY HAS THIS NAME, for a form about to create a record a run will be
 * about: the pod's rule is one entity with its roles on top, so a person who
 * exists is made a lead, never written a second time.
 *
 * The match is the ONE duplicate door's (`findDuplicateCandidates`), asked for
 * every kind the wanted role can sit on (a kind: itself and what extends it).
 * This file only adds what the form must say of each: whether a run in
 * `workspaceId` can be about it (the run door's rules, `subjectKindSlugs` and
 * its space), and whether it still needs the role.
 */
import { TRPCError } from "@trpc/server";
import {
  ProfileResolutionService,
  and,
  entities,
  getDb,
  inArray,
  isNull,
} from "@synap/database";
import { entityReadVisibleWhere } from "../../routers/entities/helpers.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import { subjectKindSlugs } from "../playbooks/assert-subject-kind.js";
import {
  findDuplicateCandidates,
  loadOwnPendingCreates,
} from "./find-duplicate-candidates.js";

export interface NamedRecord {
  id: string;
  title: string | null;
  /** What it is: its own kind, not the role that was asked for. */
  kind: string;
  /**
   *   ready        a run there can be about it;
   *   needs_role   it is here, and does not have the role yet;
   *   other_space  it is kept in another space, so a run there cannot use it.
   */
  fit: "ready" | "needs_role" | "other_space";
}

export interface RecordsNamed {
  /** `unchecked`: the lookup failed or was partial, never "nobody". */
  status: "clear" | "possible" | "unchecked";
  records: NamedRecord[];
  /** The caller's own pending request already creates one with this name. */
  waiting: boolean;
}

export async function recordsNamed(input: {
  userId: string;
  /** The kind, or the role, a record must have. */
  profileSlug: string;
  title: string;
  /** The space the run happens in. */
  workspaceId: string;
}): Promise<RecordsNamed> {
  const { userId, profileSlug, workspaceId } = input;
  const db = await getDb();
  const profilesOf = new ProfileResolutionService(db);
  const wanted = await profilesOf.resolveProfile(
    profileSlug,
    userId,
    workspaceId
  );
  if (!wanted) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This space has no such kind of record.",
    });
  }
  const isRole = wanted.profileKind === "role";
  const kinds = isRole
    ? (wanted.applicableKinds ?? [])
    : [profileSlug, ...(await profilesOf.getDescendantSlugs(profileSlug))];
  // A role that says no kind it sits on: nothing can be looked up.
  if (kinds.length === 0) {
    return { status: "unchecked", records: [], waiting: false };
  }

  // Asked once per kind: the finder names other kinds only when the first one
  // has nobody, and a form must hear of all of them.
  const pending = await loadOwnPendingCreates(db, userId);
  const checks = await Promise.all(
    kinds.map(
      async (kind) =>
        (
          await findDuplicateCandidates(db, {
            subject: "entity",
            userId,
            profileSlug: kind,
            title: input.title,
            signals: [],
            pending,
            recordScope: ownerPrivateVisibleWhere(
              entities.workspaceId,
              entities.userId,
              userId
            ),
          })
        ).check
    )
  );
  const candidates = checks.flatMap((c) => c.candidates);
  // A demo record is hidden from every list: never offered for real work.
  const ids = candidates
    .filter((c) => c.ref === "record" && !c.sample)
    .map((c) => c.id);
  const rows =
    ids.length > 0
      ? await db
          .select({
            id: entities.id,
            title: entities.title,
            type: entities.type,
            workspaceId: entities.workspaceId,
          })
          .from(entities)
          .where(
            and(
              inArray(entities.id, ids),
              isNull(entities.deletedAt),
              entityReadVisibleWhere(userId)
            )
          )
      : [];
  const records = await Promise.all(
    rows.map(async (row): Promise<NamedRecord> => {
      const slugs =
        (await subjectKindSlugs({ subjectId: row.id, userId, workspaceId })) ??
        [];
      return {
        id: row.id,
        title: row.title,
        kind: row.type,
        fit:
          row.workspaceId !== null && row.workspaceId !== workspaceId
            ? "other_space"
            : slugs.includes(profileSlug)
              ? "ready"
              : "needs_role",
      };
    })
  );
  const waiting = candidates.some((c) => c.ref === "proposal");
  return {
    status: checks.some((c) => c.status === "unchecked")
      ? "unchecked"
      : records.length > 0 || waiting
        ? "possible"
        : "clear",
    records,
    waiting,
  };
}
