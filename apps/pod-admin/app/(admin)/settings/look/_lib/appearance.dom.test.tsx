// @vitest-environment jsdom
/**
 * The theme file is behind "Edit the theme file": hidden at rest, open by
 * itself on an unsaved edit or an error.
 */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {} }),
}));

import { AppearanceSetting } from "./appearance";
import { en } from "./copy";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const EXAMPLE = { id: "menteo", name: "Menteo", version: 1, css: ":root{}" };

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function draw(errors: string[] = []) {
  vi.stubGlobal("fetch", async () => ({
    ok: true,
    json: async () => ({
      ok: true,
      supported: true,
      css: null,
      updatedAt: null,
      errors,
      examples: [EXAMPLE],
    }),
  }));
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(AppearanceSetting));
  });
  await settle();
}

const editor = () => document.querySelector("textarea");
const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (b) => b.textContent?.trim() === name
  );

describe("the theme file disclosure", () => {
  it("at rest shows the examples and hides the file", async () => {
    await draw();
    expect(
      button(en["examples.use"].replace("{name}", "Menteo"))
    ).toBeDefined();
    expect(button(en.edit)).toBeDefined();
    expect(editor()).toBeNull();
    expect(button(en.apply)).toBeUndefined();
  });

  it("opens by itself on an unsaved edit", async () => {
    await draw();
    await act(async () =>
      button(en["examples.use"].replace("{name}", "Menteo"))!.click()
    );
    await settle();
    expect(editor()?.value).toBe(EXAMPLE.css);
    expect(button(en.apply)).toBeDefined();
  });

  it("opens by itself on an error", async () => {
    await draw(["Unknown token"]);
    expect(editor()).not.toBeNull();
  });
});
