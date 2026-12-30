"use client";

/**
 * Side panel first (founder, 16 Dec 2026, the channel wave, plan b70cb81c):
 * a door that opens an object which reads beside a page (a conversation)
 * asks the beside door FIRST (`useBeside().open`), and opens the object's
 * page only when it answers false (the person switched it off, a window
 * under 640 px, no beside host on this page). From 640 to 1024 px the panel
 * lies over the page (founder, 18 Dec 2026: side panel by default, always).
 *
 * A door stays a real link to the page (`href`): a copied link, a middle
 * click, ⌘/Ctrl-click or Shift-click open the page as any link does; only a
 * plain click goes beside (`opensBesideOnClick`).
 */

import {
  useEffect,
  useRef,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { handOver } from "../open-door";
import { useBeside } from "./beside-host";
import { opensBesideOnClick, roomOfPath, type DoorClick } from "./beside-model";
import { markFullScreen, sessionStore } from "./room-arrival-model";

export { opensBesideOnClick, type DoorClick } from "./beside-model";

/**
 * The act behind a button-shaped door: beside first, else the page at
 * `href`. Outside a beside host it is the page.
 */
export function useOpenBesideFirst(): (
  kind: string,
  id: string,
  href: string
) => void {
  const beside = useBeside();
  const router = useRouter();
  return (kind, id, href) => {
    if (beside?.open(kind, id) || handOver(href)) return;
    router.push(href);
  };
}

/**
 * The act behind a door known only by its address (a search result, where a
 * route lands): a room's page opens beside first, without visiting it; any
 * other page is gone to. A modified click asks for the room's page itself.
 */
export function useOpenHref(): (href: string, click?: DoorClick) => void {
  const openBesideFirst = useOpenBesideFirst();
  const router = useRouter();
  return (href, click) => {
    const room = roomOfPath(href);
    if (room && (!click || opensBesideOnClick(click))) {
      openBesideFirst(room.kind, room.id, href);
      return;
    }
    if (handOver(href)) return;
    if (room) markFullScreen(sessionStore(), room.kind, room.id);
    router.push(href);
  };
}

/**
 * A page that was ASKED to show an object beside it on arrival (a session
 * page reached by a door with `view: "room"`, finding fe236a17): opens it
 * once, when its id is known, beside first; where nothing opens beside (the
 * person switched it off, a narrow window) the object's page REPLACES this
 * one, so Back leads where the door was, never into a loop. Nothing happens
 * when it was not asked or the id is still unknown.
 */
export function useOpenBesideOnArrival(
  asked: boolean,
  kind: string,
  id: string | null,
  href: string | null
): void {
  const beside = useBeside();
  const router = useRouter();
  const done = useRef(false);
  useEffect(() => {
    if (!asked || done.current || !id || !href) return;
    done.current = true;
    if (beside?.open(kind, id)) return;
    router.replace(href);
  }, [asked, kind, id, href, beside, router]);
}

/**
 * A link to an object's page that opens it beside the page on a plain click
 * (`useBeside().open`), and follows the link when the panel does not open.
 */
export function BesideFirstLink({
  kind,
  id,
  href,
  onNavigate,
  children,
  ...anchor
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick"> & {
  kind: string;
  id: string;
  /** The object's page: where the link leads when it does not open beside. */
  href: string;
  /** Called on every click, beside or not (a nav closing its drawer). */
  onNavigate?: () => void;
  children: ReactNode;
}) {
  const beside = useBeside();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onNavigate?.();
    if (!opensBesideOnClick(event)) return;
    if (beside?.open(kind, id)) event.preventDefault();
  };
  return (
    <Link href={href} onClick={onClick} {...anchor}>
      {children}
    </Link>
  );
}

/**
 * A link to an object's console page where what it opens is known only at
 * run time (a chip in prose, a made object, a connection, a hand-back, a
 * next step): a room's page (`roomOfPath`, a conversation) opens beside
 * first (`BesideFirstLink`); any other page is a plain link, as before.
 */
export function ObjectPageLink({
  href,
  children,
  ...anchor
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick"> & {
  /** The object's page (`objectPage`, `openIn`). */
  href: string;
  children: ReactNode;
}) {
  const room = roomOfPath(href);
  if (room) {
    return (
      <BesideFirstLink kind={room.kind} id={room.id} href={href} {...anchor}>
        {children}
      </BesideFirstLink>
    );
  }
  return (
    <Link href={href} {...anchor}>
      {children}
    </Link>
  );
}
