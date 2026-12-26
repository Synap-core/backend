"use client";

/**
 * A Releases row's one extra line: what approving lets happen (push, publish
 * or deploy), the repo, the branch or target, the short commit (a link to it
 * on GitHub when the repo is a slug, `review-release.ts`) and the gate
 * result the agent filed. It ends with what an approval is: the record of
 * the yes. The pod never runs the deploy.
 */

import { ArrowUpRight } from "lucide-react";
import { externalProps } from "../../../../lib/exit-link";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import type { ReleaseFacts } from "./review-release";

const CATALOGS = { en, fr };

export function ReleaseLine({ release }: { release: ReleaseFacts }) {
  const t = useT(CATALOGS);
  const step = t(`release.step.${release.step ?? "ship"}`);
  return (
    <p
      data-release-line=""
      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[length:var(--synap-text-xs)] text-foreground/70"
    >
      <span className="font-medium text-foreground/80">{step}</span>
      <span>{release.repo}</span>
      <span>{release.target ?? release.branch}</span>
      {release.commitUrl ? (
        <a
          href={release.commitUrl}
          {...externalProps(release.commitUrl)}
          data-release-commit=""
          aria-label={t("release.commit", { commit: release.commit })}
          className="relative z-10 inline-flex items-center gap-0.5 rounded-sm font-mono text-foreground/80 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {release.commit}
          <ArrowUpRight className="h-3 w-3" aria-hidden />
        </a>
      ) : (
        <span className="font-mono">{release.commit}</span>
      )}
      {release.gate && (
        <span
          data-release-gate={release.gate.passed ? "passed" : "failed"}
          title={release.gate.summary ?? undefined}
          className={
            release.gate.passed ? "text-foreground/80" : "text-status-down"
          }
        >
          {release.gate.passed
            ? t("release.gatePassed")
            : t("release.gateFailed")}
        </span>
      )}
      <span>{t("release.records")}</span>
    </p>
  );
}
