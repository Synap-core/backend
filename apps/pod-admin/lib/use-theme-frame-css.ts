"use client";

/**
 * The person's theme layer, live: it changes when the root layout's
 * `<style id="pa-theme">` appears, changes or goes (Apply or Reset in
 * Settings), so a frame host can hand the new block to its open frame.
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import { THEME_STYLE_ID, personThemeFrameCss } from "./theme-frame";

export function watchThemeStyle(changed: () => void): () => void {
  const style = new MutationObserver(changed);
  const watch = () => {
    style.disconnect();
    const element = document.getElementById(THEME_STYLE_ID);
    if (element)
      style.observe(element, {
        childList: true,
        characterData: true,
        subtree: true,
      });
  };
  // The layout writes the style as a child of `<body>`.
  const body = new MutationObserver(() => {
    watch();
    changed();
  });
  body.observe(document.body, { childList: true });
  watch();
  return () => {
    body.disconnect();
    style.disconnect();
  };
}

function watchMode(changed: () => void): () => void {
  const root = new MutationObserver(changed);
  root.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => root.disconnect();
}

/**
 * The mode the document WEARS, for who reads the colours it computes. The
 * theme provider says the new mode first (`useTheme`) and puts it on the
 * document after that render: colours read in between are the old mode's.
 */
export function useWornMode(): "light" | "dark" {
  const [mode, setMode] = useState<"light" | "dark">("light");
  useEffect(() => {
    const read = () =>
      setMode(
        document.documentElement.classList.contains("dark") ? "dark" : "light"
      );
    read();
    return watchMode(read);
  }, []);
  return mode;
}

export function useThemeFrameCss(): string {
  return useSyncExternalStore(
    watchThemeStyle,
    () => personThemeFrameCss(),
    () => ""
  );
}
