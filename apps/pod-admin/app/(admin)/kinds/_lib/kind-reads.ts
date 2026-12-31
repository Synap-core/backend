"use client";

/**
 * The reads a kind's page shares across its tabs and its side panel (concept
 * d5b0277c): the declared lifecycle with the board's counts, and what is
 * moving. Called ONCE by the page and passed down, so each tab and the side
 * panel read the same answer (never three queries of one thing). A kind with
 * no declared lifecycle answers PRECONDITION_FAILED: a fact (`none`), never a
 * failed read.
 */

import { useMemo } from "react";
import { trpc } from "../../../../lib/trpc";
import {
  runningOnKind,
  stageRows,
  type RunningOn,
  type StageRow,
} from "../../../_lib/kind-home/model";

export interface KindReads {
  lifecycle: ReturnType<typeof trpc.lifecycle.get.useQuery>;
  board: ReturnType<typeof trpc.lifecycle.board.useQuery>;
  moving: ReturnType<typeof trpc.lifecycle.moving.useQuery>;
  /** No stage is declared for this kind (a fact, not a failure). */
  none: boolean;
  /** The declared stages with their counts; null until the lifecycle read. */
  stages: StageRow[] | null;
  /**
   * Every record of the kind on the board (unwindowed); null until it is read.
   * Read here, where the query is typed: `board` above is typed loosely.
   */
  total: number | null;
  running: RunningOn | null;
}

export function useKindReads(slug: string, enabled: boolean): KindReads {
  const lifecycle = trpc.lifecycle.get.useQuery(
    { profileSlug: slug, workspaceId: null },
    { enabled: enabled && slug.length > 0, retry: false, staleTime: 60_000 }
  );
  const board = trpc.lifecycle.board.useQuery(
    { profileSlug: slug, firstN: 10 },
    { enabled: enabled && slug.length > 0, retry: false, staleTime: 30_000 }
  );
  const moving = trpc.lifecycle.moving.useQuery(
    { limit: 100 },
    { enabled, retry: false, staleTime: 30_000 }
  );
  const none = lifecycle.error?.data?.code === "PRECONDITION_FAILED";
  const stages = useMemo(
    () =>
      lifecycle.data
        ? stageRows(
            lifecycle.data.options,
            board.data?.columns ?? null,
            board.data?.window.days ?? null
          )
        : null,
    [lifecycle.data, board.data]
  );
  const running = useMemo(
    () => (moving.data ? runningOnKind(moving.data.items, slug) : null),
    [moving.data, slug]
  );
  const total = board.data?.total ?? null;
  return { lifecycle, board, moving, none, stages, total, running };
}
