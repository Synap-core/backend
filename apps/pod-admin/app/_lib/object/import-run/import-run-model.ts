/**
 * How an import run's Items section is arranged — pure. The pod decides each
 * item's status and every count (`focusSessions.importRun`, the server's
 * `import-run-model.ts`); this only orders what it answered, drops what is
 * empty (OMIT) and names each row's door. No status, count or stage is
 * derived here; the shapes are the door's own (inferred from the router).
 */
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { objectPage } from "../content/markdown-model";

type RunRead = inferRouterOutputs<AppRouter>["focusSessions"]["importRun"];
export type RunView = Extract<RunRead, { status: "import" }>;
export type RunCounts = RunView["counts"];
export type ItemStatus = keyof RunView["items"];
export type RunItem = RunView["items"][ItemStatus]["rows"][number];

/**
 * Where each group sits on the page: what needs the person first. Typed by
 * the door's statuses, so a status the pod adds or drops fails the typecheck
 * here (and `import-run-section.test.tsx` checks every one is placed).
 */
const PLACE: Record<ItemStatus | "needs_a_home", number> = {
  failed: 0,
  proposed: 1,
  needs_a_home: 2,
  waiting: 3,
  skipped: 4,
  created: 5,
};

/** Every group the page can draw, in page order. */
export const GROUP_ORDER = (
  Object.keys(PLACE) as Array<keyof typeof PLACE>
).sort((a, b) => PLACE[a] - PLACE[b]);

export type RunGroup =
  | {
      kind: "status";
      status: ItemStatus;
      total: number;
      rows: RunItem[];
    }
  | { kind: "home"; count: number; paths: string[] };

/** The groups with something in them, in page order (an empty one is OMITTED). */
export function runGroups(view: RunView): RunGroup[] {
  return GROUP_ORDER.flatMap((key): RunGroup[] => {
    if (key === "needs_a_home") {
      return view.needsAHome ? [{ kind: "home", ...view.needsAHome }] : [];
    }
    const entry = view.items[key];
    return entry.total > 0
      ? [{ kind: "status", status: key, total: entry.total, rows: entry.rows }]
      : [];
  });
}

export type ReconcilePart =
  "source" | "staged" | "unchanged" | "needsAHome" | "unaccounted" | "surplus";

/**
 * The reconcile line, part by part. A number the run did not record, and a
 * zero, are not drawn; the two that do not add up are marked.
 */
export function reconcileParts(
  counts: RunCounts
): Array<{ key: ReconcilePart; n: number; warn: boolean }> {
  const parts: Array<{ key: ReconcilePart; n: number; warn: boolean }> = [];
  const add = (key: ReconcilePart, n: number | null, warn = false) => {
    if (n) parts.push({ key, n, warn });
  };
  add("source", counts.source);
  add("staged", counts.staged);
  add("unchanged", counts.unchanged);
  add("needsAHome", counts.needsAHome);
  add("unaccounted", counts.unaccounted, true);
  add("surplus", counts.surplus, true);
  return parts;
}

/** True when the run has nothing at all to show beyond its counts. */
export function runIsEmpty(view: RunView): boolean {
  return (
    view.counts.staged === 0 &&
    view.counts.source === null &&
    !view.needsAHome &&
    !view.reimport &&
    !view.folders
  );
}

/**
 * Where an item row opens, as the pod said (`opens`): the review of the
 * proposal its status comes from, else its staged source; nothing when the
 * source is gone.
 */
export function itemHref(item: RunItem): string | null {
  if (item.opens === "proposal" && item.proposalId) {
    return objectPage("proposal", item.proposalId);
  }
  return item.opens === "source" ? objectPage("document", item.id) : null;
}

/** The path, unless it only repeats the title (`Weekly review.md`). */
export function pathToShow(title: string, path: string | null): string | null {
  if (!path) return null;
  const file = path.split("/").pop() ?? path;
  const name = title.trim();
  return file === name || file === `${name}.md` ? null : path;
}
