/**
 * /d/[token] — the page a stranger opens for a published copy (Share ›
 * Public copy). Public: the proxy lets exactly `/d/<one segment>` through
 * with no session check (`lib/public-copy.ts`), with `X-Robots-Tag: noindex`
 * and `Referrer-Policy: no-referrer`, and the root layout mounts no tRPC
 * client for it. The page itself is read in the reader's browser from the
 * pod's public read (`PublicCopyPage`).
 *
 * The metadata says the same as the headers: never indexed, never followed,
 * never sends its address (the token) as a referrer.
 */

import type { Metadata } from "next";
import { headers } from "next/headers";
import { resolveLocale } from "@synap-core/types/i18n";
import { PUBLIC_COPY_ROBOTS } from "../../../lib/public-copy";
import { publicCopyT } from "../../_lib/public-copy/copy";
import { PublicCopyPage } from "../../_lib/public-copy/public-copy-page";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  // The tab title in the reader's language (their browser's languages).
  const accept = (await headers()).get("accept-language") ?? "";
  const locale = resolveLocale(
    accept.split(",").map((part) => part.split(";")[0]!.trim())
  );
  return {
    title: publicCopyT(locale)("page.title"),
    robots: PUBLIC_COPY_ROBOTS,
    referrer: "no-referrer",
  };
}

export default async function PublicCopyRoute({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <PublicCopyPage token={token} />;
}
