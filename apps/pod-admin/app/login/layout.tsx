import type { ReactNode } from "react";
import { headers } from "next/headers";
import { ReaderLocaleScope } from "../../lib/i18n/locale-provider";
import { publicCopyLocale } from "../../lib/public-copy";

/**
 * Sign-in is opened by someone who may have no saved language yet, so it
 * speaks their browser's (`Accept-Language`, read like the root layout reads
 * it). A saved language still wins. The same scope as the invite's.
 */
export default async function LoginLayout({
  children,
}: {
  children: ReactNode;
}) {
  const h = await headers();
  return (
    <ReaderLocaleScope
      readerLocale={publicCopyLocale(h.get("accept-language"))}
    >
      {children}
    </ReaderLocaleScope>
  );
}
