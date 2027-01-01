// @vitest-environment jsdom
/**
 * Where a click on a service door lands: the person's usual browser when
 * Synap's desktop app offers `site.open`, the app's words when it refuses, and
 * an ordinary link everywhere else.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});

import { ServiceDoors } from "./service-doors";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const HREF = "https://open.spotify.com/track/1";
type Bridge = { synapDesktop?: unknown };

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  delete (window as Bridge).synapDesktop;
});

/** The app, listing `acts`; `answer` is what `site.open` says. */
function app(acts: string[], answer: { result?: null; error?: string }) {
  const call = vi.fn(async (name: string, _input?: unknown) =>
    name === "app.about" ? { result: { acts } } : answer
  );
  (window as Bridge).synapDesktop = { call, on: () => () => {} };
  return call;
}

/** Mounts one door and clicks it. `followed`: the link was left to the browser. */
async function click(init: MouseEventInit = {}, url = HREF) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <ServiceDoors links={[{ provider: "spotify", externalId: "1", url }]} />
    )
  );
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  let followed = false;
  await act(async () => {
    followed = host.querySelector("a")!.dispatchEvent(event);
  });
  return { followed, host };
}

describe("a click on a service door", () => {
  it("asks the app to open that address, and leaves the link alone", async () => {
    const call = app(["site.open"], { result: null });
    const { followed, host } = await click();
    expect(call).toHaveBeenCalledWith("site.open", { url: HREF });
    expect(followed).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("says the app's words when it could not", async () => {
    app(["site.open"], { error: "The site did not open." });
    const { host } = await click();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "The site did not open."
    );
  });

  it("stays a plain link in a browser", async () => {
    expect((await click()).followed).toBe(true);
  });

  it("stays a plain link in an app that does not list the act", async () => {
    const call = app([], { result: null });
    expect((await click()).followed).toBe(true);
    expect(call).not.toHaveBeenCalledWith("site.open", expect.anything());
  });

  it("stays a plain link on a modified click and for an http address", async () => {
    const call = app(["site.open"], { result: null });
    expect((await click({ metaKey: true })).followed).toBe(true);
    act(() => root!.unmount());
    expect((await click({}, "http://devbox:3006/things/7")).followed).toBe(
      true
    );
    expect(call).not.toHaveBeenCalledWith("site.open", expect.anything());
  });
});
