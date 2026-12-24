// @vitest-environment jsdom
/**
 * A menu's act runs once the menu is gone, with the focus back on what opened
 * it. In a browser a dialog opened any earlier loses the focus to the leaving
 * menu (seen on a goal's page, 24 Dec 2026: Esc did nothing); jsdom does not
 * show that, so the rule is pinned here.
 */
import { afterEach, expect, it, vi } from "vitest";
import { afterMenu } from "./after-menu";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterEach(() => document.body.replaceChildren());

const page = () => {
  const more = document.createElement("button");
  const menu = document.createElement("ul");
  menu.setAttribute("role", "menu");
  document.body.append(more, menu);
  return { more, menu };
};

it("waits for the menu to leave, gives the focus back, then acts", async () => {
  const { more, menu } = page();
  const focused: Array<Element | null> = [];
  const act = vi.fn(() => focused.push(document.activeElement));
  afterMenu(more, act);
  await wait(120);
  expect(act).not.toHaveBeenCalled();
  menu.remove();
  await wait(60);
  expect(act).toHaveBeenCalledTimes(1);
  expect(focused).toEqual([more]);
});

it("a menu that never leaves does not swallow the act", async () => {
  const { more } = page();
  const act = vi.fn();
  afterMenu(more, act);
  await vi.waitFor(() => expect(act).toHaveBeenCalledTimes(1), {
    timeout: 3000,
  });
});
