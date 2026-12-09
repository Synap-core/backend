/**
 * One install flow for every computer tool (founder decision 8023c577, design
 * a634cc30): a capability declares the settings a person enters, a user-level
 * login item and the steps the person does after the install. The screen
 * recorder (fixture) is the first user. Each rule is asked with an input it
 * must REFUSE, beside the recorder it must accept, so a rule that stops
 * looking turns a test red.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CapabilityComputerSpecSchema,
  ComputerBlockError,
  expandHome,
  fillComputerText,
  loginItemFor,
  loginItemName,
  pickComputerSpec,
  postInstallFor,
  rawSettingsVersion,
  renderRecipe,
  resolveSettings,
  resolveSettingsFor,
  SETTING_PLACEHOLDER,
  settingPlaceholderKeys,
  settingPlaceholderPattern,
  settingsDeclarationOf,
  settingsVersion,
  type Recipe,
} from "./index.js";
import { HostToolStateSchema } from "../host-jobs/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const RECORDER = JSON.parse(
  readFileSync(
    resolve(HERE, "__fixtures__/screen-recorder.computer.json"),
    "utf8"
  )
) as Record<string, any>;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** The recorder with one change applied. */
const withChange = (change: (m: Record<string, any>) => void) => {
  const m = clone(RECORDER);
  change(m);
  return m;
};
/** Every problem message the one rule gives for this manifest. */
const problems = (m: Record<string, unknown>): string[] => {
  const parsed = CapabilityComputerSpecSchema.safeParse(m);
  return parsed.success
    ? []
    : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("the recorder's manifest: settings, a login item, post-install steps", () => {
  it("is accepted by the one rule, and the applier keeps every new block", () => {
    expect(problems(RECORDER)).toEqual([]);
    const picked = pickComputerSpec({ key: "screen-recorder", ...RECORDER })!;
    expect(picked.loginItem).toEqual(RECORDER.loginItem);
    expect(picked.postInstall).toEqual(RECORDER.postInstall);
    expect(picked.settings).toEqual(RECORDER.settings);
  });

  it("names its settings version, 1 when it states none", () => {
    expect(settingsVersion(settingsDeclarationOf(RECORDER)!)).toBe(2);
    const unversioned = withChange((m) => delete m.settings.version);
    expect(settingsVersion(settingsDeclarationOf(unversioned)!)).toBe(1);
  });

  it("gives the post-install steps of the computer's system only", () => {
    expect(postInstallFor(RECORDER, "darwin")?.steps).toHaveLength(2);
    expect(postInstallFor(RECORDER, "linux")).toBeNull();
    expect(postInstallFor(RECORDER, null)).toBeNull();
  });
});

describe("a settings declaration is refused with the problem named", () => {
  const cases: Array<[string, (m: Record<string, any>) => void, RegExp]> = [
    [
      "a key declared twice",
      (m) => m.settings.fields.push({ ...m.settings.fields[2] }),
      /declared twice/,
    ],
    [
      "a choice with options AND choicesFrom",
      (m) => (m.settings.fields[2].choicesFrom = { recipe: "list-apps" }),
      /exactly one/,
    ],
    [
      "a choice with neither",
      (m) => delete m.settings.fields[2].options,
      /exactly one/,
    ],
    [
      "options on a text",
      (m) =>
        m.settings.fields.push({
          key: "note",
          label: "Note",
          type: "text",
          options: [{ value: "x" }],
        }),
      /options are for a choice/,
    ],
    [
      "a default that is not one of the options",
      (m) => (m.settings.fields[2].default = "everything"),
      /one of all, buffer/,
    ],
    [
      "a number default below its min",
      (m) => (m.settings.fields[3].default = 100),
      /at least 500/,
    ],
    [
      "a list with no items",
      (m) => delete m.settings.fields[0].items,
      /a list says what its items are/,
    ],
    [
      "min above max",
      (m) => (m.settings.fields[3].min = 200000),
      /min is above max/,
    ],
    [
      "a key that is not an identifier",
      (m) => (m.settings.fields[1].key = "storage-folder"),
      /identifier/,
    ],
    [
      "an unknown field key (strict)",
      (m) => (m.settings.fields[1].secret = true),
      /secret|Unrecognized/,
    ],
    [
      "choicesFrom naming no recipe",
      (m) => (m.settings.fields[0].choicesFrom = { recipe: "list-windows" }),
      /names no recipe/,
    ],
    [
      "choicesFrom naming a recipe that writes",
      (m) => delete m.recipes[0].effect,
      /effect "read" and answer "json"/,
    ],
    [
      "settings on a capability that runs on the pod",
      (m) => (m.placement.runsOn = ["pod"]),
      /settings is for a capability that runs on a computer/,
    ],
  ];
  it.each(cases)("%s", (_name, change, want) => {
    const found = problems(withChange(change));
    expect(found.join("\n")).toMatch(want);
  });
});

describe("{setting:<key>} stands only where a setting may fill it", () => {
  const cases: Array<[string, (m: Record<string, any>) => void, RegExp]> = [
    [
      "in an install step",
      (m) => (m.install.darwin.steps[0].dest = "{setting:storage}/bin"),
      /cannot stand here/,
    ],
    [
      "in a verify command",
      (m) => m.verify.darwin.command.push("{setting:mode}"),
      /cannot stand here/,
    ],
    [
      "a filesystem path naming a choice, not a folder",
      (m) => (m.permissions.filesystem[0].path = "{setting:mode}"),
      /only a folder setting/,
    ],
    [
      "a login item arg naming no setting",
      (m) => m.loginItem.darwin.args.push("{setting:quality}"),
      /names no declared setting/,
    ],
    [
      "a login item arg naming a list",
      (m) => m.loginItem.darwin.args.push("{setting:apps}"),
      /is a list/,
    ],
    [
      "a recipe arg naming no setting",
      (m) => m.recipes[0].steps[0].args.push("{setting:nope}"),
      /names no declared setting/,
    ],
  ];
  it.each(cases)("%s is refused", (_name, change, want) => {
    expect(problems(withChange(change)).join("\n")).toMatch(want);
  });

  it("a recipe arg naming a scalar setting is accepted", () => {
    expect(
      problems(
        withChange((m) => m.recipes[0].steps[0].args.push("{setting:mode}"))
      )
    ).toEqual([]);
  });

  it("renderRecipe fills it from the installation's settings, and refuses a missing one", () => {
    const recipe = withChange((m) =>
      m.recipes[0].steps[0].args.push("--root", "{setting:storage}")
    ).recipes[0] as Recipe;
    const settingsDeclaration = settingsDeclarationOf(RECORDER);
    const steps = renderRecipe(
      recipe,
      {},
      {
        workdir: "/tmp/w",
        settings: { storage: "/Volumes/Rec" },
        settingsDeclaration,
      }
    );
    expect(steps[0]!.args).toEqual(["--list-apps", "--root", "/Volumes/Rec"]);
    expect(() =>
      renderRecipe(recipe, {}, { workdir: "/tmp/w", settingsDeclaration })
    ).toThrow(/no value for the setting storage/);
    // The declaration is how the runner knows a folder: without it, refused.
    expect(() =>
      renderRecipe(
        recipe,
        {},
        { workdir: "/tmp/w", settings: { storage: "/Volumes/Rec" } }
      )
    ).toThrow(/the setting storage is not declared/);
  });

  it("renderRecipe expands a folder in the home folder with the runner's home, in the same pass", () => {
    const recipe = withChange((m) =>
      m.recipes[0].steps[0].args.push("{setting:storage}")
    ).recipes[0] as Recipe;
    const run = (storage: string, home?: string) =>
      renderRecipe(
        recipe,
        {},
        {
          workdir: "/tmp/w",
          settings: { storage },
          settingsDeclaration: settingsDeclarationOf(RECORDER),
          ...(home ? { home } : {}),
        }
      )[0]!.args.at(-1);
    expect(run("~/Movies/Rec", "/Users/ada")).toBe("/Users/ada/Movies/Rec");
    expect(run("{home}/Movies/Rec", "/Users/ada")).toBe(
      "/Users/ada/Movies/Rec"
    );
    expect(run("/Volumes/Rec")).toBe("/Volumes/Rec");
    expect(() => run("~/Movies/Rec")).toThrow(/the runner gives its home/);
  });
});

describe("a login item is user-level, pinned, and declared where it runs", () => {
  const cases: Array<[string, (m: Record<string, any>) => void, RegExp]> = [
    [
      "a program the install does not pin",
      (m) => (m.loginItem.darwin.program = "ffmpeg"),
      /pin it in install.darwin.bins/,
    ],
    [
      "a declared name (another program's LaunchAgent)",
      (m) => (m.loginItem.darwin.name = "com.apple.Finder"),
      /name is not declared: it is live\.synap\.tool\.<capabilityKey>/,
    ],
    [
      "{workdir} in its args (a login item outlives one job)",
      (m) => m.loginItem.darwin.args.push("{workdir}/spool"),
      /exists only while one job runs/,
    ],
    [
      "{fixture} in its args",
      (m) => m.loginItem.darwin.args.push("{fixture}"),
      /exists only while one job runs/,
    ],
    [
      "a control character in a declared arg",
      (m) => m.loginItem.darwin.args.push("--x\nExecStartPre=/bin/sh"),
      /control characters/,
    ],
    [
      "a key asking for root (strict)",
      (m) => (m.loginItem.darwin.user = "root"),
      /user|Unrecognized/,
    ],
    [
      "a Windows login item (not supported)",
      (m) => (m.loginItem.win32 = { ...m.loginItem.darwin }),
      /win32|Unrecognized/,
    ],
    [
      "a system its placement does not list",
      (m) => (m.loginItem.linux = { ...m.loginItem.darwin }),
      /loginItem.linux is never used/,
    ],
    [
      "on a service",
      (m) => {
        delete m.install;
        delete m.verify;
        delete m.recipes;
        delete m.settings.fields[0].choicesFrom;
        m.settings.fields[0].options = [{ value: "Safari" }];
        m.placement = {
          runsOn: ["computer"],
          platforms: [{ os: "linux" }],
          requires: { runtimes: { docker: ">=24" } },
        };
        m.services = [
          {
            id: "rec",
            image: `rec@sha256:${"b".repeat(64)}`,
            limits: { cpus: 1, memoryMb: 256, diskMb: 1024 },
          },
        ];
      },
      /a service runs in containers, drop loginItem/,
    ],
  ];
  it.each(cases)("%s is refused", (_name, change, want) => {
    expect(problems(withChange(change)).join("\n")).toMatch(want);
  });
});

describe("post-install steps keep the act ask's bounds", () => {
  const cases: Array<[string, (m: Record<string, any>) => void, RegExp]> = [
    [
      "eight steps",
      (m) =>
        (m.postInstall.darwin.steps = Array.from(
          { length: 8 },
          (_, i) => `Step ${i}`
        )),
      /7/,
    ],
    [
      "a step of 201 characters",
      (m) => (m.postInstall.darwin.steps[0] = "x".repeat(201)),
      /200/,
    ],
    [
      "an http page",
      (m) => (m.postInstall.darwin.url = "http://synap.live/help"),
      /https/,
    ],
    [
      "a system its placement does not list",
      (m) => (m.postInstall.linux = { steps: ["Log out and in again."] }),
      /postInstall.linux is never used/,
    ],
  ];
  it.each(cases)("%s is refused", (_name, change, want) => {
    expect(problems(withChange(change)).join("\n")).toMatch(want);
  });
});

describe("resolveSettings: the values an installation keeps", () => {
  const decl = settingsDeclarationOf(RECORDER)!;

  it("fills the defaults and keeps what is given", () => {
    expect(
      resolveSettings(decl, { storage: "~/Movies/Synap", apps: ["Safari"] })
    ).toEqual({
      ok: true,
      values: {
        apps: ["Safari"],
        storage: "~/Movies/Synap",
        mode: "all",
        spoolLimitMb: 5000,
      },
    });
  });

  it("names every problem: a required value missing, an unknown key, a wrong type, a bound", () => {
    const out = resolveSettings(decl, {
      quality: "high",
      mode: "everything",
      spoolLimitMb: 100,
      apps: [42],
    });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.problems.map((p) => p.key).sort()).toEqual(
      ["apps", "mode", "quality", "spoolLimitMb", "storage"].sort()
    );
    expect(out.problems.find((p) => p.key === "storage")!.message).toBe(
      "Storage folder is required"
    );
  });

  it("refuses a folder that is relative or climbs with ..", () => {
    for (const storage of ["Movies/Synap", "/Volumes/x/../../etc", ""])
      expect(resolveSettings(decl, { storage }).ok, storage).toBe(false);
    for (const storage of ["/Volumes/Rec", "~/Movies", "{home}/Movies"])
      expect(resolveSettings(decl, { storage }).ok, storage).toBe(true);
  });

  it("an update merges over the kept values; null clears back to the default", () => {
    const kept = { storage: "/Volumes/A", mode: "buffer", spoolLimitMb: 2000 };
    expect(resolveSettings(decl, { storage: "/Volumes/B" }, kept)).toEqual({
      ok: true,
      values: { storage: "/Volumes/B", mode: "buffer", spoolLimitMb: 2000 },
    });
    expect(resolveSettings(decl, { mode: null }, kept)).toEqual({
      ok: true,
      values: { storage: "/Volumes/A", mode: "all", spoolLimitMb: 2000 },
    });
  });

  it("drops a kept key the declaration no longer has", () => {
    expect(
      resolveSettings(decl, {}, { storage: "/Volumes/A", legacy: 1 })
    ).toMatchObject({ ok: true, values: { storage: "/Volumes/A" } });
  });

  it("with no declaration, any value given is refused and nothing is kept", () => {
    expect(resolveSettings(null, {})).toEqual({ ok: true, values: {} });
    expect(resolveSettings(null, { storage: "/x" }).ok).toBe(false);
  });

  it("checks a list of objects field by field", () => {
    const objects = settingsDeclarationOf(
      withChange((m) =>
        m.settings.fields.push({
          key: "rules",
          label: "Rules",
          type: "list",
          items: {
            type: "object",
            fields: [
              { key: "app", label: "App", type: "text", required: true },
              {
                key: "keepDays",
                label: "Keep days",
                type: "number",
                default: 7,
              },
            ],
          },
        })
      )
    )!;
    expect(
      resolveSettings(objects, { storage: "/x", rules: [{ app: "Safari" }] }).ok
    ).toBe(true);
    const bad = resolveSettings(objects, {
      storage: "/x",
      rules: [{ keepDays: "a week" }],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok)
      expect(bad.problems[0]!.message).toMatch(/item 1: app is required/);
  });
});

describe("a setting's value never carries a newline, never reads as an option", () => {
  const decl = settingsDeclarationOf(RECORDER)!;
  /** The recorder with a free-text setting its login item passes on. */
  const tagged = withChange((m) => {
    m.settings.fields.push({
      key: "tag",
      label: "Tag",
      type: "text",
      default: "main",
    });
    m.settings.fields.push({ key: "note", label: "Note", type: "text" });
    m.loginItem.darwin.args.push("--tag", "{setting:tag}");
  });

  it("a control character is refused in every scalar: text, choice from the computer, folder, list item, sub-field", () => {
    const objects = settingsDeclarationOf(
      withChange((m) =>
        m.settings.fields.push({
          key: "rules",
          label: "Rules",
          type: "list",
          items: {
            type: "object",
            fields: [{ key: "app", label: "App", type: "text" }],
          },
        })
      )
    )!;
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ storage: "/Volumes/a\nb" }, "storage"],
      [{ storage: "/Volumes/a\u007fb" }, "storage"],
      [{ storage: "/x", apps: ["Safari\nExecStartPre=/bin/sh"] }, "apps"],
      [{ storage: "/x", rules: [{ app: "a\tb" }] }, "rules"],
    ];
    for (const [given, key] of cases) {
      const out = resolveSettings(objects, given);
      expect(out.ok, JSON.stringify(given)).toBe(false);
      if (!out.ok) expect(out.problems.map((p) => p.key)).toEqual([key]);
    }
    const text = resolveSettingsFor(tagged, {
      storage: "/x",
      note: "line\nExecStartPre=/bin/sh",
    });
    expect(text.ok).toBe(false);
    if (!text.ok) expect(text.problems[0]!.message).toMatch(/control/);
  });

  it("a choice from the computer is a string of at most 200 characters", () => {
    expect(
      resolveSettings(decl, { storage: "/x", apps: ["a".repeat(200)] }).ok
    ).toBe(true);
    expect(
      resolveSettings(decl, { storage: "/x", apps: ["a".repeat(201)] }).ok
    ).toBe(false);
  });

  it('a value a placeholder names may not start with "-"; one no placeholder names may', () => {
    expect([...settingPlaceholderKeys(tagged)].sort()).toEqual(
      ["mode", "storage", "tag"].sort()
    );
    const dash = resolveSettingsFor(tagged, { storage: "/x", tag: "--evil" });
    expect(dash.ok).toBe(false);
    if (!dash.ok)
      expect(dash.problems).toEqual([
        { key: "tag", message: expect.stringMatching(/cannot start with "-"/) },
      ]);
    expect(
      resolveSettingsFor(tagged, { storage: "/x", note: "-not an argument" }).ok
    ).toBe(true);
  });

  it("the computer's fill refuses them too, whatever reached it", () => {
    const settings = {
      declaration: settingsDeclarationOf(tagged),
      values: { storage: "~/Rec", mode: "all", tag: "-x" },
    };
    expect(() =>
      fillComputerText("{setting:tag}", {
        placeholders: { home: "/Users/ada" },
        settings,
      })
    ).toThrow(/starts with "-"/);
    expect(() =>
      fillComputerText("{setting:tag}", {
        placeholders: { home: "/Users/ada" },
        settings: { ...settings, values: { tag: "a\nb" } },
      })
    ).toThrow(/control character/);
  });

  it("a required text refuses an empty value", () => {
    const req = settingsDeclarationOf(
      withChange((m) =>
        m.settings.fields.push({
          key: "label",
          label: "Label",
          type: "text",
          required: true,
        })
      )
    )!;
    expect(resolveSettings(req, { storage: "/x", label: "" }).ok).toBe(false);
    expect(resolveSettings(req, { storage: "/x", label: "  " }).ok).toBe(false);
    expect(resolveSettings(req, { storage: "/x", label: "Desk" }).ok).toBe(
      true
    );
  });

  it("a folder too broad for a read-write grant is refused", () => {
    for (const storage of [
      "/",
      "~",
      "~/",
      "{home}",
      "/Users",
      "/Users/",
      "/home",
      "C:\\",
    ])
      expect(resolveSettings(decl, { storage }).ok, storage).toBe(false);
    for (const storage of ["/Users/ada/Rec", "~/Rec", "/home/ada/rec"])
      expect(resolveSettings(decl, { storage }).ok, storage).toBe(true);
  });
});

