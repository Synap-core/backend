/**
 * The door of a block a client opens elsewhere, and an image it names: every
 * reason and every image state has its words in both languages, one act each
 * (none without access), and no two reasons say the same thing.
 */
import { describe, expect, it } from "vitest";
import {
  BLOCK_DOOR_ACT,
  BLOCK_DOOR_REASONS,
  BLOCK_DOOR_WHY_KEY,
  BLOCK_IMAGE_ACT,
  BLOCK_IMAGE_STATES,
  blockDoor,
  blockImage,
} from "./block-door.js";
import { lensBlockCopy } from "./block-copy.js";

describe("the block door", () => {
  it("every reason has its why and its act, in both languages", () => {
    expect(Object.keys(BLOCK_DOOR_WHY_KEY)).toEqual([...BLOCK_DOOR_REASONS]);
    expect(Object.keys(BLOCK_DOOR_ACT)).toEqual([...BLOCK_DOOR_REASONS]);
    for (const reason of BLOCK_DOOR_REASONS) {
      const key = BLOCK_DOOR_WHY_KEY[reason];
      // Read straight from each catalog: the translator falls back to English,
      // so a missing French entry would otherwise pass as English.
      expect(lensBlockCopy.en[key], `${reason} en`).toBeTruthy();
      expect(lensBlockCopy.fr[key], `${reason} fr`).toBeTruthy();
      for (const locale of ["en", "fr"] as const) {
        const words = blockDoor(reason, locale);
        expect(words.why.length, `${reason} ${locale}`).toBeGreaterThan(0);
        expect(words.act.label.length, `${reason} ${locale}`).toBeGreaterThan(
          0
        );
      }
    }
    // A reader must tell the reasons apart.
    const whys = BLOCK_DOOR_REASONS.map((r) => blockDoor(r, "en").why);
    expect(new Set(whys).size).toBe(BLOCK_DOOR_REASONS.length);
  });

  it("opens where the thing draws; a web page opens the page", () => {
    expect(blockDoor("needs-read", "en")).toEqual({
      reason: "needs-read",
      why: "Its data doesn’t reach this page yet.",
      act: { kind: "open", label: "Open in app" },
    });
    expect(blockDoor("web-page", "en").act).toEqual({
      kind: "open-page",
      label: "Open the page",
    });
    expect(blockDoor("own-page", "fr")).toEqual({
      reason: "own-page",
      why: "Ce bloc s’ouvre dans sa propre page.",
      act: { kind: "open", label: "Ouvrir dans l’app" },
    });
  });

  it("an image: named from the web, retried when its read failed, no act without access", () => {
    expect(Object.keys(BLOCK_IMAGE_ACT)).toEqual([...BLOCK_IMAGE_STATES]);
    expect(blockImage("web", "en")).toEqual({
      state: "web",
      line: "Images from the web don’t load in this page.",
      act: { kind: "open", label: "Open image" },
    });
    expect(blockImage("failed", "fr")).toEqual({
      state: "failed",
      line: "Impossible de charger cette image",
      act: { kind: "retry", label: "Réessayer" },
    });
    expect(blockImage("no-access", "en")).toEqual({
      state: "no-access",
      line: "This image isn’t shared with you",
      act: null,
    });
    for (const state of BLOCK_IMAGE_STATES) {
      expect(blockImage(state, "fr").line.length, state).toBeGreaterThan(0);
    }
  });
});
