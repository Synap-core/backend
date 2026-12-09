/**
 * THE kind a create names, or its typed refusal. ONE function for the create
 * door (`entities.create`, which an `entity/create` approval replays) and the
 * filing check (`can-apply.ts`), so a record whose kind is not available in
 * its space is refused when it is FILED, by the same check that would refuse
 * it at the approval (P1, founder 7 Dec 2026: "an approval never changes
 * nothing"; tripwire `filing-and-approval-share-the-check`).
 *
 * The refusal is `kindMissingError` (`utils/kind-missing.ts`): NOT_FOUND,
 * "Profile not found: <slug>", plus the spaces where the kind DOES exist when
 * `whereElse` is on (it reads the caller's spaces through the pool, so the
 * filing check turns it off inside a filing transaction).
 */

import { TRPCError } from "@trpc/server";
import { db, ProfileResolutionService } from "@synap/database";
import { kindMissingError } from "../../utils/kind-missing.js";
import { describeMissingKind } from "./kind-elsewhere.js";

type ResolvedProfile = NonNullable<
  Awaited<ReturnType<ProfileResolutionService["resolveProfile"]>>
>;

export async function kindForCreate(args: {
  profileSlug: string | null | undefined;
  userId: string;
  /** The space the create is governed in (`targetWorkspaceId`, else the caller's). */
  workspaceId: string | null;
  /** The reader: the pool, or the filing transaction. */
  database?: Pick<typeof db, "select">;
  /** Name the spaces where the kind does exist (default true). */
  whereElse?: boolean;
}): Promise<ResolvedProfile> {
  const { profileSlug, userId, workspaceId } = args;
  const database = args.database ?? db;
  const resolved = profileSlug
    ? await new ProfileResolutionService(database as typeof db).resolveProfile(
        profileSlug,
        userId,
        workspaceId
      )
    : null;
  if (resolved) return resolved;
  if (!profileSlug)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Profile not found: ${profileSlug}`,
    });
  throw kindMissingError(
    args.whereElse === false
      ? { profileSlug, workspaceId, foundIn: [] }
      : await describeMissingKind({
          profileSlug,
          userId,
          workspaceId,
          database,
        })
  );
}
