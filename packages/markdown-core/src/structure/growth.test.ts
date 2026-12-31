/** The measure the readers of a made page are held to (`../__fixtures__/growth.ts`). */
import { expect, it } from "vitest";
import { GROWTH_TEST_MS, readsOnce } from "../__fixtures__/growth.js";

const words = (n: number) => " ".repeat(n);

it(
  "tells a text read once from one read again at every letter",
  () => {
    let seen = 0;
    const once = (text: string) => {
      for (let i = 0; i < text.length; i += 1) seen += text.charCodeAt(i);
    };
    // What a pattern does that looks for a break after every space.
    const again = (text: string) => {
      for (let i = 0; i < text.length; i += 1)
        for (let j = i; j < text.length; j += 1) seen += text.charCodeAt(j);
    };
    expect(readsOnce(words, once, 40_000_000)).toBe(true);
    expect(readsOnce(words, again, 80_000)).toBe(false);
    expect(seen).toBeGreaterThan(0);
  },
  GROWTH_TEST_MS
);
