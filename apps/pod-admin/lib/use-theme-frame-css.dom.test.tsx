// @vitest-environment jsdom
/**
 * A theme change reaches whoever holds an open frame, with no reload: the hook
 * follows the layout's `<style id="pa-theme">` as it appears, changes and goes.
 * What a frame does with the block is the types test (`module-frame.test.ts`).
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { THEME_STYLE_ID } from "./theme-frame";
import { useThemeFrameCss } from "./use-theme-frame-css";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const theme = (radius: string) =>
  `:root:root {\n  --synap-radius-container: ${radius};\n}\n`;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useThemeFrameCss", () => {
  it("hands out the new block when the theme is applied, edited and reset", async () => {
    const seen: string[] = [];
    function Probe() {
      seen.push(useThemeFrameCss());
      return null;
    }
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<Probe />));
    expect(seen.at(-1)).toBe("");

    const style = document.createElement("style");
    style.id = THEME_STYLE_ID;
    style.textContent = theme("14px");
    await act(async () => void document.body.appendChild(style));
    expect(seen.at(-1)).toBe(":root{--synap-radius-container:14px}");

    await act(async () => void (style.textContent = theme("2px")));
    expect(seen.at(-1)).toBe(":root{--synap-radius-container:2px}");

    await act(async () => style.remove());
    expect(seen.at(-1)).toBe("");
    act(() => root.unmount());
  });
});
