/**
 * Which language the Pod Console speaks, the pure half of `locale-provider.tsx`.
 *
 * The person's language is `users.me.locale` (`users.setLocale` writes it).
 * Until that read answers, or when it fails (a page outside sign-in), the
 * console speaks English, the source language: guessing from the browser
 * would flash French at a person who chose English.
 */

import {
  DEFAULT_LOCALE,
  resolveLocale,
  type Locale,
} from "@synap-core/types/i18n";

/**
 * The catalog language for a `users.me` answer (absent while loading or
 * failed). `readerLocale` is what to speak when the person has no saved
 * language: only a page a stranger opens passes one (`speaksReaderLocale`).
 */
export function consoleLocaleOf(
  me: { locale?: string | null } | null | undefined,
  readerLocale: Locale = DEFAULT_LOCALE
): Locale {
  return me?.locale ? resolveLocale([me.locale]) : readerLocale;
}

/**
 * The pages a person opens BEFORE they have an account here, so no saved
 * language exists to read: the invite (`/invite/<token>`). They speak the
 * reader's browser language (`Accept-Language`); every other page keeps
 * English until `users.me` answers.
 */
export function speaksReaderLocale(pathname: string | null): boolean {
  return /^\/invite\/[^/]+\/?$/.test(pathname ?? "");
}
