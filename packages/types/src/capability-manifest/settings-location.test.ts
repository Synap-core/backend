/**
 * Tool data where you choose, one form system (wave d7da2a59, founder
 * decision 0cdd4dff): the setting types `size`, `duration`, `app` and
 * `location`, their declaration rules, their values, the ONE mapping onto the
 * shared form vocabulary (`settingsToFormSpec`), and the built-in
 * `computer-files` answer. Each rule is asked with an input it must REFUSE
 * beside one it must accept, so a rule that stops looking turns a test red.
 */
import { describe, expect, it } from "vitest";
import {
  FORM_FIELD_TYPES,
  SETTING_FORM_FIELD_TYPES,
} from "../form-spec/index.js";
import {
  CapabilityComputerSpecSchema,
  locationPathProblem,
  readFolderState,
  resolveSettings,
  SETTING_TYPES,
  settingChoicesFromAnswer,
  settingFormField,
  settingRefProblem,
  settingsDeclarationSchema,
  settingsToFormSpec,
  type SettingField,
  type SettingsDeclaration,
} from "./index.js";

const ICON = "data:image/png;base64,iVBORw0KGgo=";
const DEVBOX = "8b1c1f0e-0000-4000-8000-000000000001";

/** The recorder's new settings: where clips live, what to keep free, which apps. */
const DECL = {
  version: 2,
  fields: [
    {
      key: "storage",
      label: "Storage folder",
      type: "folder",
      required: true,
      default: "~/Synap/Recordings",
    },
    {
      key: "storeOn",
      label: "Store recordings on",
      type: "location",
      engine: { setting: "storage", itemKind: "content-asset" },
    },
    {
      key: "keepFree",
      label: "Keep free",
      type: "size",
      unit: "GB",
      min: 1_000_000_000,
      boundBy: "freeSpace",
      default: 5_000_000_000,
    },
    {
      key: "buffer",
      label: "Buffer",
      type: "duration",
      unit: "minutes",
      max: 86_400,
      default: 1800,
    },
    {
      key: "apps",
      label: "Record these apps",
      type: "list",
      items: { type: "app" },
      choicesFrom: { recipe: "list-apps" },
      default: ["com.apple.mail"],
    },
    {
      key: "front",
      label: "Front app",
      type: "app",
      options: [{ value: "com.apple.mail", label: "Mail", icon: ICON }],
      default: "com.apple.mail",
    },
  ],
} as const;

const problemsOf = (decl: unknown) => {
  const r = settingsDeclarationSchema.safeParse(decl);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};
const withField = (patch: Record<string, unknown>, key = "storeOn") => ({
  ...DECL,
  fields: DECL.fields.map((f) => (f.key === key ? { ...f, ...patch } : f)),
});
const decl = settingsDeclarationSchema.parse(DECL) as SettingsDeclaration;

