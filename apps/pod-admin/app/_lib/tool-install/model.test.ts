/**
 * The install flow's pure model: every declared setting type has a control,
 * the draft a form holds and what it sends, problems by field, the consent
 * for one computer's system, and an installation's notes and mark. Each
 * case names what it rules out.
 */
import { describe, expect, it } from "vitest";
import { SETTING_TYPES } from "@synap-core/types/capability-manifest";
import { DECL, row } from "./test-fixtures";
import {
  choicesNote,
  consentFor,
  fieldControl,
  folderAccessOf,
  initialDraft,
  installationMarkToken,
  installationNotes,
  problemsByField,
  settingsToSend,
  type InstallConsent,
} from "./model";

const field = (key: string) => DECL.fields.find((f) => f.key === key)!;

describe("fieldControl — every setting type is drawn", () => {
  // Derived from the contract's own list: a new type fails here first.
  it("covers each SETTING_TYPES member with at least one control", () => {
    const covered = new Set(DECL.fields.map((f) => f.type));
    expect([...covered].sort()).toEqual([...SETTING_TYPES].sort());
    for (const f of DECL.fields) expect(fieldControl(f)).toBeTruthy();
  });

  it("maps each shape to its control", () => {
    expect(
      Object.fromEntries(DECL.fields.map((f) => [f.key, fieldControl(f)]))
    ).toEqual({
      apps: "typedChoiceList",
      storage: "folder",
      mode: "choice",
      spoolLimitMb: "number",
      label: "text",
      paused: "switch",
      screen: "typedChoice",
      kinds: "choiceList",
      rules: "objectList",
    });
  });

  // Rules out: a choicesFrom field drawn as an empty dropdown on the first
  // install (the computer lists choices only once the tool is installed).
  it("a choicesFrom field is typed, with a note that differs first and later", () => {
    expect(choicesNote(field("screen"), true)).toBe("later");
    expect(choicesNote(field("screen"), false)).toBe("notYet");
    expect(choicesNote(field("mode"), true)).toBeNull();
  });
});

describe("the draft and what is sent", () => {
  it("a first install starts from the defaults, a field with none empty", () => {
    const d = initialDraft(DECL, null);
    expect(d).toMatchObject({
      storage: "",
      mode: "all",
      spoolLimitMb: "5000",
      paused: false,
      screen: "main",
      apps: "",
      kinds: [],
      rules: [],
    });
  });

  it("an edit starts from what the installation keeps", () => {
    const d = initialDraft(DECL, {
      storage: "~/Rec",
      apps: ["Safari", "Mail"],
      rules: [{ app: "Mail", keep: true }],
    });
    expect(d.storage).toBe("~/Rec");
    expect(d.apps).toBe("Safari\nMail");
    expect(d.rules).toEqual([{ app: "Mail", keep: true }]);
  });

  // Rules out: an empty field sent as "" (the pod would refuse it, or store
  // it over the default).
  it("a first install sends what was filled, typed, and nothing for an empty field", () => {
    const d = {
      ...initialDraft(DECL, null),
      storage: "~/Rec",
      apps: "Safari\n\n Mail ",
      kinds: ["video"],
      rules: [{ app: "Mail", keep: false }],
    };
    expect(settingsToSend(DECL, d, null)).toEqual({
      apps: ["Safari", "Mail"],
      storage: "~/Rec",
      mode: "all",
      spoolLimitMb: 5000,
      paused: false,
      screen: "main",
      kinds: ["video"],
      rules: [{ app: "Mail", keep: false }],
    });
  });

  // Rules out: an edit that resends every value, overwriting a change made
  // meanwhile to another key (the contract's settingsAsked rule).
  it("an edit sends only what changed, and a cleared field as null", () => {
    // As the pod keeps them: the defaults resolved in, an empty list kept.
    const kept = {
      storage: "~/Rec",
      mode: "all",
      spoolLimitMb: 5000,
      label: "x",
      paused: false,
      screen: "main",
      kinds: ["audio"],
      rules: [],
    };
    const d = {
      ...initialDraft(DECL, kept),
      mode: "buffer",
      label: "",
      kinds: [],
    };
    expect(settingsToSend(DECL, d, kept)).toEqual({
      mode: "buffer",
      label: null,
      kinds: null,
    });
  });

  it("an untouched edit of a full set sends nothing", () => {
    const kept = {
      apps: ["Safari"],
      storage: "~/Rec",
      mode: "all",
      spoolLimitMb: 5000,
      label: "x",
      paused: true,
      screen: "main",
      kinds: ["audio"],
      rules: [],
    };
    expect(settingsToSend(DECL, initialDraft(DECL, kept), kept)).toEqual({});
  });
});

