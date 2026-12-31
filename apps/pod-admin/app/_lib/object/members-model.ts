/**
 * "Members": the records a service lists INSIDE one record, in its order (a
 * playlist's songs). The read is `relations.members`; this file holds what the
 * page decides from it, so the section and "Connected" agree.
 *
 * The first page is asked by both (same input, one request): "Connected" needs
 * the link types the record carries members under, to leave them out of its
 * general list (they are drawn here, in order, not as thousands of doors).
 */

import { planEntityFields } from "@synap-core/types/property-render";
import { formatDuration } from "@synap-core/types/value-format";
import { trpc } from "../../../lib/trpc";
import type { openT } from "../../open/copy";
import { fieldRows } from "./field-rows";
import { definitionsOf, type WirePropertyDef } from "./property-definitions";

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
  /** The first of its kind's own fields that hold a value, chosen by the pod. */
  fields: Array<{ slug: string; value: unknown }>;
}

export interface MembersAnswer {
  types: string[];
  members: MemberItem[];
  total: number;
  /** What the service last said the record holds; null when it never said. */
  announced: number | null;
  /** Its members are still being read, or were never read yet. */
  filling: boolean;
  /** Kind → the definitions of the fields its rows carry. */
  fieldDefs: Record<string, WirePropertyDef[]>;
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

/**
 * How many the section says it holds. While the members are still arriving a
 * count is a part, and says so; the whole is said only when the service's own
 * total is larger than what is here.
 */
export function membersCount(
  answer: Pick<MembersAnswer, "total" | "announced" | "filling">,
  t: ReturnType<typeof openT>
): string | null {
  const { total: n, announced, filling } = answer;
  if (n === 0) return null;
  if (!filling) return t("members.count", { n });
  return announced !== null && announced > n
    ? t("members.countSoFarOf", { n, total: announced })
    : t("members.countSoFar", { n });
}

/** A number field that names its unit in its slug (`durationSeconds`) reads as a length of time. */
const IN_SECONDS = /(^|[^a-z])seconds$|Seconds$/;

/**
 * One row's own fields as short texts, each with its field's name. `short`:
 * the value is a number or a length of time, which the row never cuts; only
 * text gives way when the row is narrow.
 */
export function memberFacts(
  member: Pick<MemberItem, "title" | "kind" | "fields">,
  fieldDefs: MembersAnswer["fieldDefs"]
): Array<{ key: string; label: string; value: string; short: boolean }> {
  const values = Object.fromEntries(
    member.fields.map((f) => [f.slug, f.value])
  );
  const { shown } = fieldRows(
    planEntityFields({
      definitions: definitionsOf(fieldDefs[member.kind]),
      values,
      header: { title: member.title },
    })
  );
  return shown.map(({ key, label, value }) => {
    const raw = values[key];
    return {
      key,
      label,
      short: typeof raw === "number",
      value:
        typeof raw === "number" && IN_SECONDS.test(key)
          ? formatDuration(raw * 1000) || value
          : value,
    };
  });
}
