"use client";

/**
 * The ONE way the console changes an agent's personalities
 * (`personalities.setAgentDefault` / `addToAgent` / `removeFromAgent`): the
 * agent's Knows tab and Know-how's Personalities list both write through
 * here, so a change made on one refreshes what the other reads. Only the
 * agent's person is accepted by the pod; a refusal is the caller's to show
 * (`failed`).
 */

import { trpc } from "../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";

/** How one agent holds one personality. */
export type Hold = "default" | "also" | "none";

export function useAgentPersonalityWrites() {
  const utils = trpc.useUtils();
  const options = {
    onSuccess: (_: unknown, input: { agentUserId: string }) => {
      void utils.personalities.forAgent.invalidate({
        agentUserId: input.agentUserId,
      });
      void utils.personalities.usedBy.invalidate();
      void utils.agentUsers.list.invalidate();
    },
    onError: (err: { data?: { code?: string | null } | null }) => {
      redirectToLoginIfUnauthorized(err);
    },
  };
  const setDefault = trpc.personalities.setAgentDefault.useMutation(options);
  const add = trpc.personalities.addToAgent.useMutation(options);
  const remove = trpc.personalities.removeFromAgent.useMutation(options);
  return {
    setDefault,
    add,
    remove,
    pending: setDefault.isPending || add.isPending || remove.isPending,
    failed: setDefault.error ?? add.error ?? remove.error,
  };
}

/**
 * Move one agent's hold on one personality from `from` to `to`, with the
 * pod's three writes. A default is never in "can also be", so leaving it is
 * "no default", and keeping it as one it can also be adds it afterwards.
 */
export async function changeHold(
  writes: Pick<
    ReturnType<typeof useAgentPersonalityWrites>,
    "setDefault" | "add" | "remove"
  >,
  input: { agentUserId: string; slug: string; from: Hold; to: Hold },
  /** Told once the pod has taken a new default. */
  onDefaultSet?: () => void
): Promise<void> {
  const { agentUserId, slug, from, to } = input;
  if (from === to) return;
  if (to === "default")
    writes.setDefault.mutate(
      { agentUserId, slug },
      { onSuccess: onDefaultSet }
    );
  else if (from === "default") {
    if (to === "none") writes.setDefault.mutate({ agentUserId, slug: null });
    else {
      try {
        await writes.setDefault.mutateAsync({ agentUserId, slug: null });
      } catch {
        // The mutation holds the refusal (`failed`); nothing is added.
        return;
      }
      writes.add.mutate({ agentUserId, slug });
    }
  } else if (to === "also") writes.add.mutate({ agentUserId, slug });
  else writes.remove.mutate({ agentUserId, slug });
}
