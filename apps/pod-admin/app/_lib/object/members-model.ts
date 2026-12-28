/**
 * "Members": the records a service lists INSIDE one record, in its order (a
 * playlist's songs). The read is `relations.members`; this file holds what the
 * page decides from it, so the section and "Connected" agree.
 *
 * The first page is asked by both (same input, one request): "Connected" needs
 * the link types the record carries members under, to leave them out of its
 * general list (they are drawn here, in order, not as thousands of doors).
 */

import { trpc } from "../../../lib/trpc";

/** Rows per page: the first page is the one `Connected` also asks. */
export const MEMBERS_PAGE = 50;

/** One row of the answer (`relations.members`). */
export interface MemberItem {
  relationId: string;
  entityId: string;
  title: string;
  kind: string;
  /** 0-based place in the parent; null = a link nobody ordered. */
  position: number | null;
}

export interface MembersAnswer {
  types: string[];
  members: MemberItem[];
  total: number;
}

/** The first page of one record's members, as `Connected` and the section both ask it. */
export function useFirstMembers(entityId: string) {
  return trpc.relations.members.useQuery(
    { entityId, limit: MEMBERS_PAGE, offset: 0 },
    { retry: false, staleTime: 30_000 }
  );
}

/** The link types `Connected` leaves out: undefined while unknown or failed. */
export function omittedTypesOf(
  answer: { data?: unknown } | undefined
): readonly string[] | undefined {
  const types = (answer?.data as MembersAnswer | undefined)?.types;
  return Array.isArray(types) ? types : undefined;
}

/** The rows of every page read so far, in order, each keyed by its edge and place. */
export function memberRows(
  pages: ReadonlyArray<MembersAnswer | undefined>
): Array<MemberItem & { key: string }> {
  return pages.flatMap((p) =>
    (p?.members ?? []).map((m) => ({
      ...m,
      key: `${m.relationId}:${m.position ?? "none"}`,
    }))
  );
}
