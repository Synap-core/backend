/**
 * The look handed to the pod's picture renderer (`lib/frame-look.ts`), from the
 * real token file, fonts and the shipped Menteo theme:
 *  - every token a frame receives is there, in each mode's own value (rules out
 *    "the picture is drawn in one mode" and "a block of the file was skipped");
 *  - the console theme wins over Synap's value, as in a frame;
 *  - every family the pod ships is a `data:` face (the page's policy loads
 *    nothing else).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FRAME_TOKEN_NAMES } from "@synap-core/types/cell-bridge";

const pod = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./pod-trpc", () => ({ callPodQueryAnonymous: pod.query }));

import { frameLook } from "./frame-look";
import { bundledThemes, resetThemeSourceForTests } from "./theme-source";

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
    theme(bundledThemes().find((t) => t.id === "menteo")!.css);
    const { light } = await frameLook();
    expect(light.split("\n")[1]).toContain("--synap-background:#f3f0e9");
    expect(light).not.toContain("--heroui-");
  });

  it("carries the console's faces as data, under the names the tokens ask for", async () => {
    const { dark, fonts } = await frameLook();
    expect(valueOf(dark, "font-body")).toContain('"Geist"');
    expect(valueOf(dark, "font-heading")).toContain('"Fraunces"');
    for (const family of ["Geist", "Fraunces", "JetBrains Mono"]) {
      expect(fonts).toContain(`font-family:"${family}"`);
    }
    expect(fonts).not.toMatch(/url\((?!data:)/);
  });
});
