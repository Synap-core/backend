/**
 * WHAT IS LATE — the things of a goal (or a space) that stand in a status, or
 * that belong there by their date: in a step whose bound date
 * (`dateBinding`) has passed. An invoice nobody moved to "overdue" is overdue
 * all the same once its due date is gone.
 *
 * The rule is the status watcher's own (`dateSignalOf` over `boundDates`): a
 * day is the thing's owner's, and due today is not late. The things are the
 * board's (`resolveBoardLens`): same reader, same project, same kind. A thing
 * with no date is not late, and is said (`undated`). A failed read THROWS.
 */
import {
  dateSignalOf,
  isTerminalLifecycleCategory,
} from "@synap-core/types/lifecycle";
import { DAY_MS } from "@synap-core/types/time";
import { resolveBoardLens } from "./board-lens.js";
import { boundDates } from "./bound-dates.js";
import { dateBindingsOf, pageThingsInColumn } from "./status-groups.js";

const PAGE = 500;

export interface LateThing {
  name: string;
  /** Whole days past its date in its owner's zone; null: no date says so. */
  days: number | null;
}

export type LateThings =
  | { reason: string }
  | {
      /** The longest late first. */
      things: LateThing[];
      /** Standing in a bound step, with no date to tell. */
      undated: number;
      /** The property the first bound step names ("due-date"). */
      dateProperty: string;
      /** Every status this looked at: whose hidden things could change it. */
      statuses: string[];
    };

export async function readLateThings(
  input: {
    profileSlug: string;
    /** The status that means late ("overdue"). */
    column: string;
    trackId?: string;
    workspaceId?: string;
  },
  ctx: { userId: string },
  now: Date = new Date()
): Promise<LateThings> {
  const { column } = input;
  const lens = await resolveBoardLens(input, ctx);
  const { options } = lens.p.lifecycle;
  const named = options.find((o) => o.key === column);
  if (!named) return { reason: `the board has no column "${column}"` };
  if (isTerminalLifecycleCategory(named.category))
    return {
      reason: `"${column}" is a finished status: nothing there is late`,
    };
  const dated = dateBindingsOf(options);
  // Never a guess: with no step bound to a date, a 0 would only say that
  // nobody moved the status.
  const [dateProperty] = [...dated.values()];
  if (!dateProperty)
    return {
      reason: `no step of "${input.profileSlug}" is bound to a date, so what is late cannot be told`,
    };
  const statuses = [...new Set([column, ...dated.keys()])];

  const items: Awaited<ReturnType<typeof pageThingsInColumn>>["items"] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await pageThingsInColumn({
      subject: lens.subject,
      conditions: lens.conditions,
      order: "time_in_column",
      column: { statuses },
      offset,
      limit: PAGE,
    });
    items.push(...page.items);
    if (!page.hasMore) break;
  }
  const dates = await boundDates(lens.subject.kind === "role", items, dated);

  const things: LateThing[] = [];
  let undated = 0;
  for (const i of items) {
    const bound = dates.get(i.facetId ?? i.id);
    const due = bound
      ? dateSignalOf(bound.value, now.getTime(), bound.timeZone)
      : null;
    const late = due?.signal === "late" ? due : null;
    if (i.status !== column && !late) {
      if (!bound || !hasDate(bound.value)) undated++;
      continue;
    }
    things.push({
      name: i.name?.trim() || "One with no name",
      days: late
        ? Math.floor((now.getTime() - Date.parse(late.dueAt)) / DAY_MS) + 1
        : null,
    });
  }
  things.sort((a, b) => (b.days ?? 0) - (a.days ?? 0));
  return { things, undated, dateProperty, statuses };
}

/** Is there a date at all? (One far ahead gives no signal either.) */
function hasDate(value: unknown): boolean {
  return dateSignalOf(value, Number.MAX_SAFE_INTEGER) !== null;
}
