"use client";

/**
 * A: the room's full page goes back beside the page it came from
 * (`room-arrival-model.ts` decides).
 */

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { SM_UP } from "../../../lib/use-media-query";
import { navHref } from "../../../lib/console-nav";
import { useReceiverIdentity } from "../receiver-shell";
import { useBeside } from "./beside-host";
import { readBesideOn } from "./beside-model";
import {
  consumeFullScreen,
  roomArrivalHref,
  sessionStore,
} from "./room-arrival-model";

/**
 * Mounted by the room's full page. Replaces the address (Back does not
 * loop) once, when it should. The switch is read from its storage, not from
 * the host's state (that one is on until the host has read the storage).
 */
export function useRoomArrivesBeside(id: string, active: boolean): void {
  const beside = useBeside();
  const router = useRouter();
  const { identity, canGoHome } = useReceiverIdentity();
  const done = useRef(false);
  useEffect(() => {
    if (!active || done.current) return;
    done.current = true;
    // No host, or a reader with no console page to stay beside: the page.
    if (!beside || canGoHome !== true) {
      consumeFullScreen(sessionStore(), "channel", id);
      return;
    }
    let wide = false;
    try {
      wide = window.matchMedia(SM_UP).matches;
    } catch {
      wide = false;
    }
    let on = true;
    try {
      on = readBesideOn(window.localStorage, identity);
    } catch {
      on = true;
    }
    const href = roomArrivalHref({
      storage: sessionStore(),
      id,
      on,
      wide,
      home: navHref("home"),
    });
    if (href) router.replace(href);
  }, [active, id, beside, canGoHome, identity, router]);
}
