/** What a space update's lines say: names a person reads, never a code word. */
import { describe, expect, it } from "vitest";
import {
  spaceUpdatePreviewRows,
  templateWords,
  type SpaceUpdateChanges,
} from "./space-update-preview-rows.js";

describe("a space update's lines", () => {
  const words = templateWords({
    profiles: [
      {
        slug: "deal",
        displayName: "Deal",
        properties: [{ slug: "next-step", label: "What comes next" }],
      },
      {
        slug: "devplane_app",
        displayName: "Software",
        propertyDefs: [
          {
            slug: "appStage",
            valueType: "string",
            uiHints: { label: "Stage" },
          },
        ],
      },
    ],
  } as never);

  it("a field is called what the template calls it, in either spelling", () => {
    expect(words.field({ profile: "deal", slug: "next-step" })).toBe(
      "What comes next (Deal)"
    );
    expect(words.field({ profile: "devplane_app", slug: "appStage" })).toBe(
      "Stage (Software)"
    );
  });

  it("one it does not name still reads as words", () => {
    const said = words.field({ profile: "work_order", slug: "due-date" });
    expect(said).not.toMatch(/[-_]/);
    expect(said).toMatch(/^Due date/);
  });

  it("a playbook's fields go through the vocabulary", () => {
    const none = {
      kindsAdded: [],
      fieldsAdded: [],
      fieldsLeft: [],
      viewsAdded: [],
      linksAdded: [],
      documentsAdded: [],
      automationsAdded: [],
      automationsReplaced: [],
      capabilitiesRemoved: [],
      playbooksAdded: [],
      playbooksUpdated: [],
      playbooksKept: [{ name: "Win a deal", fields: ["goalTemplate"] }],
      alsoChanged: ['Home block "Pipeline"'],
    } satisfies SpaceUpdateChanges;
    const rows = spaceUpdatePreviewRows({
      installedVersion: null,
      targetVersion: "h-1",
      changes: none,
    })!;
    expect(
      rows.find((r) => r.path === "updatePreview.playbooksKept")!.after
    ).toEqual(["Win a deal (Goal)"]);
    // What no other line names is still said.
    expect(
      rows.find((r) => r.path === "updatePreview.alsoChanged")!.after
    ).toEqual(['Home block "Pipeline"']);
  });

  it("a page the template brings to its new version is named by its title", () => {
    const rows = spaceUpdatePreviewRows({
      installedVersion: "h-1",
      targetVersion: "h-2",
      changes: {
        kindsAdded: [],
        fieldsAdded: [],
        fieldsLeft: [],
        viewsAdded: [],
        linksAdded: [],
        documentsAdded: [],
        documentsUpdated: ["Money"],
        automationsAdded: [],
        automationsReplaced: [],
        capabilitiesRemoved: [],
        playbooksAdded: [],
        playbooksUpdated: [],
        playbooksKept: [],
      },
    })!;
    expect(
      rows.find((r) => r.path === "updatePreview.documentsUpdated")
    ).toMatchObject({
      label: "Pages updated (nobody changed them here)",
      after: ["Money"],
    });
  });
});