describe("a setting is never a secret, and a placeholder always has a value", () => {
  const cases: Array<[string, (m: Record<string, any>) => void, RegExp]> = [
    [
      "a key named like a credential",
      (m) =>
        m.settings.fields.push({
          key: "apiToken",
          label: "Token",
          type: "text",
        }),
      /named like a credential/,
    ],
    [
      "a label named like a credential",
      (m) =>
        m.settings.fields.push({
          key: "login",
          label: "Password",
          type: "text",
        }),
      /named like a credential/,
    ],
    [
      "a sub-field named like a credential",
      (m) =>
        m.settings.fields.push({
          key: "accounts",
          label: "Accounts",
          type: "list",
          items: {
            type: "object",
            fields: [{ key: "secret", label: "Secret", type: "text" }],
          },
        }),
      /named like a credential/,
    ],
    [
      "a required choice from the computer with no default",
      (m) => (m.settings.fields[0].required = true),
      /listed by the computer only once the tool is installed/,
    ],
    [
      "a placeholder naming an optional setting with no default",
      (m) => {
        m.settings.fields[1].required = false;
      },
      /names an optional setting with no default/,
    ],
  ];
  it.each(cases)("%s is refused", (_name, change, want) => {
    expect(problems(withChange(change)).join("\n")).toMatch(want);
  });

  it("a required choice from the computer WITH a default, or an optional one, is accepted", () => {
    expect(
      problems(
        withChange((m) => {
          m.settings.fields[0].required = true;
          m.settings.fields[0].default = ["Safari"];
        })
      )
    ).toEqual([]);
  });
});

