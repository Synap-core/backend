/**
 * What was set in several places has ONE place in Settings (decision
 * 7020a986; plan ed393d79 W2 for the renderers: no surface draws a second
 * copy). Fails when a control below is drawn by another file, or by none; when
 * Pod updates stops linking to the renderers; or when the card's doors back to
 * Pod updates stop naming its cards.
 *
 * The scan reads JSX tags in every non-test source of the app; a control
 * drawn through another name (`const X = AppearanceSetting`) is not seen.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../app", import.meta.url));
const read = (rel: string) => readFileSync(join(APP, rel), "utf8");

const FILES = readdirSync(APP, { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile() && /\.tsx$/.test(e.name))
  .filter((e) => !/\.test\.tsx$/.test(e.name))
  .map((e) => relative(APP, join(e.parentPath, e.name)));

/** Each control, and the files that draw it. */
const PLACE: Record<string, readonly string[]> = {
  AppearanceSetting: ["(admin)/settings/look/page.tsx"],
  // The theme is everyone's; the language and light or dark are the person's.
  DisplayCard: ["(admin)/settings/security/SecurityView.tsx"],
  PodPurposeCard: ["(admin)/settings/pod/page.tsx"],
  PodDefaults: ["(admin)/settings/pod/page.tsx"],
  // The onboarding asks for the mode once, through the same card.
  PodModeCard: ["(admin)/settings/pod/page.tsx", "start/defaults/page.tsx"],
  // The person's own grant, a member's too: never on an admin's page.
  AgentCodePushCard: ["(admin)/settings/review/_lib/review-settings.tsx"],
  ChangeOwnerModal: ["(admin)/settings/ownership/_lib/owner-card.tsx"],
  PendingOwnerChange: ["(admin)/settings/ownership/_lib/owner-card.tsx"],
  RenderersCard: ["(admin)/settings/renderers/page.tsx"],
  PacksCard: ["(admin)/settings/renderers/page.tsx"],
  CatalogTrustCard: ["(admin)/settings/renderers/page.tsx"],
  LocalPackCard: ["(admin)/settings/renderers/page.tsx"],
  WhoDrawsCard: ["(admin)/settings/renderers/page.tsx"],
};

describe("each control of Settings has one place", () => {
  it("scans the whole app", () => {
    expect(FILES.length).toBeGreaterThan(200);
  });

  for (const [control, places] of Object.entries(PLACE)) {
    it(`${control} is drawn there, and nowhere else`, () => {
      const drawn = FILES.filter((f) =>
        new RegExp(`<${control}\\b`).test(read(f))
      );
      expect(drawn.sort()).toEqual([...places].sort());
    });
  }
});

describe("the Renderers card has one door", () => {
  it("is imported by Settings › Renderers alone, under any name", () => {
    const importers = readdirSync(APP, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /renderers-card["']/.test(read(f)));
    expect(importers).toEqual(["(admin)/settings/renderers/page.tsx"]);
  });
});

describe("the renderers and Pod updates lead to each other", () => {
  const page = read("(admin)/updates/page.tsx");

  it("Pod updates links to the renderers", () => {
    expect(page).not.toMatch(/RenderersCard/);
    expect(page).toMatch(/settingsHref\("renderers"\)/);
  });

  it("the card leads back to Pod updates' own cards, by the anchors that page sets", () => {
    expect(page).toMatch(/id=\{AUTO_UPDATE_ANCHOR\}/);
    expect(page).toMatch(/id=\{UPDATE_NOW_ANCHOR\}/);
    const card = read("(admin)/settings/renderers/_lib/renderers-card.tsx");
    expect(card).toMatch(/navHref\("updates"\)\}#\$\{AUTO_UPDATE_ANCHOR\}/);
    expect(card).toMatch(/navHref\("updates"\)\}#\$\{UPDATE_NOW_ANCHOR\}/);
  });
});
