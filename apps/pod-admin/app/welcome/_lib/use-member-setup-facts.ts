"use client";

/**
 * Gathers the facts `memberSetupSteps` reads, from the pod's own reads, plus
 * the member's skips. Used by `/welcome` and by Home's "Get set up" card.
 * Only what `ids` needs is asked; a step left out stays "loading" and is not
 * to be read. Every read is its own state: a failure is `failed`, never
 * an empty answer (`welcome-model.ts`).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { trpc } from "../../../lib/trpc";
import {
  accessFactOf,
  aiFactOf,
  accountsFact,
  appsFact,
  WELCOME_STEP_IDS,
  type ApprovedAppLike,
  type MemberSetupFacts,
  type Read,
  type WelcomeStepId,
} from "./welcome-model";
import { WELCOME_SKIPS_KEY, parseSkips, serializeSkips } from "./welcome-skips";
import type { AccountsRead } from "./accounts-model";

function readOf<T, U>(
  q: {
    isError: boolean;
    data: T | undefined;
  },
  map: (data: T) => U
): Read<U> {
  if (q.isError) return { state: "failed" };
  if (q.data === undefined) return { state: "loading" };
  return { state: "read", data: map(q.data) };
}

/**
 * The member's own list is read once it answers or fails: a failure is `null`
 * (never zero by guess), a read in flight keeps the step checking.
 */
function appsFactOf(
  approved: { isError: boolean; data: readonly ApprovedAppLike[] | undefined },
  own: { isError: boolean; data: readonly { public_id: string }[] | undefined }
): MemberSetupFacts["apps"] {
  if (!own.isError && own.data === undefined) {
    return approved.isError ? { state: "failed" } : { state: "loading" };
  }
  const ownIds =
    own.isError || !own.data ? null : own.data.map((a) => a.public_id);
  return readOf(approved, (list) => appsFact(list, ownIds));
}

export function useMemberSetupFacts(
  ids: readonly WelcomeStepId[] = WELCOME_STEP_IDS
): {
  facts: MemberSetupFacts;
  /** The apps approved for everyone, for the step that lists them. */
  approvedApps: readonly ApprovedAppLike[] | undefined;
  refetch: () => void;
  isFetching: boolean;
  skip: (id: WelcomeStepId) => void;
  unskip: (id: WelcomeStepId) => void;
} {
  const opts = (id: WelcomeStepId) => ({
    retry: false,
    staleTime: 30_000,
    enabled: ids.includes(id),
  });
  const tools = trpc.tools.list.useQuery(undefined, opts("accounts"));
  const providers = trpc.connectors.providers.useQuery(
    undefined,
    opts("accounts")
  );
  const approved = trpc.apps.podApproved.useQuery(undefined, opts("apps"));
  const own = trpc.apps.list.useQuery(undefined, opts("apps"));
  const keys = trpc.apiKeys.list.useQuery(undefined, opts("ai"));
  const factors = trpc.presence.factors.useQuery(undefined, opts("access"));

  // null until this browser's skips are read: before that no step may show as
  // open, or a card the person closed would come back on every page load.
  const [skipped, setSkipped] = useState<ReadonlySet<WelcomeStepId> | null>(
    null
  );
  useEffect(() => {
    try {
      setSkipped(parseSkips(window.localStorage.getItem(WELCOME_SKIPS_KEY)));
    } catch {
      setSkipped(new Set()); // storage blocked: nothing skipped
    }
  }, []);
  const write = useCallback((next: Set<WelcomeStepId>) => {
    setSkipped(next);
    try {
      window.localStorage.setItem(WELCOME_SKIPS_KEY, serializeSkips(next));
    } catch {
      /* kept for this visit only */
    }
  }, []);
  const skip = useCallback(
    (id: WelcomeStepId) => write(new Set([...(skipped ?? []), id])),
    [skipped, write]
  );
  const unskip = useCallback(
    (id: WelcomeStepId) => {
      const next = new Set(skipped ?? []);
      next.delete(id);
      write(next);
    },
    [skipped, write]
  );

  const facts = useMemo<MemberSetupFacts>(() => {
    if (skipped === null) {
      const loading = { state: "loading" } as const;
      return {
        accounts: loading,
        apps: loading,
        ai: loading,
        access: loading,
        skipped: new Set(),
      };
    }
    const providersRead: AccountsRead = providers.isError
      ? { state: "failed" }
      : providers.data
        ? { state: "read", answer: providers.data }
        : { state: "loading" };
    const accounts: MemberSetupFacts["accounts"] = tools.isError
      ? { state: "failed" }
      : tools.data === undefined
        ? { state: "loading" }
        : accountsFact(tools.data, providersRead);
    return {
      accounts,
      apps: appsFactOf(approved, own),
      ai: readOf(keys, aiFactOf),
      access: readOf(factors, accessFactOf),
      skipped,
    };
  }, [tools, providers, approved, own, keys, factors, skipped]);

  return {
    facts,
    approvedApps: approved.data,
    // `refetch` ignores `enabled`: a step left out is not asked here either.
    refetch: () => {
      if (ids.includes("accounts")) {
        void tools.refetch();
        void providers.refetch();
      }
      if (ids.includes("apps")) {
        void approved.refetch();
        void own.refetch();
      }
      if (ids.includes("ai")) void keys.refetch();
      if (ids.includes("access")) void factors.refetch();
    },
    isFetching:
      tools.isFetching ||
      providers.isFetching ||
      approved.isFetching ||
      own.isFetching ||
      keys.isFetching ||
      factors.isFetching,
    skip,
    unskip,
  };
}
