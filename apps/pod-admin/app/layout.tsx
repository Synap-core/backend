import type { Metadata } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
// The ochre token SSOT (mirrored; see lib/ochre-theme.ts), before the app CSS.
import "./synap-tokens.css";
import "./globals.css";
import { Providers } from "./providers";
import { readPreviewBuild } from "./_lib/object/content/local-pack/preview-comment-model";
import { earlyBarScript } from "./_lib/command-bar/early-bar";
import { frameT } from "./_lib/object/content/frame-copy";
import { TranslationGuard } from "./_lib/translation-guard";
import { DesktopWindowProvider } from "./_lib/desktop-window";
import { isDesktopWindow } from "../lib/desktop-window";
import { navCollapsedScript } from "../lib/nav-collapsed";
import { themeStylesheet } from "../lib/theme-source";
import { THEME_STYLE_ID } from "../lib/theme-frame";
import { serverPodUrl } from "../lib/public-pod-url";
import { CONSOLE_ROLE_HEADER, parseConsoleRole } from "../lib/route-policy";
import {
  PUBLIC_PAGE_COPY,
  PUBLIC_PAGE_HEADER,
  publicCopyLocale,
  servedLang,
} from "../lib/public-copy";

/**
 * SELF-HOSTED, deliberately — `next/font/google` fetches from
 * `fonts.gstatic.com` AT BUILD TIME, which made `docker build` depend on
 * Google being reachable from the build host. That is a real dependency, not a
 * theoretical one: the team pod's builder can reach the npm registry (its
 * `pnpm install --frozen-lockfile` succeeds) but not gstatic, so the image
 * build failed on `Failed to fetch JetBrains Mono` while the same commit built
 * fine on a host with open egress.
 *
 * The woff2 files in ./fonts are the same latin-subset files Google serves,
 * committed once. The build is now hermetic: no network, no third-party
 * uptime, identical output on every host.
 *
 * Keep `variable` and `display` identical to the previous google-font config —
 * `globals.css` consumes these CSS variables and nothing else changes.
 */
// Body face: Geist, the ochre token SSOT's `--synap-font-body` (decision
// 53e110df). The files are synap-app design-tokens' latin subset (OFL, see
// ./fonts/OFL-Geist.txt); 600 is the heaviest weight the SSOT ships.
const geist = localFont({
  src: [
    { path: "./fonts/geist-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/geist-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/geist-600.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-sans",
  display: "swap",
});

const fraunces = localFont({
  src: [
    { path: "./fonts/fraunces-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/fraunces-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/fraunces-600.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-heading",
  display: "swap",
});

const jetMono = localFont({
  src: [
    {
      path: "./fonts/jetbrains-mono-400.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "./fonts/jetbrains-mono-500.woff2",
      weight: "500",
      style: "normal",
    },
  ],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Pod Console",
  description: "Operate your pod: what needs you, what runs, who has access.",
};

// A managed Pod can move from a warm hostname to its claimed hostname without
// rebuilding the shared Pod Admin image. Read its public API origin at request
// time and expose only that safe, browser-required value to client modules.
export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // `lang` is the language the served page is written in: the reader's own
  // (their browser's) on a published copy, sign-in, an invite and a consent,
  // else English, which the console speaks until `users.me.locale` answers.
  // From there `ConsoleLocaleProvider` / `ReaderLocaleScope` move the words
  // and `lang` together (rule i18n §4).
  // The proxy sets the identity on every page it gates (and overwrites any
  // client-sent value there); it keys the query cache this browser keeps.
  const h = await headers();
  const identityId = h.get("x-pod-admin-id");
  // The role the proxy found, for the command bar (absent where it did not
  // ask, read as `member`).
  const consoleRole = parseConsoleRole(h.get(CONSOLE_ROLE_HEADER));
  // A published copy (`/d/<token>`): the proxy marked it, and its page mounts
  // nothing that reads the pod but the copy's public read.
  const publicPage = h.get(PUBLIC_PAGE_HEADER) === PUBLIC_PAGE_COPY;
  // Its language is the reader's, from their browser's Accept-Language.
  const publicLocale = publicPage
    ? publicCopyLocale(h.get("accept-language"))
    : undefined;
  // The optional theme file (lib/theme-file.ts): one validated, compiled
  // stylesheet of custom properties, or null for the console's own look.
  const themeCss = await themeStylesheet();
  const t = frameT();
  return (
    <html
      lang={servedLang(h)}
      suppressHydrationWarning
      className={`${geist.variable} ${fraunces.variable} ${jetMono.variable}`}
    >
      <body
        suppressHydrationWarning
        className="bg-background text-foreground antialiased min-h-screen font-sans"
      >
        {themeCss ? (
          <style
            id={THEME_STYLE_ID}
            dangerouslySetInnerHTML={{ __html: themeCss }}
          />
        ) : null}
        <script dangerouslySetInnerHTML={{ __html: navCollapsedScript() }} />
        {/* ⌘K answers from the first paint, before the page's scripts run.
            Only where the bar itself will be: a signed-in page. */}
        {identityId && !publicPage ? (
          <script
            dangerouslySetInnerHTML={{
              __html: earlyBarScript({
                label: t("commandBar.label"),
                placeholder: t("commandBar.placeholder"),
                starting: t("commandBar.starting"),
              }),
            }}
          />
        ) : null}
        <TranslationGuard />
        <Providers
          podUrl={serverPodUrl()}
          preview={readPreviewBuild(process.env.POD_ADMIN_PREVIEW)}
          identityId={publicPage ? null : identityId}
          consoleRole={consoleRole}
          publicPage={publicPage}
          publicLocale={publicLocale}
        >
          <DesktopWindowProvider value={isDesktopWindow(h.get("user-agent"))}>
            {children}
          </DesktopWindowProvider>
        </Providers>
      </body>
    </html>
  );
}
