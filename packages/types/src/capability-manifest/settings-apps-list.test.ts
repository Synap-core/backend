/**
 * One apps list (wave X5, founder 9 Dec 2026): the screen recorder's v3
 * settings keep ONE list of apps, each an object whose `app` the computer
 * lists (`choicesFrom: list-apps`) and whose window-title filter shows only
 * for a browser (`showWhen`, display only). Each rule is asked with an input
 * it must REFUSE beside the shape it must accept, so a rule that stops
 * looking turns a test red.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CapabilityComputerSpecSchema,
  resolveSettings,
  resolveSettingsFor,
  settingChoicesFromAnswer,
  settingsDeclarationOf,
  settingsToFormSpec,
} from "./index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const RECORDER = JSON.parse(
  readFileSync(
    resolve(HERE, "__fixtures__/screen-recorder.computer.json"),
    "utf8"
  )
) as Record<string, any>;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The catalog's target shape for the recorder's apps (settings version 3). */
const APPS_FIELD = {
  key: "apps",
  label: "Apps to record",
  type: "list",
  maxItems: 50,
  items: {
    type: "object",
    fields: [
      {
        key: "app",
        label: "App",
        type: "app",
        required: true,
        choicesFrom: { recipe: "list-apps" },
      },
      {
        key: "titleEndsWith",
        label: "Only windows whose title ends with",
        type: "text",
        showWhen: { field: "app", tag: "browser" },
      },
    ],
  },
  default: [
    { app: "com.anthropic.claudefordesktop" },
    { app: "live.synap.browser" },
    { app: "com.apple.mail" },
    { app: "default-browser", titleEndsWith: "Gmail" },
  ],
};

/** The recorder with its v3 settings: the apps list and a required location. */
function recorderV3(
  change: (apps: Record<string, any>) => void = () => undefined
): Record<string, any> {
  const m = clone(RECORDER);
  const apps = clone(APPS_FIELD) as Record<string, any>;
  change(apps);
  m.settings = {
    version: 3,
    fields: [
      apps,
      ...m.settings.fields.filter((f: { key: string }) => f.key !== "apps"),
    ],
  };
  return m;
}

