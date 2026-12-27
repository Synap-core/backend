"use client";

/**
 * A request that is not on screen: missing, not the reader's, or a read that
 * failed. Only the failed read offers Try again (`request-read-failure.ts`).
 * Shared by the request page and the Review drawer, which drew the same
 * "may have been withdrawn" line for all three before 2026-10-30.
 */

import type { RequestReadFailure } from "./request-read-failure";
import { ResourceRowError } from "../../(admin)/components/resource-row";

export function RequestUnreadable({
  failure,
  retrying,
  onRetry,
}: {
  failure: RequestReadFailure | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  if (!failure) return null;
  if (failure.retry)
    return (
      <ResourceRowError
        message={failure.title}
        hint={<p className="type-meta text-foreground/70">{failure.message}</p>}
        retrying={retrying}
        onRetry={onRetry}
      />
    );
  return (
    <div className="flex flex-col gap-1">
      <h2 className="font-heading type-heading font-medium text-foreground">
        {failure.title}
      </h2>
      <p className="type-caption leading-relaxed text-foreground/70">
        {failure.message}
      </p>
    </div>
  );
}
