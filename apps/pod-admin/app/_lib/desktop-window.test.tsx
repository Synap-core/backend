/**
 * A page in a window of the desktop app leaves the console's bars out, and a
 * page that asks for a decision never loses the line saying which pod asks.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isDesktopWindow } from "../../lib/desktop-window";
import { OpenCard } from "../open/open-shell";
import { DesktopWindowProvider } from "./desktop-window";
import { ReceiverIdentityProvider, ReceiverShell } from "./receiver-shell";

const APP = resolve(__dirname, "..");

describe("isDesktopWindow", () => {
  it("knows the desktop app by its own name only", () => {
    const chrome = "Mozilla/5.0 (Macintosh) Chrome/146.0 Safari/537.36";
    expect(isDesktopWindow(`${chrome} SynapDesktop/1.0.0`)).toBe(true);
    for (const other of [
      chrome,
      `${chrome} NotSynapDesktop/1`,
      "",
      null,
      undefined,
    ])
      expect(isDesktopWindow(other)).toBe(false);
  });
});

describe("an object page in a desktop window", () => {
  const draw = (desktop: boolean) =>
    renderToStaticMarkup(
      <DesktopWindowProvider value={desktop}>
        <ReceiverIdentityProvider podHost="pod.test" identity="ada@pod.test">
          <OpenCard>The object</OpenCard>
        </ReceiverIdentityProvider>
      </DesktopWindowProvider>
    );

  it("draws the object alone; a browser keeps the line above it", () => {
    expect(draw(false)).toContain("ada@pod.test");
    expect(draw(true)).toContain("The object");
    expect(draw(true)).not.toContain("ada@pod.test");
  });

  it("a page that asks for a decision keeps the line, in the same window", () => {
    const html = renderToStaticMarkup(
      <DesktopWindowProvider value>
        <ReceiverShell podHost="pod.test" identity="ada@pod.test">
          Approve?
        </ReceiverShell>
      </DesktopWindowProvider>
    );
    expect(html).toContain("ada@pod.test");
  });

  it("only the object page's frame may ask for the card alone", () => {
    const users = readdirSync(APP, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
      .filter((f) => /cardOnly=/.test(readFileSync(join(APP, f), "utf8")));
    expect(users).toEqual([join("open", "open-shell.tsx")]);
  });
});
