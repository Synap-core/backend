"use client";

/**
 * The large preview of a made page, beside the list of its places (its slides,
 * or its sections): a press shows one, and the list follows the reader's own
 * scroll. The list is what the renderer says it draws (`pageOutline`).
 *
 * The frame is sandboxed with no same origin, so the console can neither read
 * nor scroll it. As for a frame's height (`fit-height`), the console writes a
 * small script of its own into the page; it knows only the ids it was given:
 *
 *   host → frame   `synap:preview:show`   { id }
 *   frame → host   `synap:preview:at`     { id, first }
 *   frame → host   `synap:preview:leave`  Esc, which a frame keeps to itself
 *
 * It widens neither the sandbox nor the policy, and it is in the preview only,
 * never in the page the pod stores.
 */

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { PAGE_TOP, type PagePlace } from "@synap-core/markdown-core/made-page";
import { radioKeyTarget } from "../../../(admin)/components/segmented-choice";
import { insertAfterDoctype } from "./widget-compat";

const SHOW = "synap:preview:show";
const AT = "synap:preview:at";
const LEAVE = "synap:preview:leave";

/** The in-frame half. `IDS` is written in by `withPlaces`. */
const PLACES_SCRIPT = `(function(){
  "use strict";
  var host = window.parent, last = null, quiet = false, blocks = null;
  function block(id) {
    if (!blocks) {
      blocks = {};
      var all = document.querySelectorAll("[data-block-id]");
      for (var i = 0; i < all.length; i++) blocks[all[i].getAttribute("data-block-id")] = all[i];
    }
    return blocks[id] || null;
  }
  // The place that starts nearest above a line a third down the page: by where
  // it is DRAWN, since a template may stand sections side by side (the first
  // of a row is the leftmost). At the very top, the first; at the very end,
  // the last, however short.
  function at() {
    var y = window.scrollY || 0, height = window.innerHeight || 0;
    if (y <= 0) return IDS[0];
    var end = y + height >= document.documentElement.scrollHeight - 2;
    var line = end ? Infinity : height / 3, found = IDS[0], best = null;
    for (var i = 0; i < IDS.length; i++) {
      var el = block(IDS[i]), r = el && el.getBoundingClientRect();
      if (!r || r.top > line) continue;
      if (!best || r.top > best.top + 4 || (Math.abs(r.top - best.top) <= 4 && r.left < best.left)) {
        best = r;
        found = IDS[i];
      }
    }
    return found;
  }
  function tell() {
    var id = at(), first = last === null;
    if (id === last) return;
    last = id;
    host.postMessage({ type: "${AT}", id: id, first: first }, "*");
  }
  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (event.source !== host || !msg || msg.type !== "${SHOW}" || IDS.indexOf(msg.id) < 0) return;
    // Its own scroll is not the reader's: a short last section cannot reach
    // the top, and must not hand its mark back to the one above.
    last = msg.id;
    quiet = true;
    setTimeout(function () { quiet = false; }, 200);
    var el = block(msg.id);
    if (el) el.scrollIntoView({ block: "start" }); else window.scrollTo(0, 0);
  });
  window.addEventListener("scroll", function () { if (!quiet) tell(); }, { passive: true });
  window.addEventListener("keydown", function (event) {
    if (event.key === "Escape") host.postMessage({ type: "${LEAVE}" }, "*");
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", tell); else tell();
})();`;

