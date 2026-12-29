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
 *   host → frame   `synap:preview:show`  { id }
 *   frame → host   `synap:preview:at`    { id }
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
  type RefObject,
} from "react";
import { PAGE_TOP, type PagePlace } from "@synap-core/markdown-core/made-page";
import { radioKeyTarget } from "../../../(admin)/components/segmented-choice";
import { insertAfterDoctype } from "./widget-compat";

const SHOW = "synap:preview:show";
const AT = "synap:preview:at";

/** The in-frame half. `IDS` is written in by `withPlaces`. */
const PLACES_SCRIPT = `(function(){
  "use strict";
  var host = window.parent, last = null, quiet = false;
  function find(id) {
    var all = document.querySelectorAll("[data-block-id]");
    for (var i = 0; i < all.length; i++) if (all[i].getAttribute("data-block-id") === id) return all[i];
    return null;
  }
  function at() {
    var found = IDS[0], line = (window.innerHeight || 0) / 3;
    for (var i = 0; i < IDS.length; i++) {
      var el = find(IDS[i]);
      if (el && el.getBoundingClientRect().top <= line) found = IDS[i];
    }
    return found;
  }
  function tell() {
    var id = at();
    if (id === last) return;
    last = id;
    host.postMessage({ type: "${AT}", id: id }, "*");
  }
  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (event.source !== host || !msg || msg.type !== "${SHOW}" || IDS.indexOf(msg.id) < 0) return;
    // Its own scroll is not the reader's: a short last section cannot reach
    // the top, and must not hand its mark back to the one above.
    last = msg.id;
    quiet = true;
    setTimeout(function () { quiet = false; }, 200);
    var el = find(msg.id);
    if (el) el.scrollIntoView({ block: "start" }); else window.scrollTo(0, 0);
  });
  window.addEventListener("scroll", function () { if (!quiet) tell(); }, { passive: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", tell); else tell();
})();`;

/** The preview's page with the script in front of it. */
export function withPlaces(html: string, places: readonly PagePlace[]): string {
  if (places.length === 0) return html;
  const ids = JSON.stringify(places.map((p) => p.id));
  return insertAfterDoctype(
    html,
    `<script>${PLACES_SCRIPT.replace("(function(){", `(function(){var IDS=${ids};`)}</script>`
  );
}

/** The place a frame says it is at; null for anything but one of `places`. */
export function placeSaid(
  event: { source: unknown; origin: string; data: unknown },
  frame: unknown,
  places: readonly PagePlace[]
): string | null {
  if (!frame || event.source !== frame || event.origin !== "null") return null;
  const msg = event.data as { type?: unknown; id?: unknown } | null;
  if (msg?.type !== AT) return null;
  return places.find((p) => p.id === msg.id)?.id ?? null;
}

/**
 * A click in the large preview gives its frame the focus, and a frame keeps
 * every key: Esc would no longer leave the full page. So a click's focus comes
 * back to the box around it. Tab still goes in, to scroll with the keyboard.
 */
function useClickKeepsFocusOut(box: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let tabbed = false;
    const onKey = (e: globalThis.KeyboardEvent) => {
      tabbed = e.key === "Tab";
    };
    const onPointer = () => {
      tabbed = false;
    };
    const onBlur = () => {
      const at = document.activeElement;
      if (tabbed || at?.tagName !== "IFRAME" || !box.current?.contains(at))
        return;
      // After the browser is done moving it.
      setTimeout(() => box.current?.focus({ preventScroll: true }), 0);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointermove", onPointer, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointermove", onPointer, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [box]);
}

export function PreviewWithPlaces({
  type,
  places,
  listLabel,
  unnamed,
  children,
}: {
  type: string;
  places: readonly PagePlace[];
  /** What the list holds: "Slides", "Sections". */
  listLabel: string;
  /** A place with no heading, by its number from 1. */
  unnamed: (n: number) => string;
  /** The frame. */
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useClickKeepsFocusOut(box);
  const [at, setAt] = useState<string | null>(null);
  // A place the page on screen no longer has: its first.
  const current = places.find((p) => p.id === at)?.id ?? places[0]?.id;
  const frame = () => box.current?.querySelector("iframe")?.contentWindow;
  const show = (id: string) => {
    setAt(id);
    // A sandboxed frame has no origin to name.
    frame()?.postMessage({ type: SHOW, id }, "*");
  };

  const latest = useRef({ places, current, show });
  latest.current = { places, current, show };
  // The page is drawn again with each setting: it goes back to its place.
  const drawn = useRef<unknown>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const said = placeSaid(event, frame(), latest.current.places);
      if (said === null) return;
      const back = latest.current.current;
      const again = drawn.current !== event.source;
      drawn.current = event.source;
      if (again && back !== undefined && back !== said)
        latest.current.show(back);
      else setAt(said);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const rows = useRef<(HTMLButtonElement | null)[]>([]);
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
            const label = place.title || unnamed(i + 1);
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
                {place.id !== PAGE_TOP && type === "slides" && (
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
