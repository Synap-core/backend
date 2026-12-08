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
  afterAnswer,
  choicesNote,
  consentFor,
  fieldControl,
  folderAccessOf,
  initialDraft,
  installationMarkToken,
  installationNotes,
  problemsByField,
  sameSetting,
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
      keepFree: "size",
      buffer: "duration",
      front: "choice",
      storeOn: "computerFolder",
    });
  });

  // Rules out: a size typed in bytes, a duration in seconds, a location sent
  // half-filled (the pod would refuse it, or store a computer with no folder).
  it("a size is typed in GB and sent in bytes, a duration in minutes and sent in seconds, a location only whole", () => {
    const start = initialDraft(DECL, null);
    expect(start).toMatchObject({
      keepFree: "5",
      buffer: "30",
      storeOn: { computerId: "", path: "" },
    });
    const half = { ...start, storeOn: { computerId: "pc-2", path: "" } };
    expect(settingsToSend(DECL, half, start, null)).toEqual({});
    const d = {
      ...start,
      keepFree: "2.5",
      buffer: "90",
      storeOn: { computerId: "pc-2", path: " /data/screen-library " },
    };
    expect(settingsToSend(DECL, d, start, null)).toEqual({
      keepFree: 2_500_000_000,
      buffer: 5400,
      storeOn: { computerId: "pc-2", path: "/data/screen-library" },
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
  // it over the default), and an untouched default or boolean sent at all.
  it("a first install sends only what the person changed, typed", () => {
    const start = initialDraft(DECL, null);
    const d = {
      ...start,
      storage: "~/Rec",
      apps: "Safari\n\n Mail ",
      kinds: ["video"],
      rules: [{ app: "Mail", keep: false }],
    };
    expect(settingsToSend(DECL, d, start, null)).toEqual({
      apps: ["Safari", "Mail"],
      storage: "~/Rec",
      kinds: ["video"],
      rules: [{ app: "Mail", keep: false }],
    });
  });

  it("an untouched first install sends nothing: no boolean, no default", () => {
    const start = initialDraft(DECL, null);
    expect(settingsToSend(DECL, { ...start }, start, null)).toEqual({});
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
    const start = initialDraft(DECL, kept);
    const d = { ...start, mode: "buffer", label: "", kinds: [] };
    expect(settingsToSend(DECL, d, start, kept)).toEqual({
      mode: "buffer",
      label: null,
      kinds: null,
    });
  });

  // Rules out: Save enabled on a tool opened and left as it was, because
  // its object list or its defaults read back in another shape.
  it("an installed tool opened and left as it was sends nothing", () => {
    const kept = {
      apps: ["Safari"],
      storage: "~/Rec",
      // keys in another order than the declaration, a sub-field missing
      rules: [{ keep: true, app: "Mail" }, { app: "Notes" }],
    };
    const start = initialDraft(DECL, kept);
    expect(settingsToSend(DECL, { ...start }, start, kept)).toEqual({});
    // A row edited and put back, its keys now in the other order: the same.
    const back = {
      ...start,
      rules: [
        { app: "Mail", keep: true },
        { keep: false, app: "Notes" },
      ],
    };
    expect(settingsToSend(DECL, back, start, kept)).toEqual({});
  });

  it("values compare whatever the key order", () => {
    expect(
      sameSetting({ a: 1, b: [{ x: 1, y: 2 }] }, { b: [{ y: 2, x: 1 }], a: 1 })
    ).toBe(true);
    expect(sameSetting([{ x: 1 }], [{ x: 2 }])).toBe(false);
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

describe("afterAnswer — what an install answer reloads and says", () => {
  const refused = (code: string, addedToPod = false) =>
    ({
      status: "refused",
      code,
      reason: null,
      error: "why",
      problems: [],
      addedToPod,
    }) as never;

  // Rules out: a card that keeps showing a definition the pod no longer
  // installs (consent bound to what is installed).
  it("a definition that moved reloads the card and says to read it again", () => {
    expect(afterAnswer(refused("DEFINITION_CHANGED"))).toEqual({
      reload: ["installations"],
      say: "changed",
    });
  });

  // Rules out: "nothing changed" said after the tool was added to the pod.
  it("added to the pod, then refused: the pod's copy reloads, and it is said", () => {
    expect(afterAnswer(refused("CANNOT_INSTALL", true))).toEqual({
      reload: ["installations", "marketplace", "capabilities"],
      say: "addedNotInstalled",
    });
  });

  it("a plain refusal reloads nothing; problems point at the fields", () => {
    expect(afterAnswer(refused("CANNOT_INSTALL"))).toEqual({
      reload: [],
      say: "refused",
    });
    expect(afterAnswer(refused("INVALID_SETTINGS")).say).toBe("fixFields");
  });

  it("applied: the installations reload (and the pod's copy when added)", () => {
    expect(
      afterAnswer({
        status: "approved",
        installationId: "i",
        jobId: null,
        addedToPod: true,
      } as never).reload
    ).toEqual(["installations", "marketplace", "capabilities"]);
  });
});