/** The preview's page with the script in front of it. */
export function withPlaces(html: string, places: readonly PagePlace[]): string {
  const ids = JSON.stringify(places.map((p) => p.id));
  return insertAfterDoctype(
    html,
    `<script>${PLACES_SCRIPT.replace("(function(){", `(function(){var IDS=${ids};`)}</script>`
  );
}

export type FrameSaid =
  | { said: "leave" }
  /** `first`: the page was just drawn, and is at its start. */
  | { said: "at"; id: string; first: boolean };

/** What the preview's own frame said; null for any other window or words. */
export function frameSaid(
  event: { source: unknown; origin: string; data: unknown },
  frame: unknown,
  places: readonly PagePlace[]
): FrameSaid | null {
  if (!frame || event.source !== frame || event.origin !== "null") return null;
  const msg = event.data as {
    type?: unknown;
    id?: unknown;
    first?: unknown;
  } | null;
  if (msg?.type === LEAVE) return { said: "leave" };
  const place =
    msg?.type === AT ? places.find((p) => p.id === msg.id) : undefined;
  return place
    ? { said: "at", id: place.id, first: msg?.first === true }
    : null;
}

export function PreviewWithPlaces({
  type,
  places,
  listLabel,
  unnamed,
  onEscape,
  children,
}: {
  type: string;
  places: readonly PagePlace[];
  /** What the list holds: "Slides", "Sections". */
  listLabel: string;
  /** A slide or section whose heading has no words, by its number from 1. */
  unnamed: (n: number) => string;
  /** Esc was pressed inside the frame. */
  onEscape: () => void;
  /** The frame. */
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<string | null>(null);
  // A place the page on screen no longer has: its first.
  const current = places.find((p) => p.id === at)?.id ?? places[0]?.id;
  const frame = () => box.current?.querySelector("iframe")?.contentWindow;
  const show = (id: string) => {
    setAt(id);
    // A sandboxed frame has no origin to name.
    frame()?.postMessage({ type: SHOW, id }, "*");
  };

  const latest = useRef({ places, current, show, onEscape });
  latest.current = { places, current, show, onEscape };
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const now = latest.current;
      const heard = frameSaid(event, frame(), now.places);
      if (heard?.said === "leave") now.onEscape();
      // Drawn again, by a setting or the theme: it goes back to its place.
      else if (heard?.first && now.current !== undefined) now.show(now.current);
      else if (heard) setAt(heard.id);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  // A long deck's row on screen stays in sight in the list.
  const row = places.findIndex((p) => p.id === current);
  useEffect(() => {
    rows.current[row]?.scrollIntoView?.({ block: "nearest" });
  }, [row]);
  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const next = radioKeyTarget(e.key, index, places.length);
    if (next === null) return;
    e.preventDefault();
    show(places[next]!.id);
    rows.current[next]?.focus();
  };
  return (
    <div className="flex min-h-0 w-full flex-1">
      {/* One place is no list. Too narrow for it, a phone scrolls the page. */}
      {places.length > 1 && (
        <div
          role="listbox"
          aria-label={listLabel}
          className="flex w-52 shrink-0 flex-col gap-1 overflow-y-auto p-3 max-lg:hidden"
        >
          {places.map((place, i) => {
            const chosen = place.id === current;
            // A page's first place is its top; its sections count from there.
            const label =
              place.title || unnamed(places[0]!.id === PAGE_TOP ? i : i + 1);
            return (
              <button
                key={place.id}
                ref={(el) => {
                  rows.current[i] = el;
                }}
                type="button"
                role="option"
                aria-selected={chosen}
                tabIndex={chosen ? 0 : -1}
                title={label}
                onClick={() => show(place.id)}
                onKeyDown={(e) => onKeyDown(e, i)}
                className={`type-caption flex shrink-0 gap-2 rounded-lg px-2 py-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${chosen ? "bg-primary/10 text-foreground" : "text-foreground/65 hover:bg-foreground/[0.04]"}`}
              >
                {type === "slides" && (
                  <span aria-hidden className="shrink-0 tabular-nums">
                    {i + 1}
                  </span>
                )}
                <span className="min-w-0 truncate">{label}</span>
              </button>
            );
          })}
        </div>
      )}
      {/* The page lies on a ground of its own: it may wear the console's colour. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-foreground/[0.06] p-4 max-sm:p-2">
        <div
          ref={box}
          tabIndex={-1}
          data-made-page-preview={type}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl outline-none ring-1 ring-foreground/10"
        >
          {children}
        </div>
      </div>
    </div>
  );
}
