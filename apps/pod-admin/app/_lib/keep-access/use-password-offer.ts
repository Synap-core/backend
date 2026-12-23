"use client";

/**
 * The caller's password and Synap Cloud facts, from the SAME read as the
 * ways in (`presence.factors`, same query key, so React Query shares it with
 * `useWaysIn`), as the password offer (`passwordOffer`).
 */
import { trpc } from "../../../lib/trpc";
import { passwordOffer, type PasswordOffer } from "./keep-access-model";

export function usePasswordOffer(): {
  offer: PasswordOffer;
  retry: () => void;
} {
  const read = trpc.presence.factors.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  return { offer: passwordOffer(read), retry: () => void read.refetch() };
}
