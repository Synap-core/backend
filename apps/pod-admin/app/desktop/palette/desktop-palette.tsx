"use client";

/**
 * Keeps the bar in step with the window it floats in. Each time the app shows
 * the window the bar opens fresh, except when the person only looked
 * elsewhere a moment ago: then what they left, an answer still being written
 * included, is still there. In a browser it is the bar, open, on an empty
 * page, and a pick goes to its page as anywhere.
 */

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { desktopApp, type DesktopPaletteState } from "../../../lib/desktop-app";
import { useCommandBar } from "../../_lib/command-bar/command-bar";
import {
  useReportCommandBarHost,
  type CommandBarHost,
} from "../../_lib/command-bar/command-bar-host";
import { takeOpens } from "../../_lib/open-door";

/** How long what the person left behind is kept for them. */
export const KEEP_MS = 5 * 60_000;

export function DesktopPalette() {
  const bar = useCommandBar();
  const barRef = useRef(bar);
  barRef.current = bar;
  const report = useReportCommandBarHost();
  const [floats, setFloats] = useState(false);

  useEffect(() => {
    if (!report) return;
    const app = desktopApp();
    let live = true;
    let leftAt: number | null = null;
    // Closed only to open again at once: the window stays.
    let renewing = false;
    let host: CommandBarHost = { app: null, items: [], away: false };
    const undo: Array<() => void> = [() => report(null)];

    const show = (told: DesktopPaletteState) => {
      const kept = leftAt !== null && Date.now() - leftAt < KEEP_MS;
      if (leftAt !== null && (!kept || told.query)) {
        renewing = true;
        flushSync(() => barRef.current?.close());
        renewing = false;
      }
      leftAt = null;
      host = { ...host, items: told.items, away: false };
      report(host);
      // Still open from before: this changes nothing.
      barRef.current?.open(told.query);
    };

    void (async () => {
      const told = (await app?.palette()) ?? null;
      if (!live) return;
      if (!app || !told) {
        report(host);
        barRef.current?.open();
        return;
      }
      host = {
        ...host,
        app,
        onClosed: () => {
          leftAt = null;
          if (!renewing) app.closed();
        },
      };
      report(host);
      setFloats(true);
      undo.push(
        takeOpens(app.open),
        app.onShown(async () => {
          // The app that just showed the window but cannot say what it
          // offers still gets its bar, without this computer's rows.
          const now = await app.palette();
          if (live) show(now ?? { visible: true, query: "", items: [] });
        }),
        app.onHidden((keep) => {
          if (!keep) return barRef.current?.close();
          leftAt = Date.now();
          host = { ...host, away: true };
          report(host);
        })
      );
      if (told.visible) show(told);
    })();

    return () => {
      live = false;
      for (const end of undo) end();
    };
  }, [report]);

  // The window has no frame and no background: only the bar is seen.
  return floats ? (
    <style>{`html, body { background: transparent !important; }`}</style>
  ) : null;
}
