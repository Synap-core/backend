"use client";

/**
 * The branches tree: the sessions one session opened, each row able to
 * disclose its own (`spawned_from` children), to any depth up to
 * `BRANCH_MAX_DEPTH`. Every level reads the SAME door, `focusSessions.browse`
 * with `parentSessionId`, when its row is disclosed: a first page of
 * `BRANCH_PAGE`, then "Show all" for that level. A row is the shared
 * `LineageRow` (its status mark) plus the agent that opened it
 * (`session-branches.ts`). A failed read says so with a retry; an empty one
 * says the session opened nothing: they are two facts.
 *
 * Used by the session page's Sub-sessions (its first level is seeded from the
 * continuation packet) and by the Sessions page (`/sessions?root=<id>`).
 */

import { useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { StatusPill } from "../../../(admin)/components/status-pill";
import {
  BRANCH_ALL,
  BRANCH_MAX_DEPTH,
  BRANCH_PAGE,
  branchRow,
  type BranchRow,
} from "../session-branches";
import { fillsOutputLabel, type DeliverableRow } from "../session-status";
import type { LineageRow } from "../session-status";
import { objectViewsT } from "./copy";

const DOOR =
  "rounded-sm text-[12.5px] text-foreground/70 underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const LINK =
  "min-w-0 flex-1 break-words rounded-sm text-[13px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** The first level of a session page, already read by its packet. */
export interface BranchSeed {
  rows: LineageRow[];
  total: number;
}

export function BranchLevel({
  parentId,
  hrefFor,
  seed,
  deliverables,
  depth = 0,
}: {
  parentId: string;
  hrefFor: (id: string) => string | null;
  /** The packet's first rows; without it the level reads its own first page. */
  seed?: BranchSeed;
  /** The parent's outputs: a lane's row names the one it fills. */
  deliverables?: DeliverableRow[];
  depth?: number;
}) {
  const t = objectViewsT();
  const [all, setAll] = useState(false);
  const seededAll = seed ? seed.total <= seed.rows.length : false;
  const query = trpc.focusSessions.browse.useQuery(
    {
      parentSessionId: parentId,
      kind: "all",
      lens: "all",
      status: "all",
      limit: all ? BRANCH_ALL : BRANCH_PAGE,
    },
    { enabled: seed ? all && !seededAll : true, retry: false }
  );
  const lanes = new Map((seed?.rows ?? []).map((r) => [r.id, r]));
  const rows: BranchRow[] = query.data
    ? query.data.items.map((item) => branchRow(item, lanes.get(item.id)))
    : seed
      ? seed.rows.map((r) => ({ ...r, agent: null }))
      : [];
  if (!seed && query.isLoading) return null;
  if (!seed && query.error) {
    return (
      <ResourceRowError
        message={t("session.branches.failed")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!seed && rows.length === 0) {
    return (
      <p className="py-2 text-[12.5px] text-foreground/65">
        {t("session.branches.none")}
      </p>
    );
  }
  const more = query.data
    ? !all && query.data.pagination.hasMore
    : seed
      ? !seededAll
      : false;
  return (
    <>
      <ul className="flex flex-col" data-branch-level={depth}>
        {rows.map((row) => (
          <BranchItem
            key={row.key}
            row={row}
            hrefFor={hrefFor}
            fills={deliverables ? fillsOutputLabel(row, deliverables) : null}
            depth={depth}
          />
        ))}
      </ul>
      {all && seed && query.error && (
        <ResourceRowError
          message={t("session.subSessions.restFailed")}
          onRetry={() => void query.refetch()}
        />
      )}
      {more && !(all && seed && query.error) && (
        <button
          type="button"
          onClick={() => setAll(true)}
          disabled={query.isFetching}
          className={DOOR}
        >
          {seed
            ? t("session.subSessions.showAll", { n: seed.total })
            : t("session.branches.more")}
        </button>
      )}
    </>
  );
}

function BranchItem({
  row,
  hrefFor,
  fills,
  depth,
}: {
  row: BranchRow;
  hrefFor: (id: string) => string | null;
  fills: string | null;
  depth: number;
}) {
  const t = objectViewsT();
  const [open, setOpen] = useState(false);
  const href = hrefFor(row.id);
  const canOpen = depth < BRANCH_MAX_DEPTH;
  return (
    <li
      data-branch-row={row.id}
      className="border-b border-foreground/[0.05] py-2 last:border-b-0"
    >
      <div className="flex flex-wrap items-center gap-2">
        {canOpen ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={
              open
                ? t("session.branches.collapse")
                : t("session.branches.expand")
            }
            onClick={() => setOpen((v) => !v)}
            className="rounded-sm p-0.5 text-foreground/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <ChevronRight
              aria-hidden
              className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-90" : ""}`}
            />
          </button>
        ) : (
          <span className="w-[18px]" aria-hidden />
        )}
        {row.mark && <StatusPill kind={row.mark.kind} label={row.mark.label} />}
        {href ? (
          <Link href={href} className={LINK}>
            {row.title}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 break-words text-[13px] text-foreground/85">
            {row.title}
          </span>
        )}
        {row.agent && (
          <span className="shrink-0 text-[12px] text-foreground/65">
            {t("session.branches.by", { agent: row.agent })}
          </span>
        )}
        {fills && (
          <span className="shrink-0 text-[12px] text-foreground/65">
            {t("session.subSessions.fills", { output: fills })}
          </span>
        )}
      </div>
      {open && (
        <div className="ml-5 mt-1 border-l border-foreground/10 pl-3">
          <BranchLevel parentId={row.id} hrefFor={hrefFor} depth={depth + 1} />
        </div>
      )}
    </li>
  );
}
