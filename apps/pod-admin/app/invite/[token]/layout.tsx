import type { ReactNode } from "react";
import { headers } from "next/headers";
import { ReaderLocaleScope } from "../../../lib/i18n/locale-provider";
import { publicCopyLocale } from "../../../lib/public-copy";

/**
 * The invite is opened by someone with no account here, so no saved language:
 * it speaks their browser's (`Accept-Language`, read like the root layout
 * reads it). A saved language still wins.
 */
export default async function InviteLayout({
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