describe("size, duration, app and location: the declaration", () => {
  it("accepts the recorder's new settings", () => {
    expect(problemsOf(DECL)).toEqual([]);
  });

  it.each([
    [
      "a location with no engine",
      withField({ engine: undefined }),
      /a location names its engine/,
    ],
    [
      "an engine naming a setting that is not a folder",
      withField({ engine: { setting: "keepFree" } }),
      /keepFree is a size/,
    ],
    [
      "an engine naming nothing",
      withField({ engine: { setting: "nope" } }),
      /nope is not declared/,
    ],
    [
      "a location with a default",
      withField({ default: { computerId: DEVBOX, path: "/data/x" } }),
      /a location has no default/,
    ],
    [
      "an engine on a folder",
      withField({ engine: { setting: "storage" } }, "storage"),
      /engine is for a location/,
    ],
    [
      "a size in minutes",
      withField({ unit: "minutes" }, "keepFree"),
      /a size is shown in MB, GB, TB/,
    ],
    [
      "a duration in GB",
      withField({ unit: "GB" }, "buffer"),
      /a duration is shown in seconds, minutes, hours/,
    ],
    [
      "boundBy on a duration",
      withField({ boundBy: "freeSpace" }, "buffer"),
      /boundBy is for a size/,
    ],
    [
      "a size bound that is not whole bytes",
      withField({ min: 1.5 }, "keepFree"),
      /whole bytes/,
    ],
    [
      "an icon on a plain choice",
      {
        ...DECL,
        fields: [
          ...DECL.fields,
          {
            key: "mode",
            label: "Mode",
            type: "choice",
            options: [{ value: "all", icon: ICON }],
          },
        ],
      },
      /an icon is for an app's options/,
    ],
    [
      "an icon that is not an inlined picture",
      withField(
        {
          options: [{ value: "x", icon: "https://evil.test/i.png" }],
        },
        "front"
      ),
      /data:image/,
    ],
    [
      "an app with neither options nor choicesFrom",
      withField({ options: undefined }, "front"),
      /options or from choicesFrom/,
    ],
  ])("refuses %s", (_name, bad, want) => {
    expect(problemsOf(bad).join("\n")).toMatch(want);
  });

  it("a location never fills a placeholder; a size, a duration and an app do", () => {
    expect(settingRefProblem(decl, "storeOn", false)).toMatch(
      /is a location: a placeholder names a single value/
    );
    for (const key of ["keepFree", "buffer", "front"])
      expect(settingRefProblem(decl, key, false)).toBeNull();
  });

  it("a choicesFrom on an app or a list of apps must name a read recipe that answers json", () => {
    const spec = {
      placement: { runsOn: ["computer"] },
      settings: DECL,
      recipes: [],
    };
    const r = CapabilityComputerSpecSchema.safeParse(spec);
    expect(r.success).toBe(false);
    expect(
      (r.success ? [] : r.error.issues.map((i) => i.message)).join("\n")
    ).toMatch(/choicesFrom names no recipe of this capability \(list-apps\)/);
  });
});

