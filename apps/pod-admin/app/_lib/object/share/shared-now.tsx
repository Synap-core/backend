"use client";

/**
 * What a Share button shows before anybody opens it: a globe while a public
 * link works, a person and how many while people have the page, nothing
 * otherwise. The same in words for its name and its tooltip.
 *
 * One small read (`shares.sharedNow`), kept a minute and asked again after
 * each act. The pod tells only who may know; `null` is that, and while it has
 * not answered, or when it failed, nothing is drawn and nothing is claimed.
 */

import { Globe, User } from "lucide-react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import { trpc } from "../../../../lib/trpc";
import { exportT } from "../export/copy";

export type SharedNow = inferRouterOutputs<AppRouter>["shares"]["sharedNow"];

const KEPT_MS = 60_000;

/** Null until the pod said, and when it could not. */
export function useSharedNow(documentId: string): SharedNow | null {
  const { data, error } = trpc.shares.sharedNow.useQuery(
    { documentId },
    { staleTime: KEPT_MS, retry: false }
  );
  // A failed read keeps its last answer: no longer known, so not shown.
  return error ? null : (data ?? null);
}

/** "a public link and 1 person", or null when nothing is known to be shared. */
export function sharedWithWords(now: SharedNow | null): string | null {
  const t = exportT();
  const link = now?.publicLink ? t("share.now.link") : null;
  const people = now?.people ? t("share.now.people", { n: now.people }) : null;
  return link && people
    ? t("share.now.both", { link, people })
    : (link ?? people);
}

export function SharedMark({ now }: { now: SharedNow | null }) {
  if (!now?.publicLink && !now?.people) return null;
  return (
    <span
      aria-hidden
      className="inline-flex items-center gap-1 tabular-nums"
      data-shared-mark=""
    >
      <span className="me-1 h-4 w-px bg-current opacity-30" />
      {now.publicLink && <Globe className="h-3.5 w-3.5" />}
      {!!now.people && (
        <>
          <User className="h-3.5 w-3.5" />
          {now.people}
        </>
      )}
    </span>
  );
}
