/**
 * Renders the REAL body of a pod admin page into jsdom with fixtures (the
 * fake client of `mock-trpc.tsx`) and, only when `SHOTS_OUT` names a folder,
 * writes it there for `scripts/shots.sh` to turn into a PNG. See the readme beside it.
 *
 * With `SHOTS_OUT` unset it still renders and still asserts (the body is not
 * empty, it says what its state says, no read went unanswered), so a normal
 * test run proves the screen and writes no file.
 */
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { installReads, unmockedReads, type Reads } from "./mock-trpc";

export interface ShotSpec {
  /** The screen, as a file-safe word: `views`, `pages`. */
  screen: string;
  /** The state drawn: `default`, `empty`, `failed`. */
  state: string;
  /** Viewport width of the PNG, in px. */
  width: number;
  /** Viewport height of the PNG; 1000 when omitted. */
  height?: number;
  /** The words' language; English when omitted. */
  locale?: "en" | "fr";
  /** What the fake client answers. */
  reads: Reads;
  /** The page body, as pod admin mounts it. */
  element: ReactElement;
  /** Text the state must show: a drawn state that lost its words is red. */
  shows: readonly string[];
}

/**
 * Text as a person reads it, for comparing: HTML entities decoded (React
 * writes an apostrophe as &#x27;), typographic quotes made plain, spaces
 * collapsed. Applied to BOTH the body and the expected words.
 */
function plain(value: string): string {
  const decoder = document.createElement("textarea");
  decoder.innerHTML = value;
  return decoder.value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// jsdom lacks what a browser has: HeroUI observes sizes and asks for media.
function polyfillBrowser(): void {
  const g = globalThis as { ResizeObserver?: unknown };
  g.ResizeObserver ??= NoResize;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= function () {};
}

/** Draws one shot. Returns the body HTML; throws when the shot proves nothing. */
export async function renderShot(spec: ShotSpec): Promise<string> {
  polyfillBrowser();
  setAmbientCatalogLocale(spec.locale ?? "en");
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  installReads(spec.reads);

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(spec.element);
    });
    // Effects that set state after the first paint.
    await act(async () => {
      await Promise.resolve();
    });
    // A state reached by presses comes a few steps later: wait for its words,
    // a bounded number of times. A word that never comes is still red below.
    const drawn = () => plain(host.textContent ?? "");
    for (let i = 0; i < 40; i++) {
      if (spec.shows.every((word) => drawn().includes(plain(word)))) break;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
    const html = host.innerHTML;
    const text = drawn();
    const label = `${spec.screen}/${spec.state}`;

    const missed = unmockedReads();
    if (missed.length > 0) {
      throw new Error(
        `${label}: the page read procedures no fixture answers: ${missed.join(", ")}`
      );
    }
    if (html.trim() === "")
      throw new Error(`${label}: the page rendered nothing`);
    for (const word of spec.shows) {
      if (!text.includes(plain(word))) {
        throw new Error(
          `${label}: the body does not show ${JSON.stringify(word)}`
        );
      }
    }

    const out = process.env.SHOTS_OUT;
    if (out) {
      const name = `${spec.screen}--${spec.state}--${spec.width}`;
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `${name}.body.html`), html);
      writeFileSync(
        join(out, `${name}.meta.json`),
        JSON.stringify({
          name,
          screen: spec.screen,
          state: spec.state,
          width: spec.width,
          height: spec.height ?? 1000,
        })
      );
    }
    return html;
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}