describe("size, duration, app and location: the values", () => {
  const resolve = (given: Record<string, unknown>) =>
    resolveSettings(decl, given);

  it("accepts whole bytes and seconds, an app, a location", () => {
    expect(
      resolve({
        keepFree: 2_000_000_000,
        buffer: 60,
        apps: ["com.apple.mail", "live.synap.browser"],
        storeOn: { computerId: DEVBOX, path: "/data/screen-library" },
      })
    ).toMatchObject({
      ok: true,
      values: {
        keepFree: 2_000_000_000,
        buffer: 60,
        storeOn: { computerId: DEVBOX, path: "/data/screen-library" },
      },
    });
  });

  it.each([
    ["a size in GB, not bytes", { keepFree: 2.5 }, /whole number of bytes/],
    ["a size under its min", { keepFree: 10 }, /at least 1000000000 bytes/],
    ["a negative duration", { buffer: -1 }, /whole number of seconds/],
    ["a duration over its max", { buffer: 90_000 }, /at most 86400 seconds/],
    ["an app not offered", { front: "com.evil" }, /one of com.apple.mail/],
    ["the same app twice", { apps: ["a", "a"] }, /no repeated app/],
    ["a location as a string", { storeOn: "devbox:/data" }, /a location/],
    [
      "a location with an extra key",
      { storeOn: { computerId: DEVBOX, path: "/data/x", libraryId: "x" } },
      /libraryId is not one of them/,
    ],
    [
      "a location in the home folder",
      { storeOn: { computerId: DEVBOX, path: "~/clips" } },
      /absolute folder path on that computer/,
    ],
    [
      "a location that climbs",
      { storeOn: { computerId: DEVBOX, path: "/data/../etc" } },
      /no \.\. segment/,
    ],
    [
      "a location at the root",
      { storeOn: { computerId: DEVBOX, path: "/" } },
      /not the whole of it/,
    ],
    [
      "a location with no computer",
      { storeOn: { computerId: "", path: "/data/x" } },
      /names one of your computers/,
    ],
  ])("refuses %s", (_name, given, want) => {
    const r = resolve(given);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.problems.map((p) => p.message).join("\n")).toMatch(
      want
    );
  });

  it("a location's folder needs a known macOS or Linux computer and an absolute path", () => {
    expect(locationPathProblem("C:\\clips", "win32")).toMatch(
      /runs win32, which cannot hold a location yet/
    );
    expect(locationPathProblem("C:\\clips", "linux")).toMatch(
      /absolute folder path on that computer/
    );
    expect(locationPathProblem("/data/x", null)).toMatch(
      /whose system is known/
    );
  });

  // Each row is refused on the system it names, and the accepted rows are
  // the ones a stricter or looser rule would get wrong (a folder INSIDE a
  // home, a disk or /data).
  const OS_ROWS: Array<[os: "darwin" | "linux", path: string, ok: boolean]> = [
    ["linux", "/data/screen-library", true],
    ["linux", "/data", true],
    ["linux", "/home/antoine/clips", true],
    ["linux", "/mnt/hdd/clips", true],
    ["linux", "/media/antoine/T7/clips", true],
    ["linux", "/srv/recordings", true],
    ["linux", "/var/recordings", true],
    ["linux", "/home/antoine", false],
    ["linux", "/home/antoine/", false],
    ["linux", "/root", false],
    ["linux", "/root/clips", false],
    ["linux", "/mnt/hdd", false],
    ["linux", "/media/antoine/T7", false],
    ["linux", "/etc/clips", false],
    ["linux", "/usr/local/clips", false],
    ["linux", "/proc/1", false],
    ["linux", "/sys/x", false],
    ["linux", "/dev/sda", false],
    ["linux", "/boot/x", false],
    ["linux", "/var/lib/clips", false],
    ["linux", "/data/./clips", false],
    ["linux", "/home/./antoine", false],
    ["darwin", "/Volumes/T7/clips", true],
    ["darwin", "/Users/antoine/Movies/clips", true],
    ["darwin", "/data/screen-library", true],
    ["darwin", "/Volumes/T7", false],
    ["darwin", "/volumes/t7", false],
    ["darwin", "/Users/antoine", false],
    ["darwin", "/users/antoine", false],
    ["darwin", "/Users/.", false],
    ["darwin", "/System/Library/x", false],
    ["darwin", "/system/x", false],
    ["darwin", "/Library/clips", false],
    ["darwin", "/private/var/clips", false],
    ["darwin", "/usr/local/clips", false],
    ["darwin", "/etc/x", false],
    ["darwin", "/bin/x", false],
    ["darwin", "/sbin/x", false],
  ];
  it.each(OS_ROWS)("on %s, %s is %s", (os, path, ok) => {
    const problem = locationPathProblem(path, os);
    if (ok) expect(problem).toBeNull();
    else expect(problem).not.toBeNull();
  });

  it("the same path can be fine on one system and refused on the other", () => {
    // Case folds on macOS only; /root is Linux's home of root.
    expect(locationPathProblem("/users/antoine", "linux")).toBeNull();
    expect(locationPathProblem("/users/antoine", "darwin")).not.toBeNull();
    expect(locationPathProblem("/root/clips", "darwin")).toBeNull();
    expect(locationPathProblem("/root/clips", "linux")).not.toBeNull();
  });
});

