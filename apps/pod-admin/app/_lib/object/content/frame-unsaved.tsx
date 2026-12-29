"use client";

/**
 * A person who leaves the page while a frame still holds changes the pod does
 * not have (`@synap-core/types/cell-bridge` `frame-unsaved.ts`) is held:
 *
 *   a link, Back or Forward   waits for a save on its way, then goes on by
 *                             itself; asked first when the save does not come
 *   closing, reloading        the browser's own question
 *
 *   an app opened from ⌘K,    as a link (`leave-holds.ts`)
 *   Read or Source, a
 *   version, a waiting
 *   change, Regenerate
 *
 * Back and Forward are held where the browser has the Navigation API. Another
 * page the console opens by code (the router) is not held.
 */

import { useEffect, useRef, useState } from "react";
import {
  parseFrameUnsaved,
  type CellBridgeTarget,
} from "@synap-core/types/cell-bridge";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import { frameT } from "./frame-copy";
import { addLeaveHold } from "./leave-holds";

/** A save takes a moment; past this the person is asked. */
export const LEAVE_WAIT_MS = 3_000;

interface TraverseEvent extends Event {
  navigationType: string;
  destination: { key: string };
}
type Navigation = EventTarget & { traverseTo: (key: string) => unknown };

/** The link a click leaves the page by, or null (a new tab, a place on it). */
function leavingLink(e: MouseEvent): HTMLAnchorElement | null {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
    return null;
  const a = (e.target as Element | null)?.closest?.("a[href]");
  if (!(a instanceof HTMLAnchorElement)) return null;
  if ((a.target && a.target !== "_self") || a.hasAttribute("download"))
    return null;
  const here = window.location;
  return a.origin === here.origin &&
    a.pathname === here.pathname &&
    a.search === here.search
    ? null
    : a;
}

export function FrameUnsavedGuard({
  frame,
}: {
  frame: () => CellBridgeTarget | null;
}) {
  const [asking, setAsking] = useState(false);
  const frameOf = useRef(frame);
  frameOf.current = frame;
  /** Where the held person was going. */
  const going = useRef<(() => void) | null>(null);
  const onLeave = useRef<() => void>(() => {});

  useEffect(() => {
    let state: ReturnType<typeof parseFrameUnsaved> = "saved";
    let passing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const go = () => {
      const to = going.current;
      going.current = null;
      clearTimeout(timer);
      setAsking(false);
      if (!to) return;
      passing = true;
      to();
      // A Back that was let through arrives a moment later.
      setTimeout(() => {
        passing = false;
      }, 500);
    };
    onLeave.current = go;
    const hold = (to: () => void) => {
      going.current = to;
      clearTimeout(timer);
      if (state === "stuck") setAsking(true);
      else timer = setTimeout(() => setAsking(true), LEAVE_WAIT_MS);
    };

    const onMessage = (e: MessageEvent) => {
      const said = parseFrameUnsaved(e.data);
      const target = frameOf.current();
      if (!said || !target || e.source !== (target as unknown)) return;
      if (e.origin !== "null") return;
      state = said;
      if (!going.current) return;
      if (state === "saved") go();
      else if (state === "stuck") setAsking(true);
    };
    const onClick = (e: MouseEvent) => {
      if (state === "saved" || passing) return;
      const a = leavingLink(e);
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      hold(() => (a.isConnected ? a.click() : window.location.assign(a.href)));
    };
    const onClose = (e: BeforeUnloadEvent) => {
      if (state === "saved" || passing) return;
      e.preventDefault();
      e.returnValue = "";
    };
    const navigation = (window as { navigation?: Navigation }).navigation;
    const onTraverse = (event: Event) => {
      const e = event as TraverseEvent;
      if (state === "saved" || passing) return;
      if (e.navigationType !== "traverse" || !e.cancelable) return;
      const { key } = e.destination;
      e.preventDefault();
      hold(() => navigation!.traverseTo(key));
    };

    const letGo = addLeaveHold((to) => {
      if (state === "saved" || passing) return false;
      hold(to);
      return true;
    });
    window.addEventListener("message", onMessage);
    window.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onClose);
    navigation?.addEventListener("navigate", onTraverse);
    return () => {
      clearTimeout(timer);
      letGo();
      window.removeEventListener("message", onMessage);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onClose);
      navigation?.removeEventListener("navigate", onTraverse);
    };
  }, []);

  const t = frameT();
  return (
    <ConfirmModal
      isOpen={asking}
      onClose={() => {
        going.current = null;
        setAsking(false);
      }}
      onConfirm={() => onLeave.current()}
      title={t("unsaved.title")}
      consequence={t("unsaved.line")}
      confirmLabel={t("unsaved.leave")}
      confirmColor="warning"
      cancelLabel={t("unsaved.stay")}
    />
  );
}
