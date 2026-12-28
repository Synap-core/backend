"use client";

/**
 * Keeps the console's needs-you reads live (`attention-live.ts`, decision
 * 9e1e17fb). Mounted ONCE, by the admin shell: one socket per tab. The socket
 * client is loaded on demand, so the first paint never waits for it; a pod
 * with no public URL configured opens nothing (the poll carries the reads).
 *
 * The ticket is asked through the vanilla tRPC client (`utils.client`), not a
 * `useMutation`: a mutation's state would re-render the shell on every ask.
 * `trpc.useUtils()` is the provider's one stable object, so the effect runs
 * once and the socket is never reopened by a re-render.
 */

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { trpc } from "../../../lib/trpc";
import { podUrlOrNull } from "../../../lib/pod-address";
import {
  ATTENTION_READ_PATHS,
  startAttentionLive,
  type AttentionSocket,
} from "./attention-live";
import { AUDIT_READ_PATH, auditLiveRead } from "../audit/_lib/audit-live";

export function useAttentionLive(): void {
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();

  useEffect(() => {
    const pod = podUrlOrNull();
    if (!pod) return;
    return startAttentionLive({
      askTicket: () => utils.client.realtime.presenceTicket.mutate(),
      caches: utils,
      // tRPC keys start with the procedure path: one of the three reads in
      // flight holds the refresh (an invalidation would restart it).
      busy: () =>
        ATTENTION_READ_PATHS.some(
          (path) => queryClient.isFetching({ queryKey: [path] }) > 0
        ),
      // The audit log rides the same socket on its own, slower refresh.
      also: [
        auditLiveRead({
          invalidate: () => utils.system.listAuditLogs.invalidate(),
          busy: () =>
            queryClient.isFetching({ queryKey: [[...AUDIT_READ_PATH]] }) > 0,
        }),
      ],
      open: async (auth) => {
        const { io } = await import("socket.io-client");
        const socket = io(`${pod.replace(/(?<!\/)\/+$/, "")}/presence`, {
          path: "/socket.io/",
          // Wired first, then connected (`startAttentionLive`).
          autoConnect: false,
          // A function: socket.io calls it on every attempt, so every
          // reconnect carries a fresh, single-use ticket.
          auth,
        });
        const adapter: AttentionSocket = {
          on: (event, listener) => socket.on(event, listener),
          get active() {
            return socket.active;
          },
          connect: () => socket.connect(),
          disconnect: () => socket.disconnect(),
        };
        return adapter;
      },
    });
  }, [utils, queryClient]);
}
