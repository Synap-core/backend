"use client";

/**
 * AccessSummary (design 8a6437cb, variant 1A): the state chip and the one
 * sentence, for a holder's header and its list row. The chip is the access
 * state as a mark (only Full is red); the sentence is clipped to one line
 * with the whole sentence on hover. A read in flight is a skeleton chip; a
 * failed read is "Couldn't read", never "Nothing yet".
 *
 * `useHolderAccess` is the ONE read (`access.forHolder`), shared by the
 * summary, the panel and the dialog through the query cache.
 */

import { Skeleton, Tooltip } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { StatusPill } from "../../(admin)/components/status-pill";
import { ACCESS_CATALOGS } from "./copy";
import { stateChip } from "./access-view";

export type HolderRef = {
  kind: "agent" | "computer" | "device" | "key" | "app" | "member";
  id: string;
};

/**
 * The pod answered NOT_FOUND: only a holder's owner or a pod admin may read
 * its access, so for anyone else it is absent, not a failed read.
 */
export function notTheirs(
  error: { data?: { code?: string | null } | null } | null | undefined
): boolean {
  return error?.data?.code === "NOT_FOUND";
}

/** The holder's reading, cached a minute (one read per holder per page). */
export function useHolderAccess(holder: HolderRef | null) {
  return trpc.access.forHolder.useQuery(holder ?? { kind: "key", id: "-" }, {
    enabled: holder !== null,
    staleTime: 60_000,
    retry: false,
  });
}

export function AccessSummary({
  holder,
  withSentence = true,
}: {
  holder: HolderRef;
  /** The sentence beside the chip (a list row with no room shows the chip only). */
  withSentence?: boolean;
}) {
  const t = useT(ACCESS_CATALOGS);
  const read = useHolderAccess(holder);
  if (read.isLoading)
    return (
      <span className="inline-flex items-center gap-2" aria-busy>
        <Skeleton className="h-5 w-16 rounded-full" />
        {withSentence ? <Skeleton className="h-3 w-40 rounded" /> : null}
      </span>
    );
  // Not the viewer's to read: no chip at all, never "Couldn't read".
  if (notTheirs(read.error)) return null;
  if (read.error || !read.data) {
    const chip = stateChip(t, "unread");
    return <StatusPill kind={chip.kind} label={chip.label} />;
  }
  const chip = stateChip(t, read.data.state);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <StatusPill kind={chip.kind} label={chip.label} />
      {withSentence ? (
        <Tooltip content={read.data.sentence} delay={400}>
          <span className="min-w-0 truncate text-[12px] text-foreground/70">
            {read.data.sentence}
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}
