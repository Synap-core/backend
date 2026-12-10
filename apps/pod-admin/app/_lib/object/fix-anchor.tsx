"use client";

import { useEffect, type ReactNode } from "react";

/**
 * A card a fix lands on (`wakeFixDoor`, `noTakerDoor`, a page's next move:
 * `#wakes-agents`, `#takes`, `#reconnect`, `#computer`): an anchor that takes
 * focus when the page opens on it, so the reader is put where the fix is
 * made, not only scrolled near it.
 */
export function FixAnchor({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (window.location.hash !== `#${id}`) return;
    focusAnchor(id);
  }, [id]);
  return (
    <div
      id={id}
      tabIndex={-1}
      className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {children}
    </div>
  );
}

/** Put the reader on an anchor already on the page; false when it is not. */
export function focusAnchor(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  el.scrollIntoView({ block: "center" });
  el.focus();
  return true;
}