describe("resolveSettings reads only the keys it was given", () => {
  it("a key named like an Object method is not 'given' by the prototype", () => {
    const decl = settingsDeclarationOf(
      withChange((m) =>
        m.settings.fields.push({
          key: "toString",
          label: "Shown as",
          type: "text",
          default: "plain",
        })
      )
    )!;
    expect(resolveSettings(decl, { storage: "/x" })).toMatchObject({
      ok: true,
      values: { toString: "plain" },
    });
  });

  it("fills a list of objects' sub-field defaults, like a top-level field's", () => {
    const decl = settingsDeclarationOf(
      withChange((m) =>
        m.settings.fields.push({
          key: "rules",
          label: "Rules",
          type: "list",
          items: {
            type: "object",
            fields: [
              { key: "app", label: "App", type: "text", required: true },
              {
                key: "keepDays",
                label: "Keep days",
                type: "number",
                default: 7,
              },
            ],
          },
        })
      )
    )!;
    expect(
      resolveSettings(decl, { storage: "/x", rules: [{ app: "Safari" }] })
    ).toMatchObject({
      ok: true,
      values: { rules: [{ app: "Safari", keepDays: 7 }] },
    });
  });
});

describe("a stored block that fails the contract is a loud refusal, never 'none'", () => {
  const broken = withChange((m) => {
    m.settings.fields[1].key = "storage-folder";
    m.postInstall.darwin.steps = [];
    m.loginItem.darwin.restart = "sometimes";
  });
  it("settings", () => {
    expect(() => settingsDeclarationOf(broken)).toThrow(ComputerBlockError);
    expect(() => resolveSettingsFor(broken, {})).toThrow(/settings block/);
  });
  it("post-install", () => {
    expect(() => postInstallFor(broken, "darwin")).toThrow(/postInstall block/);
  });
  it("login item", () => {
    expect(() => loginItemFor(broken, "darwin")).toThrow(/loginItem block/);
  });
  it("absent is still none", () => {
    const none = withChange((m) => {
      delete m.settings;
      delete m.postInstall;
      delete m.loginItem;
    });
    expect(settingsDeclarationOf(none)).toBeNull();
    expect(postInstallFor(none, "darwin")).toBeNull();
    expect(loginItemFor(none, "darwin")).toBeNull();
    expect(rawSettingsVersion(none)).toBeNull();
    expect(rawSettingsVersion(broken)).toBe(2);
  });
});

