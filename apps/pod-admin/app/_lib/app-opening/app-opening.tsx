"use client";

/**
 * The screen between a person and an app when nothing is asked of them
 * (founder, 31 Dec 2026): the app's picture and "Opening <app>", no card, no
 * form. One element for the whole wait, so it never changes shape:
 *
 *   not known yet   an empty plate and "One moment…" (`app` null);
 *   opening         the app's mark and its name;
 *   slow            one more line, in a space already kept for it;
 *   failed          the same place, one plain line, a retry. The caller comes
 *                   here too when nothing answered for `GIVE_UP_AFTER_MS`.
 *
 * Nothing is drawn for the first `APPEARS_AFTER_MS`: a quick pass shows no
 * screen at all. `app` is given ONLY when the server said the app is approved
 * for this pod or already allowed by this person: an app chooses its own name
 * and picture, so until then this screen says neither.
 */
import { useEffect, useState } from "react";
import { Button } from "@heroui/react";
import { useT } from "../../../lib/i18n/locale-provider";
import { APP_MARK_BOX, AppMark, type AppIdentity } from "./app-mark";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export const APPEARS_AFTER_MS = 300;
export const SLOW_AFTER_MS = 5_000;
/** No answer by then: the caller shows the failed state, with a retry. */
export const GIVE_UP_AFTER_MS = 20_000;

export interface OpeningFailure {
  /** Why, in one plain line; absent = the pod did not answer. */
  line?: string;
  onRetry: () => void;
  /** Another way out, when there is one. */
  other?: { label: string; onPress: () => void };
  busy?: boolean;
}

export function AppOpening({
  app = null,
  failure = null,
}: {
  app?: AppIdentity | null;
  failure?: OpeningFailure | null;
}) {
  const t = useT(CATALOGS);
  const [appeared, setAppeared] = useState(false);
  const [slow, setSlow] = useState(false);
  const failed = failure !== null;

  useEffect(() => {
    const timer = setTimeout(() => setAppeared(true), APPEARS_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    // Each try has its own patience.
    if (failed) return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [failed]);

  const title = app
    ? t(failed ? "opening.failed" : "opening.app", { name: app.name })
    : t(failed ? "opening.failedUnknown" : "opening.unknown");
  const line = failed
    ? (failure.line ?? t("opening.noAnswer"))
    : slow
      ? t("opening.slow")
      : null;
  const drawn = appeared || failed;

  return (
    <main
      className="flex min-h-screen items-center justify-center px-6 py-16 text-center"
      data-app-opening={failed ? "failed" : app ? "app" : "unknown"}
    >
      <div className={drawn ? "app-opening w-full max-w-sm" : undefined}>
        {/* Mounted before its words, so a screen reader hears them arrive. */}
        <div
          role="status"
          aria-atomic="true"
          className="flex flex-col items-center gap-5"
        >
          {drawn ? (
            <>
              <span
                aria-hidden
                className={`flex ${failed ? "" : "app-opening-mark"}`}
              >
                {app ? (
                  <AppMark app={app} />
                ) : (
                  <span className={`${APP_MARK_BOX} bg-foreground/[0.08]`} />
                )}
              </span>
              <div className="flex w-full flex-col gap-1.5">
                <h1 className="font-heading type-title break-words font-medium tracking-tight text-foreground">
                  {title}
                </h1>
                <p className="type-body min-h-6 text-foreground/65">{line}</p>
              </div>
            </>
          ) : null}
        </div>
        {failed ? (
          <div className="mt-4 flex flex-col items-center gap-2">
            <Button
              color="primary"
              radius="md"
              className="min-h-11 font-medium"
              isDisabled={failure.busy}
              onPress={failure.onRetry}
            >
              {t("opening.retry")}
            </Button>
            {failure.other ? (
              <Button
                variant="light"
                radius="md"
                className="min-h-11"
                isDisabled={failure.busy}
                onPress={failure.other.onPress}
              >
                {failure.other.label}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </main>
  );
}
