"use client";

/**
 * What every step of Share stands in: its head, a body that scrolls, and the
 * way back. Back, and Esc, go one step back; Esc on the list closes (the
 * panel's own). Focus goes into each step, and back to the row it was opened
 * from; it is never lost with a button an act took away.
 */

import { useEffect, useRef, type ReactNode } from "react";
import type { DocumentDownload } from "../export/use-document-download";
import { StepHead } from "./step-parts";

export function StepFrame({
  at,
  cameFrom,
  title,
  settled,
  download,
  onBack,
  onOut,
  onClose,
  children,
}: {
  /** The step on screen, and whose it is; "home": the list. */
  at: string;
  /** The row of the list the last step was opened from. */
  cameFrom: string | null;
  title: string;
  /** No act is under way. */
  settled: boolean;
  /** Its row changes on its own while a PDF is made. */
  download: DocumentDownload | null;
  onBack: () => void;
  /** Off the list, to what it was opened from: a panel that holds more. */
  onOut?: () => void;
  onClose?: () => void;
  children: ReactNode;
}) {
  const home = at === "home";
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(at);
  const opened = useRef(false);
  const from = useRef(cameFrom);
  from.current = cameFrom;
  useEffect(() => {
    // Opening is the panel's own: it takes the focus in.
    if (!opened.current) {
      opened.current = true;
      return;
    }
    const moved = shown.current !== at;
    shown.current = at;
    const now = document.activeElement;
    if (!moved && (!settled || (now && now !== document.body))) return;
    const row = [
      ...(root.current?.querySelectorAll<HTMLElement>("[data-share-row]") ??
        []),
    ].find((el) => el.dataset.shareRow === from.current);
    const field = root.current?.querySelector<HTMLElement>(
      "input:not([readonly])"
    );
    const to = !moved
      ? heading.current
      : at === "home"
        ? (row ?? heading.current)
        : (field ?? heading.current);
    to?.focus({ preventScroll: true });
  }, [at, settled, download?.state.running, download?.receipt]);
  return (
    <div
      ref={root}
      className="flex min-h-0 w-full flex-1 flex-col p-2"
      data-share-step={at.split(":")[0]}
      onKeyDown={(event) => {
        // One step back; on the list, the panel's own Esc closes it.
        if (event.key !== "Escape" || home || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      <StepHead
        title={title}
        headingRef={heading}
        onBack={home ? onOut : onBack}
        onClose={onClose}
      />
      <div
        // Drawn anew with each step, which fades in.
        key={at}
        className={`flex min-h-0 flex-1 flex-col overflow-y-auto motion-safe:animate-[beside-fade-in_160ms_ease-out] ${
          home ? "" : "gap-3 px-2 pb-2 pt-1"
        }`}
      >
        {children}
      </div>
    </div>
  );
}
