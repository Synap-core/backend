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

import { ViewerIdProvider } from "../lib/viewer-id";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  DEFAULT_LOCALE,
  setAmbientCatalogLocale,
  type Locale,
} from "@synap-core/types/i18n";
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
import { trpc } from "../lib/trpc";
import { fetchPodAddress, podUrl, setPodAddress } from "../lib/pod-address";
import { podFetch } from "../lib/pod-fetch";
import { PodUrlMissing } from "./_lib/pod-url-missing";
import {
  indexedDbQueryCacheStore,
  keepQueryCache,
  PERSIST_MAX_AGE_MS,
  QUERY_CACHE_BUSTER,
} from "../lib/query-persist";
import { ConsoleLocaleProvider } from "../lib/i18n/locale-provider";
import { DeviceTimeZoneSync } from "../lib/time-zone/device-zone-sync";
import {
  FRAME_READ_PATH,
  markFrameReadsStale,
} from "./_lib/object/content/frame-read-cache";
import { followRendererSet } from "../lib/renderer-set-follow";
import { PresenceProvider } from "./_lib/presence/presence-provider";
import {
  CommandBarKeep,
  CommandBarProvider,
} from "./_lib/command-bar/command-bar";
import { RecordOpens } from "./_lib/record-open/record-opens";
import { MarketplaceModalProvider } from "./(admin)/marketplace/_lib/marketplace-modal";
import { LocalPackProvider } from "./_lib/object/content/local-pack/local-pack-provider";
import { LocalPackBanner } from "./_lib/object/content/local-pack/local-pack-banner";
import {
  ArrivingComment,
  PreviewBar,
} from "./_lib/object/content/local-pack/preview-comment";
import type { PreviewBuild } from "./_lib/object/content/local-pack/preview-comment-model";
import type { ConsoleRole } from "../lib/route-policy";

type ProvidersProps = {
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
  /**
   * What a PR's lab preview says it is (`readPreviewBuild`); null in every
   * release. It shows the preview's bar, with its Comment.
   */
  preview?: PreviewBuild | null;
};

/**
 * Mounts nothing of the console until it knows where its pod is. The address
 * comes from the root layout's `podUrl` prop (props travel in the RSC payload,
 * which a browser that renders alone after a failed server render still has);
 * with none, from the console's own `/api/runtime-config`. If neither gives a
 * usable address, the one notice is drawn and nothing is sent
 * (`lib/pod-fetch.ts` would refuse a relative target anyway).
 */
export function Providers({
  podUrl: seed,
  publicPage = false,
  publicLocale = DEFAULT_LOCALE,
  ...rest
}: ProvidersProps & {
  /** The address the server read from POD_PUBLIC_URL for this request ("" when unusable). */
  podUrl: string;
  /**
   * A published copy page (`/d/<token>`, marked by the proxy): only the
   * theme, HeroUI and the reader's language. No tRPC client, no session or
   * presence read, no command bar: nothing on it asks the pod but the copy's
   * own public read (`app/_lib/public-copy`).
   */
  publicPage?: boolean;
  /**
   * The public page's language, read by the server from the reader's
   * `Accept-Language` (`publicCopyLocale`): the page draws once, in it.
   */
  publicLocale?: Locale;
}) {
  const [state, setState] = useState<"ready" | "loading" | "missing">(() =>
    setPodAddress(seed) ? "ready" : "loading"
  );
  useEffect(() => {
    if (state !== "loading") return;
    let live = true;
    void fetchPodAddress().then((address) => {
      if (live) setState(setPodAddress(address) ? "ready" : "missing");
    });
    return () => {
      live = false;
    };
  }, [state]);
  if (state === "missing") return <PodUrlMissing />;
  if (state === "loading") return null;
  if (publicPage)
    return (
      <PublicProvidersReady locale={publicLocale}>
        {rest.children}
      </PublicProvidersReady>
    );
  return <ProvidersReady {...rest} />;
}

/**
 * The public copy page's providers. Its language is the reader's (a stranger
 * has no account), read by the server from the request's `Accept-Language`
 * and passed in: the page draws ONCE, in it. Never re-resolved after mount:
 * a later change of language would remount the page and send its one public
 * read twice.
 */
function PublicProvidersReady({
  locale,
  children,
}: {
  locale: Locale;
  children: ReactNode;
}) {
  // Before the page renders: it reads the ambient locale as it draws.
  setAmbientCatalogLocale(locale);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem
      disableTransitionOnChange
    >
      <HeroUIProvider reducedMotion="user">{children}</HeroUIProvider>
    </NextThemesProvider>
  );
}

function ProvidersReady({
  children,
  identityId,
  consoleRole,
  preview = null,
}: ProvidersProps) {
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
    // A page's kept answers (`kept-page-reads.ts`): nothing observes a frame
    // read, so the 30 min above would drop it from memory, and from this
    // browser's store with it, before the store's own 24 h. Applies to
    // answers restored from the store too (hydrate builds with key defaults).
    client.setQueryDefaults([[...FRAME_READ_PATH]], {
      gcTime: PERSIST_MAX_AGE_MS,
    });
    return client;
  });

  const [trpcClient] = useState(() => {
    const transport = {
      url: `${podUrl()}/trpc`,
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
              {/* What this person opens, remembered (`_lib/record-open`). */}
              {identityId !== null && <RecordOpens />}
              {/* The person's language, once (rule i18n §4). It remounts what
                  is below when it arrives; an open ⌘K outlives that. */}
              <CommandBarKeep>
                <ConsoleLocaleProvider>
                  {/* A local pack drawing in this tab (pod admins only): its
                    one line on every page, the console and `/open`. It wraps
                    the command bar, which draws ⌘K as a sibling of the page:
                    inside the bar's provider, the bar never saw the pack. */}
                  <LocalPackProvider
                    signedIn={identityId !== null}
                    isAdmin={consoleRole === "admin"}
                  >
                    {/* The ONE command bar (⌘K) for every signed-in page, the
                      console and `/open` alike (`_lib/command-bar`). */}
                    <CommandBarProvider
                      signedIn={identityId !== null}
                      role={consoleRole}
                    >
                      {/* The ONE Marketplace modal (`useMarketplaceModal`):
                        wherever the product proposes adding a tool. */}
                      <MarketplaceModalProvider
                        signedIn={identityId !== null}
                        role={consoleRole}
                      >
                        <LocalPackBanner />
                        <PreviewBar preview={preview} />
                        {identityId !== null ? <ArrivingComment /> : null}
                        <ViewerIdProvider value={identityId}>
                          {children}
                        </ViewerIdProvider>
                      </MarketplaceModalProvider>
                    </CommandBarProvider>
                  </LocalPackProvider>
                </ConsoleLocaleProvider>
              </CommandBarKeep>
            </PresenceProvider>
          </QueryClientProvider>
        </trpc.Provider>
      </HeroUIProvider>
    </NextThemesProvider>
  );
}
