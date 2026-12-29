import { randomUUID } from "node:crypto";
import type { NextConfig } from "next";
import { consoleRedirects } from "./lib/console-nav";

/**
 * One id per build, and baked into the bundle ON PURPOSE (unlike the pod's
 * public URL, below): it names this build, so the query cache a browser kept
 * (`lib/query-persist.ts`) is dropped when a new build ships, instead of
 * hydrating old shapes into new code.
 */
const BUILD_ID = randomUUID();

/**
 * Pod Console is a dedicated operator origin. Browser API configuration is
 * injected at request time by the root layout, never baked into this reusable
 * Next image via NEXT_PUBLIC_*.
 */
const nextConfig: NextConfig = {
  output: "standalone",
  // The theme compiler (lib/theme-source.ts) reads the token SSOT mirror and the
  // bundled example themes at request time, and `lib/frame-look.ts` the font
  // files; the standalone trace would otherwise leave them out of the image.
  outputFileTracingIncludes: {
    "/**": [
      "./app/synap-tokens.css",
      "./app/fonts/*.woff2",
      "./themes/*.theme.css",
    ],
  },
  env: { POD_ADMIN_BUILD_ID: BUILD_ID },
  experimental: {
    // How long (seconds) the client router reuses a page it already rendered.
    // The root layout is `force-dynamic` and Next 16 defaults this to 0, so
    // every navigation (Back to a page seen a second ago included) waited for
    // the server and the proxy's pod checks again. Pages read their data
    // client-side through tRPC, which keeps its own freshness, and
    // `router.refresh()` still drops this cache. Pinned by
    // `__tripwires__/router-stale-times.test.ts`.
    staleTimes: { dynamic: 30 },
    // Next's SSR layer rewrites `useEffect(fn)` into
    // `process.env.__NEXT_PRIVATE_MINIMIZE_MACRO_FALSE && useEffect(fn)` and
    // points `process` at a module-level import. The minifier does not keep
    // that name apart from the function's own locals: on 10 Dec 2026 the
    // command bar's `IntentRoutes` got a local `const` with the same short name
    // declared after the first effect, so EVERY server render of a signed-in
    // page threw `ReferenceError: Cannot access 'l' before initialization`
    // (digest 1921144643). Next answered 500 with an empty shell and the
    // browser rendered client-side, where the root layout's inline script
    // never runs and the console talked to its own origin. The rewrite only
    // saves effect code on the server, so it stays off. Pinned by
    // `__tripwires__/ssr-effect-rewrite.test.ts`.
    optimizeServerReact: false,
  },
  // The pod-admin shell consumes the workspace's @synap-core/api-types
  // package directly (it ships pre-built `dist/` so transpilation is not
  // required, but listing it keeps Next.js's source-map probe happy when
  // the workspace symlink is followed during dev).
  transpilePackages: ["@synap-core/api-types", "@synap/governance-policy"],
  // `next build` does not type-check again (decision 7cc27d66, founder,
  // 7 Dec 2026). The package's `typecheck` script is the one check:
  // `next typegen` writes the route and page types this build used to
  // generate, then `tsc --noEmit` checks them with the app, in CI's
  // `pnpm typecheck` before any image is built. The `tsc` inside `next build`
  // measured 1.07 GB RSS on a pod host (6 Dec 2026) for a check CI had
  // already run. Pinned by `__tripwires__/build-type-check.test.ts`.
  typescript: { ignoreBuildErrors: true },
  // Sent on every response, static files included (`proxy.ts` never sees
  // those). HSTS only when the request came over https (Next fills
  // `x-forwarded-proto` itself when no proxy did), so a console on plain http
  // or localhost is never pinned. The value is `deploy/Caddyfile`'s, which
  // replaces these with its own copy rather than adding a second.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [{ key: "X-Content-Type-Options", value: "nosniff" }],
      },
      {
        source: "/:path*",
        has: [{ type: "header", key: "x-forwarded-proto", value: "https" }],
        headers: [
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
        ],
      },
    ];
  },
  // Every page that moved keeps its old URL working. Generated from the
  // `legacy` entries in `lib/console-nav.ts` (temporary 307s while the IA is
  // dogfooded), so a move is declared once, next to the page's new address.
  async redirects() {
    return consoleRedirects();
  },
};

export default nextConfig;
