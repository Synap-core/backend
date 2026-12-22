"use client";

/**
 * A goal's Home on its page (concept 3adcbe61): the shared `ScopeHome`, read
 * and chosen as a project's is. The goal page draws the name, the status, the
 * tabs and the one filled button above it, so nothing here is filled.
 *
 * A link of the Home to its OWN goal goes to Progress, never to the same Home
 * again: a frame's link or open (`FrameOwnGoalProvider`), and a console link
 * drawn by the Home itself (the click below).
 */

import { useMemo, type MouseEvent } from "react";
import { opensBesideOnClick } from "../../beside/beside-model";
import { FrameOwnGoalProvider } from "../../lens/frame-own-goal";
import { isGoalPage } from "../../lens/hrefs";
import {
  ScopeHome,
  type HomeControl,
  type HomeScope,
} from "../../scope-home/scope-home";

export function GoalHome({
  scope,
  control,
  onProgress,
}: {
  scope: HomeScope;
  control: HomeControl;
  onProgress: () => void;
}) {
  const own = useMemo(
    () => ({ goalId: scope.id, toProgress: onProgress }),
    [scope.id, onProgress]
  );
  const onClickCapture = (event: MouseEvent) => {
    if (!opensBesideOnClick(event)) return;
    const link = (event.target as Element | null)?.closest?.("a[href]");
    const href = link?.getAttribute("href");
    if (!href || !isGoalPage(href, scope.id)) return;
    event.preventDefault();
    event.stopPropagation();
    onProgress();
  };
  return (
    <div data-testid="goal-home" onClickCapture={onClickCapture}>
      <FrameOwnGoalProvider value={own}>
        <ScopeHome scope={scope} control={control} quiet />
      </FrameOwnGoalProvider>
    </div>
  );
}
