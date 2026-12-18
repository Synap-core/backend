import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pod = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./pod-trpc", () => ({ callPodQuery: pod.query }));

import {
  POD_THEME_TTL_MS,
  bundledThemes,
  checkThemeText,
  forgetPodTheme,
  resetThemeSourceForTests,
  themeStylesheet,
} from "./theme-source";

const GOOD = ":root { --pa-radius-large: 20px; }";
const stored = (
  css: string | null,
  updatedAt: string | null = "2026-12-16T10:00:00.000Z"
) => ({
  ok: true as const,
  data: { css, updatedAt },
});

beforeEach(() => {
  resetThemeSourceForTests();
  pod.query.mockReset();
  delete process.env.POD_ADMIN_THEME_FILE;
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the pod's theme", () => {
  it("is compiled and served on the first read, with nobody signed in", async () => {
    pod.query.mockResolvedValue(stored(GOOD));
    const css = await themeStylesheet();
    expect(css).toContain("--heroui-radius-large: 20px;");
    // No cookie: the sign-in page is themed too.
    expect(pod.query).toHaveBeenCalledWith(
      "consoleTheme.get",
      undefined,
      expect.any(Headers)
    );
    expect([...(pod.query.mock.calls[0][2] as Headers).keys()]).toEqual([]);
  });

  it("is reused inside the TTL and read again after it", async () => {
    pod.query.mockResolvedValue(stored(GOOD));
    await themeStylesheet();
    await themeStylesheet();
    expect(pod.query).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(POD_THEME_TTL_MS + 1);
    await themeStylesheet();
    expect(pod.query).toHaveBeenCalledTimes(2);
  });

  it("is a theme with no file when the pod holds none", async () => {
    pod.query.mockResolvedValue(stored(null, null));
    expect(await themeStylesheet()).toBeNull();
  });

  it("is ignored, with the reasons logged, when it does not compile", async () => {
    pod.query.mockResolvedValue(stored("body { color: red; }"));
    expect(await themeStylesheet()).toBeNull();
    expect(
      String((console.warn as ReturnType<typeof vi.fn>).mock.calls[0][0])
    ).toContain("selector");
  });

  it("an older pod (no such procedure) or an unreachable one leaves the default look", async () => {
    pod.query.mockResolvedValue({
      ok: false,
      status: 404,
      message: "no procedure",
    });
    expect(await themeStylesheet()).toBeNull();
  });

  it("keeps the last good theme when the pod stops answering", async () => {
    pod.query.mockResolvedValueOnce(stored(GOOD));
    const first = await themeStylesheet();
    vi.advanceTimersByTime(POD_THEME_TTL_MS + 1);
    pod.query.mockResolvedValue({ ok: false, status: 502, message: "down" });
    expect(await themeStylesheet()).toBe(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(await themeStylesheet()).toBe(first);
  });

  it("never holds a page longer than the bound when the pod hangs", async () => {
    pod.query.mockReturnValue(new Promise(() => {}));
    const read = themeStylesheet();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await read).toBeNull();
  });

  it("forgetPodTheme makes the next read fresh (after Settings saves)", async () => {
    pod.query.mockResolvedValueOnce(stored(GOOD));
    await themeStylesheet();
    forgetPodTheme();
    pod.query.mockResolvedValue(
      stored(":root { --pa-radius-large: 30px; }", "2026-12-16T11:00:00.000Z")
    );
    expect(await themeStylesheet()).toContain("--heroui-radius-large: 30px;");
  });
});

describe("the host file", () => {
  it("wins over the pod's theme", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pa-theme-"));
    const file = join(dir, "host.theme.css");
    writeFileSync(file, ":root { --pa-radius-large: 11px; }");
    process.env.POD_ADMIN_THEME_FILE = file;
    pod.query.mockResolvedValue(stored(GOOD));
    expect(await themeStylesheet()).toContain("--heroui-radius-large: 11px;");
    expect(pod.query).not.toHaveBeenCalled();
  });

  it("falls through to the pod's theme when it is broken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pa-theme-"));
    const file = join(dir, "broken.theme.css");
    writeFileSync(file, "nonsense");
    process.env.POD_ADMIN_THEME_FILE = file;
    pod.query.mockResolvedValue(stored(GOOD));
    expect(await themeStylesheet()).toContain("--heroui-radius-large: 20px;");
  });
});

describe("what ships with the console", () => {
  it("every bundled theme compiles", () => {
    const themes = bundledThemes();
    expect(themes.map((t) => t.id)).toEqual(
      expect.arrayContaining(["menteo", "starter"])
    );
    for (const theme of themes) {
      const result = checkThemeText(theme.css);
      expect(
        result.ok,
        `${theme.id}: ${!result.ok && result.errors.join("; ")}`
      ).toBe(true);
    }
  });
});