const problems = (m: Record<string, unknown>): string[] => {
  const parsed = CapabilityComputerSpecSchema.safeParse(m);
  return parsed.success
    ? []
    : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("an app sub-field with choicesFrom", () => {
  it("the target shape is accepted by the one rule", () => {
    expect(problems(recorderV3())).toEqual([]);
  });

  // Rules out: the sub-field types without `app` (the v2 contract).
  it("is an app sub-field the computer lists, any string of at most 200", () => {
    const decl = settingsDeclarationOf(recorderV3())!;
    const ok = resolveSettings(decl, {
      apps: [{ app: "org.mozilla.firefox", titleEndsWith: "Inbox" }],
      storage: "~/Rec",
    });
    expect(ok).toMatchObject({
      ok: true,
      values: {
        apps: [{ app: "org.mozilla.firefox", titleEndsWith: "Inbox" }],
      },
    });
    const long = resolveSettings(decl, {
      apps: [{ app: "x".repeat(201) }],
      storage: "~/Rec",
    });
    expect(long.ok).toBe(false);
  });

  // A sub-field is not the top-level rule: an item exists only once someone
  // gives it, so "required" means every item names its app, and a first
  // install is never blocked by it. The top-level rule still holds.
  it("a required sub-field needs no default; a required top-level one still does", () => {
    expect(problems(recorderV3())).toEqual([]);
    const top = recorderV3();
    top.settings.fields.push({
      key: "focusApp",
      label: "Focus app",
      type: "app",
      required: true,
      choicesFrom: { recipe: "list-apps" },
    });
    expect(problems(top).join("\n")).toMatch(
      /only once the tool is installed: give it a default or make it optional/
    );
  });

  it("every item names its app (the sub-field is required)", () => {
    const decl = settingsDeclarationOf(recorderV3())!;
    const out = resolveSettings(decl, {
      apps: [{ titleEndsWith: "Gmail" }],
      storage: "~/Rec",
    });
    expect(out).toMatchObject({
      ok: false,
      problems: [
        { key: "apps", message: expect.stringMatching(/app is required/) },
      ],
    });
  });

  it("a sub-field's choicesFrom must name a read recipe answering JSON", () => {
    const m = recorderV3((apps) => {
      apps.items.fields[0].choicesFrom = { recipe: "no-such-recipe" };
    });
    expect(problems(m).join("\n")).toMatch(
      /items\.fields\.0\.choicesFrom\.recipe: choicesFrom names no recipe/
    );
  });

  it("an app sub-field takes options or choicesFrom, exactly one", () => {
    const both = recorderV3((apps) => {
      apps.items.fields[0].options = [{ value: "com.apple.mail" }];
    });
    expect(problems(both).join("\n")).toMatch(/exactly one/);
    const none = recorderV3((apps) => {
      delete apps.items.fields[0].choicesFrom;
    });
    expect(problems(none).join("\n")).toMatch(/exactly one/);
  });
});

describe("tags on options and on a choicesFrom answer", () => {
  it("an option keeps its tags; a tag that is not a short slug is refused", () => {
    const tagged = recorderV3((apps) => {
      delete apps.items.fields[0].choicesFrom;
      apps.items.fields[0].options = [
        { value: "com.google.Chrome", label: "Chrome", tags: ["browser"] },
        { value: "com.apple.mail", label: "Mail" },
      ];
      apps.default = [{ app: "com.apple.mail" }];
    });
    expect(problems(tagged)).toEqual([]);
    const items = settingsDeclarationOf(tagged)!.fields[0]!.items as {
      fields: Array<{ options?: Array<{ value: string; tags?: string[] }> }>;
    };
    expect(items.fields[0]!.options).toEqual([
      { value: "com.google.Chrome", label: "Chrome", tags: ["browser"] },
      { value: "com.apple.mail", label: "Mail" },
    ]);
    const bad = clone(tagged);
    bad.settings.fields[0].items.fields[0].options[0].tags = ["Not A Slug"];
    expect(problems(bad).join("\n")).toMatch(/a tag is a short slug/);
  });

  it("the recipe's answer keeps valid tags and drops the rest, never the choice", () => {
    expect(
      settingChoicesFromAnswer([
        { value: "com.google.Chrome", label: "Chrome", tags: ["browser"] },
        { value: "com.apple.mail", tags: ["Bad Tag", 3, "mail", "mail"] },
        "com.apple.Notes",
      ])
    ).toEqual([
      { value: "com.google.Chrome", label: "Chrome", tags: ["browser"] },
      { value: "com.apple.mail", tags: ["mail"] },
      { value: "com.apple.Notes" },
    ]);
  });
});

describe("showWhen is display only, and names a sibling choice or app", () => {
  it("names a sibling app: accepted; the pod never refuses a value for it", () => {
    const decl = settingsDeclarationOf(recorderV3())!;
    // A title filter on a non-browser app is kept: display only.
    expect(
      resolveSettings(decl, {
        apps: [{ app: "com.apple.mail", titleEndsWith: "x" }],
        storage: "~/Rec",
      }).ok
    ).toBe(true);
  });

  it.each([
    ["a field that does not exist", "nope", /not one of its sub-fields/],
    ["a text sibling", "titleEndsWith", /this sub-field itself|a text/],
  ])("naming %s is refused", (_what, field, message) => {
    const m = recorderV3((apps) => {
      apps.items.fields[1].showWhen = { field, tag: "browser" };
    });
    expect(problems(m).join("\n")).toMatch(message);
  });

  it("naming a sibling text sub-field is refused", () => {
    const m = recorderV3((apps) => {
      apps.items.fields.push({ key: "note", label: "Note", type: "text" });
      apps.items.fields[1].showWhen = { field: "note", tag: "browser" };
    });
    expect(problems(m).join("\n")).toMatch(
      /showWhen names a sibling choice or app sub-field: note is a text/
    );
  });

  it("a top-level field cannot carry showWhen", () => {
    const m = recorderV3();
    m.settings.fields[1].showWhen = { field: "apps", tag: "browser" };
    expect(problems(m)).not.toEqual([]);
  });
});

describe("a bare string kept from the v2 list reads as its app", () => {
  it("resolveSettings re-reads a kept v2 value against v3", () => {
    const v3 = recorderV3();
    const out = resolveSettingsFor(
      v3,
      {},
      { apps: ["com.apple.mail", { app: "default-browser" }], storage: "~/Rec" }
    );
    expect(out).toMatchObject({
      ok: true,
      values: {
        apps: [{ app: "com.apple.mail" }, { app: "default-browser" }],
      },
    });
  });

  it("the form starts from object items too", () => {
    const decl = settingsDeclarationOf(recorderV3())!;
    const { initial } = settingsToFormSpec(decl, {
      apps: ["com.apple.mail"],
    });
    expect(initial.apps).toEqual([{ app: "com.apple.mail" }]);
  });

  it("a list whose items have no choice or app sub-field keeps refusing a string", () => {
    const decl = settingsDeclarationOf(
      recorderV3((apps) => {
        apps.items.fields = [{ key: "title", label: "Title", type: "text" }];
        delete apps.default;
      })
    )!;
    expect(
      resolveSettings(decl, { apps: ["x"], storage: "~/Rec" })
    ).toMatchObject({ ok: false, problems: [{ key: "apps" }] });
  });
});

describe("a required location with no default", () => {
  const withLocation = () => {
    const m = recorderV3();
    m.settings.fields.push({
      key: "storeOn",
      label: "Store on",
      type: "location",
      required: true,
      engine: { setting: "storage" },
    });
    return m;
  };

  it("is accepted by the one rule", () => {
    expect(problems(withLocation())).toEqual([]);
  });

  it("an install without it is refused, naming it", () => {
    const out = resolveSettingsFor(withLocation(), { storage: "~/Rec" });
    expect(out).toEqual({
      ok: false,
      problems: [{ key: "storeOn", message: "Store on is required" }],
    });
  });

  it("with it, the install resolves", () => {
    const out = resolveSettingsFor(withLocation(), {
      storage: "~/Rec",
      storeOn: { computerId: "pc-1", path: "/data/screen-library" },
    });
    expect(out.ok).toBe(true);
  });
});