describe("problemsByField", () => {
  it("puts each problem under its field, and the rest above the form", () => {
    const out = problemsByField(DECL, [
      { key: "storage", message: "Storage folder is required" },
      { key: null, message: "the set is too big" },
      { key: "gone", message: "not a setting" },
    ]);
    expect(out.byKey).toEqual({ storage: ["Storage folder is required"] });
    expect(out.whole).toEqual(["the set is too big", "gone: not a setting"]);
  });
});

const CONSENT: InstallConsent = {
  systems: [
    {
      os: "darwin",
      steps: [
        {
          kind: "download",
          what: "archive",
          from: "example.com/SynapRecorder.zip",
          sizeMb: null,
          pinned: true,
        },
      ],
    },
  ],
  folders: [
    { path: "{setting:storage}", settingKey: "storage", access: "rw" },
    { path: "{home}/Movies", settingKey: null, access: "r" },
  ],
  network: [],
  devices: ["screen"],
  loginItem: {
    name: "live.synap.tool.screen-recorder",
    systems: ["darwin"],
    restart: "on-failure",
  },
  postInstall: [
    {
      os: "darwin",
      steps: ["Open System Settings.", "Turn it on."],
      url: null,
    },
  ],
  problem: null,
};

describe("consentFor — one computer's system", () => {
  it("on macOS: its steps, the folder typed, the login item, the steps after", () => {
    const c = consentFor(CONSENT, "darwin", { storage: "~/Rec" });
    expect(c.steps).toHaveLength(1);
    expect(c.folders).toEqual([
      { path: "~/Rec", access: "rw" },
      { path: "{home}/Movies", access: "r" },
    ]);
    expect(c.loginItem?.name).toBe("live.synap.tool.screen-recorder");
    expect(c.postInstall?.steps).toHaveLength(2);
  });

  // Rules out: the macOS login item and steps shown for a Linux computer.
  it("on Linux: nothing to install said as null, no login item, no steps", () => {
    const c = consentFor(CONSENT, "linux", {});
    expect(c.steps).toBeNull();
    expect(c.loginItem).toBeNull();
    expect(c.postInstall).toBeNull();
    expect(c.folders[0]).toEqual({ path: null, access: "rw" });
  });

  it("the folder access a form shows comes from the consent", () => {
    expect(folderAccessOf(CONSENT, "storage")).toBe("rw");
    expect(folderAccessOf(CONSENT, "label")).toBeNull();
  });
});

describe("an installation's notes and mark", () => {
  it("a healthy running tool has no mark and no note", () => {
    const r = row({
      toolState: {
        state: "running",
        reason: null,
        since: null,
        reportedAt: "x",
      },
    });
    expect(installationMarkToken(r)).toBeNull();
    expect(installationNotes(r)).toEqual([]);
  });

  // Rules out: a stopped tool's reason said twice (it IS the degraded detail).
  it("a stopped tool: degraded mark, its reason once", () => {
    const r = row({
      health: "degraded",
      healthDetail: "It stopped: only 2.8 GB free",
      toolState: {
        state: "stopped",
        reason: "only 2.8 GB free",
        since: null,
        reportedAt: "x",
      },
    });
    expect(installationMarkToken(r)).toBe("degraded");
    expect(installationNotes(r)).toEqual([
      { kind: "tool", state: "stopped", reason: "only 2.8 GB free" },
    ]);
  });

  it("a paused tool: the paused mark and its reason", () => {
    const r = row({
      toolState: {
        state: "paused",
        reason: "turned off by you",
        since: null,
        reportedAt: "x",
      },
    });
    expect(installationMarkToken(r)).toBe("paused");
    expect(installationNotes(r)).toEqual([
      { kind: "tool", state: "paused", reason: "turned off by you" },
    ]);
  });

  it("not installed yet: its lifecycle is the mark; the pod's word comes first", () => {
    const r = row({
      status: "planned",
      health: null,
      statusDetail: "screen-recorder needs settings before it can be installed",
      postInstallProblem: "postInstall: steps is empty",
    });
    expect(installationMarkToken(r)).toBe("planned");
    expect(installationNotes(r).map((n) => n.kind)).toEqual([
      "statusDetail",
      "postInstallProblem",
    ]);
  });
});
