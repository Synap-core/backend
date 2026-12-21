"use client";

/**
 * An agent's ask to RELEASE a version, drawn on the document (versions plan
 * b24e4f1a: an agent proposes a release, only a person promotes it). One line,
 * the question first: "Release this version?", then which version (the draft
 * saved when) and the label the agent suggests. The request body draws it in
 * the change's place and the ONE decision bar under it, whose verbs this
 * ask names ("Release", "Not now": `releaseAskVerbs`); approving runs the
 * person's promote. Who asked and when is the request's own line
 * (`ChangeLine`), never repeated here.
 *
 * Read from the shared reading (`releaseRequestView`,
 * `@synap-core/types/proposals/readings`), never from the raw payload.
 */

import { Flag } from "lucide-react";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import type { ReleaseRequestView } from "@synap-core/types/proposals/readings";
import { formatRelative } from "@synap-core/types/value-format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { TIME_CATALOGS, type en } from "./copy";

type T = TFunction<typeof en>;

/** The decision bar's two verbs for a release ask. */
export function releaseAskVerbs(t: T): { approve: string; reject: string } {
  return { approve: t("release.ask.approve"), reject: t("release.ask.notNow") };
}

/** The one line, drawn with the reader's words (pure: tests render it). */
export function ReleaseAskLine({
  release,
  t,
  locale,
  now = Date.now(),
}: {
  release: ReleaseRequestView;
  t: T;
  locale: Locale;
  now?: number;
}) {
  const facts = [
    release.savedAt
      ? t("release.ask.draft", {
          when: formatRelative(release.savedAt, now, { locale }),
        })
      : null,
    release.label ? t("release.ask.label", { label: release.label }) : null,
  ].filter((f): f is string => f !== null);
  return (
    <p
      data-release-ask={release.versionId}
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-foreground"
    >
      <Flag aria-hidden className="h-4 w-4 shrink-0 text-foreground/70" />
      <span className="font-medium">{t("release.ask")}</span>
      {facts.map((fact) => (
        <span key={fact} className="text-foreground/70">
          {"· "}
          {fact}
        </span>
      ))}
    </p>
  );
}

/** {@link ReleaseAskLine} in the console's language. */
export function ReleaseAsk({ release }: { release: ReleaseRequestView }) {
  const t = useT(TIME_CATALOGS);
  const locale = useConsoleLocale();
  return <ReleaseAskLine release={release} t={t} locale={locale} />;
}

/** {@link releaseAskVerbs} in the console's language. */
export function useReleaseAskVerbs(): { approve: string; reject: string } {
  return releaseAskVerbs(useT(TIME_CATALOGS));
}