describe("settingsToFormSpec: ONE mapping onto the shared form vocabulary", () => {
  it("every setting type maps onto a form type of the one vocabulary", () => {
    const sample: Record<string, Partial<SettingField>> = {
      choice: { options: [{ value: "a" }] },
      app: { options: [{ value: "a" }] },
      list: { items: { type: "choice" }, options: [{ value: "a" }] },
      location: { engine: { setting: "x" } },
    };
    // Derived from the contract: a new setting type joins by existing.
    expect(SETTING_TYPES.length).toBeGreaterThanOrEqual(10);
    for (const type of SETTING_TYPES) {
      const field = settingFormField({
        key: "k",
        label: "K",
        type,
        ...sample[type],
      } as SettingField);
      expect(field, type).not.toBeNull();
      expect(FORM_FIELD_TYPES as readonly string[]).toContain(field!.type);
    }
    for (const t of SETTING_FORM_FIELD_TYPES)
      expect(FORM_FIELD_TYPES as readonly string[]).toContain(t);
  });

  it("draws the recorder's settings with their units, bounds, icons and starting values", () => {
    const form = settingsToFormSpec(decl, {
      storeOn: { computerId: DEVBOX, path: "/data/screen-library" },
    });
    const by = Object.fromEntries(form.spec.fields.map((f) => [f.key, f]));
    expect(by.storage).toMatchObject({ type: "text", required: true });
    expect(by.storeOn).toEqual({
      key: "storeOn",
      label: "Store recordings on",
      type: "computer-folder",
    });
    expect(by.keepFree).toMatchObject({
      type: "size",
      constraints: { unit: "GB", min: 1_000_000_000, boundBy: "freeSpace" },
    });
    expect(by.buffer).toMatchObject({
      type: "duration",
      constraints: { unit: "minutes", max: 86_400 },
    });
    expect(by.apps).toMatchObject({
      type: "app",
      constraints: { multiple: true, choicesFrom: { recipe: "list-apps" } },
    });
    expect(by.front).toMatchObject({
      type: "app",
      constraints: {
        enum: ["com.apple.mail"],
        options: [{ value: "com.apple.mail", label: "Mail", icon: ICON }],
      },
    });
    expect(form.initial).toMatchObject({
      storage: "~/Synap/Recordings",
      storeOn: { computerId: DEVBOX, path: "/data/screen-library" },
      keepFree: 5_000_000_000,
      buffer: 1800,
    });
    expect(form.unmapped).toEqual([]);
  });

  it("a list of objects is not drawn by the flat form: named in unmapped, never dropped silently", () => {
    const withObjects = settingsDeclarationSchema.parse({
      fields: [
        {
          key: "windowTitles",
          label: "Only windows titled",
          type: "list",
          items: {
            type: "object",
            fields: [{ key: "app", label: "App", type: "text" }],
          },
        },
      ],
    });
    const form = settingsToFormSpec(withObjects);
    expect(form.spec.fields).toEqual([]);
    expect(form.unmapped).toEqual(["windowTitles"]);
  });
});

describe("what the computer answers", () => {
  it("choicesFrom: strings or {value, label, icon}; a bad entry or icon is dropped, not the answer", () => {
    expect(
      settingChoicesFromAnswer([
        "com.apple.mail",
        { value: "live.synap.browser", label: "Synap", icon: ICON },
        { value: "x", icon: "javascript:alert(1)" },
        { label: "no value" },
        "com.apple.mail",
      ])
    ).toEqual([
      { value: "com.apple.mail" },
      { value: "live.synap.browser", label: "Synap", icon: ICON },
      { value: "x" },
    ]);
    expect(settingChoicesFromAnswer({ error: "no" })).toBeNull();
  });

  it("computer-files: a folder's state, or why it cannot be read (never 'fine')", () => {
    const state = {
      path: "/data/screen-library",
      exists: true,
      writable: true,
      created: true,
      freeBytes: 812_000_000_000,
      totalBytes: 1_000_000_000_000,
    };
    expect(readFolderState(JSON.stringify(state))).toEqual({
      ok: true,
      state,
    });
    expect(readFolderState("not json").ok).toBe(false);
    expect(readFolderState({ path: "/x", exists: true }).ok).toBe(false);
    expect(readFolderState(null).ok).toBe(false);
  });
});
