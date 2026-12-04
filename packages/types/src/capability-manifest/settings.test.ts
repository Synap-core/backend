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
  pickComputerSpec,
  postInstallFor,
  renderRecipe,
  resolveSettings,
  settingsDeclarationOf,
  settingsVersion,
  type Recipe,
} from "./index.js";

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
    const steps = renderRecipe(
      recipe,
      {},
      { workdir: "/tmp/w", settings: { storage: "/Volumes/Rec" } }
    );
    expect(steps[0]!.args).toEqual(["--list-apps", "--root", "/Volumes/Rec"]);
    expect(() => renderRecipe(recipe, {}, { workdir: "/tmp/w" })).toThrow(
      /no value for the setting storage/
    );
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
      "a name that is not reverse-DNS",
      (m) => (m.loginItem.darwin.name = "Synap Recorder"),
      /reverse-DNS/,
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
