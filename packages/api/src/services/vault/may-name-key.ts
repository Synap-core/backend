/**
 * WHO MAY NAME A SAVED KEY on a tool or a server: somebody who may use it. Its
 * owner, anybody for a pod-wide key, or a person the key is granted to. While
 * an approved request is applied, its own person's right counts too: they
 * asked for it.
 */

import { TRPCError } from "@trpc/server";
import { vaultSecretIdOf } from "@synap-core/types/vault";
import {
  and,
  db,
  drizzleSql,
  eq,
  getApprovedRequest,
  inArray,
  isNull,
  or,
} from "@synap/database";
import { secrets, vaultGrants } from "@synap/database/schema";

/** Throws unless every saved key among `refs` is one `userId` may use. */
export async function assertMayNameKeys(
  refs: ReadonlyArray<string | null | undefined>,
  who: {
    userId: string;
    /** Where the tool lands: a grant to that space counts. */
    workspaceId?: string | null;
    /** What names the key, for the refusal. */
    what?: string;
  }
): Promise<void> {
  const ids = [...new Set(refs.flatMap((ref) => vaultSecretIdOf(ref) ?? []))];
  if (ids.length === 0) return;
  const people = [
    ...new Set([who.userId, getApprovedRequest()?.personId ?? who.userId]),
  ];
  const usable = await db
    .select({ id: secrets.id })
    .from(secrets)
    .where(
      and(
        inArray(secrets.id, ids),
        isNull(secrets.deletedAt),
        or(
          inArray(secrets.userId, people),
          eq(secrets.isPodWide, true),
          drizzleSql`exists (
            select 1 from ${vaultGrants} g
            where g.grantable_type = 'secret'
              and g.grantable_id = ${secrets.id}::text
              and g.revoked_at is null
              and (g.expires_at is null or g.expires_at > now())
              and (g.max_uses is null or g.use_count < g.max_uses)
              and (g.granted_to is null or ${or(
                ...people.map((id) => drizzleSql`g.granted_to = ${id}`)
              )})
              and (g.workspace_id is null or g.workspace_id = ${who.workspaceId ?? null}::uuid)
          )`
        )
      )
    );
  if (usable.length < ids.length)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `${who.what ?? "This tool"} names a saved key you cannot use (or that no longer exists).`,
    });
}
