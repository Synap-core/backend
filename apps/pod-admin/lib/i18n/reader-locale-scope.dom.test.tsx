// @vitest-environment jsdom
/**
 * `<html lang>` on the invite: a stranger's page speaks the browser's
 * language, so the document says so too. The console's provider writes "en"
 * for a stranger (its effect runs AFTER the nested scope's), so a row that
 * mounts both fails if the scope does not hold the attribute. Stubbed: the
 * tRPC `users.me` read (no session: no data). Not seen: a real browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../trpc", () => ({
  trpc: {
    users: { me: { useQuery: () => ({ data: undefined, isError: true }) } },
  },
}));

import { ConsoleLocaleProvider, ReaderLocaleScope } from "./locale-provider";

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  document.documentElement.lang = "";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("<html lang> under the console's provider", () => {
  it("a French reader on the invite: lang is fr, not the console's en", async () => {
    await act(async () => {
      root.render(
        createElement(ConsoleLocaleProvider, {
          children: createElement(ReaderLocaleScope, {
            readerLocale: "fr",
            children: "x",
          }),
        })
      );
    });
    expect(document.documentElement.lang).toBe("fr");
  });

  it("every other page: the console's own write, unchanged", async () => {
    await act(async () => {
      root.render(createElement(ConsoleLocaleProvider, { children: "x" }));
    });
    expect(document.documentElement.lang).toBe("en");
  });
});
