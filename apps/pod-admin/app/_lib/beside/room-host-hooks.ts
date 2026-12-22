"use client";

/** What the beside host mounts (`room-arrival-model.ts` decides). */

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import type { BesideDoor } from "./beside-host";
import {
  rememberLastPage,
  roomOfClick,
  sessionStore,
  type ClickedLink,
} from "./room-arrival-model";

/** B: a plain click on a room link opens it beside, from any link. */
export function useRoomLinksOpenBeside(door: BesideDoor): void {
  const doorRef = useRef(door);
  useEffect(() => {
    doorRef.current = door;
  }, [door]);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const el = event.target instanceof Element ? event.target : null;
      const a = el?.closest("a[href]") ?? null;
      const link: ClickedLink | null = a
        ? {
            href: a.getAttribute("href"),
            target: a.getAttribute("target"),
            download: a.hasAttribute("download"),
            asPage: a.hasAttribute("data-open-as-page"),
          }
        : null;
      const id = roomOfClick(event, link, window.location.origin);
      if (id && doorRef.current.open("channel", id)) event.preventDefault();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
}

/** Records the last console page that was not a room, as the person moves. */
export function useRecordLastPage(): void {
  const pathname = usePathname();
  useEffect(() => {
    const { pathname: path, search, hash } = window.location;
    rememberLastPage(sessionStore(), `${path}${search}${hash}`);
  }, [pathname]);
}
