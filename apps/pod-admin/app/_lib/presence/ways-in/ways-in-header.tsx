"use client";

/**
 * The head of "Ways to confirm it's you" on the person's Security page and
 * the onboarding step: the title, how many they hold out of the two
 * `enforce` keeps, and the one sentence that says what that means. A failed
 * count is said, with Try again; it never reads as "none".
 */
import { StatusPill } from "../../../(admin)/components/status-pill";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { useWaysIn } from "./use-ways-in";
import { WAYS_IN_ANCHOR, waysInMark } from "./ways-in-model";
import { ResourceRowError } from "../../../(admin)/components/resource-row";

const CATALOGS = { en, fr };

/** `headingLevel`: h2 on a page of its own, h3 inside a step that has its own h2. */
export function WaysInHeader({
  headingLevel: Heading = "h2",
}: {
  headingLevel?: "h2" | "h3";
}) {
  const t = useT(CATALOGS);
  const { state, retry } = useWaysIn();
  const mark = waysInMark(state);
  return (
    <header id={WAYS_IN_ANCHOR} className="flex scroll-mt-6 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Heading className="type-body font-semibold text-foreground">
          {t("waysIn.title")}
        </Heading>
        {mark ? (
          <StatusPill
            kind={mark.tone}
            label={t("waysIn.count", { count: mark.count, of: mark.of })}
          />
        ) : null}
      </div>
      <p className="type-caption text-foreground/65">{t("waysIn.hint")}</p>
      {state.kind === "failed" ? (
        <ResourceRowError
          compact
          message={t("waysIn.failed")}
          onRetry={retry}
        />
      ) : mark ? (
        <p
          className={
            mark.tone === "stale"
              ? "type-caption font-medium text-warning"
              : "type-caption text-foreground/80"
          }
        >
          {t(mark.line)}
        </p>
      ) : null}
    </header>
  );
}