describe("the login item's name is the capability's, and its args are filled in one pass", () => {
  it("is live.synap.tool.<capabilityKey>, or nothing when the key cannot name one", () => {
    expect(loginItemName("screen-recorder")).toBe(
      "live.synap.tool.screen-recorder"
    );
    expect(loginItemName("Screen Recorder")).toBeNull();
    expect(loginItemName("-x")).toBeNull();
  });

  it("fills settings and computer placeholders together: a value's braces are never read again", () => {
    const item = loginItemFor(RECORDER, "darwin")!;
    const ctx = {
      placeholders: { home: "/Users/ada", tools: "/Users/ada/.synap/tools" },
      settings: {
        declaration: settingsDeclarationOf(RECORDER),
        values: { storage: "~/Rec", mode: "all" },
      },
    };
    expect(item.args!.map((a) => fillComputerText(a, ctx))).toEqual([
      "--spool",
      "/Users/ada/Rec",
      "--mode",
      "all",
    ]);
    expect(fillComputerText("{setting:storage}/spool", ctx)).toBe(
      "/Users/ada/Rec/spool"
    );
    expect(() => fillComputerText("{nope}", ctx)).toThrow(
      /no value for \{nope\}/
    );
  });

  it("expandHome replaces only the home forms", () => {
    expect(expandHome("~", "/Users/ada")).toBe("/Users/ada");
    expect(expandHome("{home}/x", "/Users/ada/")).toBe("/Users/ada/x");
    expect(expandHome("/Volumes/~x", "/Users/ada")).toBe("/Volumes/~x");
    expect(expandHome("~ada/x", "/Users/ada")).toBe("~ada/x");
  });
});

describe("helpers that must not trip their callers", () => {
  it("SETTING_PLACEHOLDER is safe for .test (not global); the pattern factory is fresh", () => {
    expect(SETTING_PLACEHOLDER.global).toBe(false);
    expect(SETTING_PLACEHOLDER.test("{setting:x}")).toBe(true);
    expect(SETTING_PLACEHOLDER.test("{setting:x}")).toBe(true);
    expect(settingPlaceholderPattern()).not.toBe(settingPlaceholderPattern());
  });

  it("a tool state's since is an ISO date-time", () => {
    expect(
      HostToolStateSchema.safeParse({ state: "stopped", since: "yesterday" })
        .success
    ).toBe(false);
    expect(
      HostToolStateSchema.safeParse({
        state: "stopped",
        since: "2026-12-04T10:00:00Z",
      }).success
    ).toBe(true);
  });
});
