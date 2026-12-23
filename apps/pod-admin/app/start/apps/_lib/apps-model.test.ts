/**
 * `/start/apps`' list cap. Each row rules out a wrong outcome: an app lost
 * behind a cap that says nothing, a "Show all" on a list that fits, a count
 * that disagrees with what is hidden.
 */
import { describe, expect, it } from "vitest";
import { APP_ROW_CAP, visibleApps } from "./apps-model";

const apps = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("visibleApps", () => {
  it("a list that fits shows whole, nothing hidden", () => {
    expect(visibleApps(apps(APP_ROW_CAP), false)).toEqual({
      shown: apps(APP_ROW_CAP),
      hidden: 0,
    });
    expect(visibleApps([], false)).toEqual({ shown: [], hidden: 0 });
  });

  it("a longer list is cut at the cap and says how many wait", () => {
    const out = visibleApps(apps(APP_ROW_CAP + 3), false);
    expect(out.shown).toHaveLength(APP_ROW_CAP);
    expect(out.hidden).toBe(3);
  });

  it("Show all shows every app", () => {
    expect(visibleApps(apps(APP_ROW_CAP + 3), true)).toEqual({
      shown: apps(APP_ROW_CAP + 3),
      hidden: 0,
    });
  });
});
