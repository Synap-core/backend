/**
 * The look handed to the pod's picture renderer (`lib/frame-look.ts`), from the
 * real token file and a real theme file (Menteo, as pods stored it):
 *  - every token a frame receives is there, in each mode's own value (rules out
 *    "the picture is drawn in one mode" and "a block of the file was skipped");
 *  - the console theme wins over Synap's value, as in a frame;
 *  - no face is shipped: the font tokens are system stacks, and `fonts` is
 *    never empty (the page-preview job refuses a look without it).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FRAME_TOKEN_NAMES } from "@synap-core/types/cell-bridge";

const pod = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./pod-trpc", () => ({ callPodQueryAnonymous: pod.query }));

import { frameLook } from "./frame-look";
import { resetThemeSourceForTests } from "./theme-source";

/** The value a root ends up with: the last declaration written. */
const valueOf = (css: string, name: string) =>
  [...css.matchAll(new RegExp(`--synap-${name}:([^;}]+)`, "g"))].at(-1)?.[1];

const theme = (css: string | null) =>
  pod.query.mockResolvedValue({ ok: true, data: { css, updatedAt: null } });

beforeEach(() => {
  resetThemeSourceForTests();
  delete process.env.POD_ADMIN_THEME_FILE;
  theme(null);
});

describe("frameLook", () => {
  it("declares every token a frame receives, in each mode's value", async () => {
    const { dark, light } = await frameLook();
    for (const css of [dark, light]) {
      const missing = FRAME_TOKEN_NAMES.filter((n) => !valueOf(css, n));
      expect(missing).toEqual([]);
    }
    expect(valueOf(dark, "background")).not.toBe(valueOf(light, "background"));
  });

  it("wears the console theme over Synap's tokens", async () => {
    theme(
      readFileSync(
        join(process.cwd(), "lib/__fixtures__/menteo-v2.theme.css"),
        "utf8"
      )
    );
    const { light } = await frameLook();
    expect(light.split("\n")[1]).toContain("--synap-background:#f3f0e9");
    expect(light).not.toContain("--heroui-");
  });

  it("ships no face: the font tokens are system stacks, and fonts is still given", async () => {
    const { dark, fonts } = await frameLook();
    expect(valueOf(dark, "font-body")).toContain("-apple-system");
    expect(valueOf(dark, "font-heading")).toContain("ui-rounded");
    expect(fonts.trim()).not.toBe("");
    expect(fonts).not.toContain("@font-face");
    expect(fonts).not.toMatch(/url\(/);
  });
});
