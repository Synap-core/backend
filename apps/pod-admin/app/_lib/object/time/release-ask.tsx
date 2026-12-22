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
import {
  readingKeyOf,
  type ReleaseRequestView,
} from "@synap-core/types/proposals/readings";
import { formatRelative } from "@synap-core/types/value-format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { TIME_CATALOGS, type en } from "./copy";
import { useCanRelease } from "./use-document-versions";

type T = TFunction<typeof en>;

/** The decision bar's two verbs for a release ask. */
export interface ReleaseAskVerbs {
  approve: string;
  reject: string;
  /** Why the reader cannot release this (Release waits; "Not now" stays). */
  blocked: string | null;
}

/**
 * The decision bar's two verbs for a release ask. `mayRelease` is the pod's
 * answer for this reader; only a clear "no" blocks (while it is unread the
 * pod's own refusal still guards the press).
 */
export function releaseAskVerbs(
  t: T,
  mayRelease: boolean | null = null
): ReleaseAskVerbs {
  return {
    approve: t("release.ask.approve"),
    reject: t("release.ask.notNow"),
    blocked: mayRelease === false ? t("release.ask.blocked") : null,
  };
}

/** A decision bar for this request offers no "Always approve" (a release is a person's call each time). */
export function isReleaseAsk(row: {
  targetType?: unknown;
  proposalType?: unknown;
}): boolean {
  const s = (v: unknown) => (typeof v === "string" ? v : null);
  return (
    readingKeyOf({
      targetType: s(row.targetType),
      proposalType: s(row.proposalType),
    }) === "document/release"
  );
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

/**
 * {@link releaseAskVerbs} in the console's language, for the document the ask
 * names. The pod says who may release (`useCanRelease`); an editor is told so
 * and cannot press Release.
 */
export function useReleaseAskVerbs(
  documentId: string | null
): ReleaseAskVerbs {
  const t = useT(TIME_CATALOGS);
  const read = useCanRelease(documentId);
  return releaseAskVerbs(t, documentId && read.known ? read.can : null);
}
