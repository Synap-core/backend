"use client";

/**
 * Pod Admin providers — HeroUI + theme + tRPC + react-query.
 *
 * The tRPC client is identical in shape to admin-ui's: same `@synap-core/api-types`
 * AppRouter, same `superjson` transformer, same `credentials: "include"` so the
 * Kratos session cookie is sent to the pod tRPC endpoint. The only difference
 * is workspace context: pod-admin doesn't pin a workspace globally — pod-level
 * routes (`podAdminProcedure`) don't need an X-Workspace-Id header, and the
 * rare call that acts in one space names it per call (see the split link).
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { HeroUIProvider, ToastProvider } from "@heroui/react";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { httpLink, splitLink } from "@trpc/client";
import { podBatchLinks } from "@synap-core/sdk/links";
import SuperJSON from "superjson";
import { trpc, POD_URL } from "../lib/trpc";
import { podFetch } from "../lib/pod-fetch";
import { PodUrlMissing } from "./_lib/pod-url-missing";
import {
  indexedDbQueryCacheStore,
  keepQueryCache,
  QUERY_CACHE_BUSTER,
} from "../lib/query-persist";
import { ConsoleLocaleProvider } from "../lib/i18n/locale-provider";
import { DeviceTimeZoneSync } from "../lib/time-zone/device-zone-sync";
import { markFrameReadsStale } from "./_lib/object/content/frame-read-cache";
import { followRendererSet } from "../lib/renderer-set-follow";
import { PresenceProvider } from "./_lib/presence/presence-provider";
import { CommandBarProvider } from "./_lib/command-bar/command-bar";
import { LocalPackProvider } from "./_lib/object/content/local-pack/local-pack-provider";
import { LocalPackBanner } from "./_lib/object/content/local-pack/local-pack-banner";
import type { ConsoleRole } from "../lib/route-policy";

export function Providers({
  children,
  identityId,
  consoleRole,
}: {
  children: ReactNode;
  /**
   * The viewer's role as the proxy found it (`x-pod-console-role`; `member`
   * on a page where it did not ask). It shapes what the command bar offers.
   */
  consoleRole: ConsoleRole;
  /**
   * The signed-in identity, from the proxy's `x-pod-admin-id` (null on the
   * pages the proxy does not gate: sign-in, recovery, setup). Keys the query
   * cache kept in this browser; with none, nothing is kept.
   */
  identityId: string | null;
}) {
  // QueryClient + tRPC client created once per mount — `useState` keeps
  // them stable across re-renders without using a ref.
  const [queryClient] = useState(() => {
    const client: QueryClient = new QueryClient({
      // A write from the console may move what a map draws: every kept map
      // read is read anew at its next visit (`frame-read-cache.ts`).
      mutationCache: new MutationCache({
        onSuccess: () => markFrameReadsStale(client),
      }),
      defaultOptions: {
        // These mirror `QUERY_CACHE_DEFAULTS` in `@synap-core/sdk`
        // (synap-app). Pod admin cannot import synap-app packages, so it
        // keeps a copy: change both together. gcTime outlives staleTime so a
        // page opened again within 30 min draws at once and refetches.
        queries: {
          staleTime: 60_000,
          gcTime: 30 * 60_000,
          refetchOnWindowFocus: false,
          retry: 1,
        },
      },
    });
    return client;
  });

  const [trpcClient] = useState(() => {
    const transport = {
      url: `${POD_URL}/trpc`,
      transformer: SuperJSON,
      fetch: podFetch,
    };
    return trpc.createClient({
      links: [
        // Pod-wide by default (no header). A call that must act IN one space —
        // a `workspaceProcedure` such as `profiles.proposeRetire` — names it
        // per call (`{ context: { workspaceId } }`) and goes unbatched, so the
        // header can never leak onto a pod-wide call in the same batch.
        splitLink({
          condition: (op) => typeof op.context.workspaceId === "string",
          true: httpLink({
            ...transport,
            headers: ({ op }) => ({
              "X-Workspace-Id": op.context.workspaceId as string,
            }),
          }),
          // The pod refuses a batch over `TRPC_MAX_BATCH_SIZE` (200) whole
          // (packages/api middleware/trpc-refusal.ts); the console stays
          // well under it. Reads STREAM (the SDK's `podBatchLinks`, the
          // links every Synap client uses): each call settles when its own
          // line arrives, so a slow read (views.execute) no longer holds the
          // fast ones batched with it (finding edf5e543). Writes stay one
          // plain batch.
          false: podBatchLinks({ ...transport, maxItems: 50 }),
        }),
      ],
    });
  });

  // The renderer set this tab draws follows the pod's installed set
  // (`lib/renderer-set-follow.ts`): an update elsewhere reaches open tabs.
  useEffect(() => followRendererSet(queryClient), [queryClient]);

  // What this browser kept for this identity comes back, then stays current
  // (`lib/query-persist.ts`). Pages do not wait for it.
  const lastIdentity = useRef(identityId);
  useEffect(() => {
    // Another identity in this same tab (signed out, then in as someone
    // else, without a full load): the queries in memory are the previous
    // person's. Drop them before this identity's cache is kept, so they are
    // never shown to, or written under, the new one.
    if (lastIdentity.current !== identityId) {
      if (lastIdentity.current !== null) queryClient.clear();
      lastIdentity.current = identityId;
    }
    const store = identityId ? indexedDbQueryCacheStore() : null;
    if (!identityId || !store) return;
    return keepQueryCache(queryClient, store, {
      identityId,
      buster: QUERY_CACHE_BUSTER,
    });
  }, [queryClient, identityId]);

  // No pod address (a deployment error, or a browser that rendered alone after
  // a failed server render): say so once, send nothing (`lib/pod-fetch.ts`).
  if (POD_URL === "") return <PodUrlMissing />;

  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem
      disableTransitionOnChange
    >
      {/* Every field's label sits above it, never inside: what you type
          has the whole field, and a long label cannot overlap it. */}
      <HeroUIProvider labelPlacement="outside-top" reducedMotion="user">
        <trpc.Provider client={trpcClient} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            {/* The ONE proof-of-presence dialog (W3): every approve door asks
                through it when the pod wants the person in person. Around the
                toasts too: a toast's Resume approves. */}
            <PresenceProvider>
              {/* Inside the tRPC + query providers: a toast's content may read
                the pod (the large-approval toast polls its own progress —
                app/_lib/approval-progress). */}
              <ToastProvider
                placement="bottom-right"
                toastProps={{
                  timeout: 4000,
                  shouldShowTimeoutProgress: true,
                  variant: "flat",
                  radius: "md",
                }}
              />
              {/* The person's zone filled in from the device, once, while it
                  is still the default (lib/time-zone). */}
              <DeviceTimeZoneSync />
              {/* The person's language, once (rule i18n §4). */}
              <ConsoleLocaleProvider>
                {/* The ONE command bar (⌘K) for every signed-in page, the
                    console and `/open` alike (`_lib/command-bar`). */}
                <CommandBarProvider
                  signedIn={identityId !== null}
                  role={consoleRole}
                >
                  {/* A local pack drawing in this tab (pod admins only):
                      its one line on every page, the console and `/open`. */}
                  <LocalPackProvider
                    signedIn={identityId !== null}
                    isAdmin={consoleRole === "admin"}
                  >
                    <LocalPackBanner />
                    {children}
                  </LocalPackProvider>
                </CommandBarProvider>
              </ConsoleLocaleProvider>
            </PresenceProvider>
          </QueryClientProvider>
        </trpc.Provider>
      </HeroUIProvider>
    </NextThemesProvider>
  );
}
