/**
 * The install flow's pure model: every declared setting type has a control,
 * the draft a form holds and what it sends, problems by field, the consent
 * for one computer's system, and an installation's notes and mark. Each
 * case names what it rules out.
 */
import { describe, expect, it } from "vitest";
import {
  SETTING_TYPES,
  type SettingsDeclaration,
} from "@synap-core/types/capability-manifest";
import { DECL, row } from "./test-fixtures";
import { settingsToFormSpec } from "@synap-core/types/capability-manifest";
import {
  afterAnswer,
  choicesNote,
  foldedKeys,
  consentFor,
  folderAccessOf,
  folderHolding,
  formRows,
  freeSpaceFor,
  initialDraft,
  installationMarkToken,
  installationNotes,
  problemsByField,
  sameSetting,
  settingsToSend,
  sizeCeiling,
  subFieldShown,
  type InstallConsent,
  type LocationTarget,
} from "./model";

const rowsByKey = () =>
  Object.fromEntries(
    formRows(DECL).map((r) =>
      r.kind === "field"
        ? [r.field.key, r.field.type]
        : [r.setting.key, "objectList"]
    )
  );
const formField = (key: string) => {
  const r = formRows(DECL).find(
    (x) => x.kind === "field" && x.field.key === key
  );
  if (r?.kind !== "field") throw new Error(`no form field ${key}`);
  return r.field;
};

describe("formRows — every setting is a field of the ONE form vocabulary", () => {
  // Derived from the contract's own list: a new type fails here first.
  it("the fixture covers each SETTING_TYPES member", () => {
    const covered = new Set(DECL.fields.map((f) => f.type));
    expect([...covered].sort()).toEqual([...SETTING_TYPES].sort());
  });

  // Rules out: pod admin mapping a setting to a control itself (a second
  // vocabulary). The drawn field IS the shared mapping's, field for field.
  it("draws exactly the fields settingsToFormSpec makes, in declaration order", () => {
    const drawn = formRows(DECL).flatMap((r) =>
      r.kind === "field" ? [r.field] : []
    );
    expect(drawn).toEqual(settingsToFormSpec(DECL).spec.fields);
    expect(
      formRows(DECL).map((r) =>
        r.kind === "field" ? r.field.key : r.setting.key
      )
    ).toEqual(DECL.fields.map((f) => f.key));
  });

  it("maps each shape to its form type; a list of objects stays an object list", () => {
    expect(rowsByKey()).toEqual({
      apps: "tags",
      storage: "text",
      mode: "enum",
      spoolLimitMb: "number",
      label: "text",
      paused: "boolean",
      screen: "enum",
      kinds: "tags",
      rules: "objectList",
      keepFree: "size",
      buffer: "duration",
      front: "app",
      storeOn: "computer-folder",
    });
    expect(settingsToFormSpec(DECL).unmapped).toEqual(["rules"]);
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
    expect(choicesNote(formField("screen"), true)).toBe("later");
    expect(choicesNote(formField("screen"), false)).toBe("notYet");
    expect(choicesNote(formField("mode"), true)).toBeNull();
  });
});

const TARGETS: LocationTarget[] = [
  {
    id: "pc-1",
    name: "Studio Mac",
    os: "darwin",
    online: true,
    runnerSeenAt: "2026-12-08T10:00:00.000Z",
    folders: [
      {
        computerId: "pc-1",
        path: "/Users/me/Movies",
        ready: true,
        freeBytes: 120e9,
        totalBytes: 500e9,
        checkedAt: "2026-12-08T09:00:00.000Z",
      },
    ],
  },
  {
    id: "pc-2",
    name: "Library box",
    os: "linux",
    online: false,
    runnerSeenAt: null,
    folders: [
      {
        computerId: "pc-2",
        path: "/data",
        ready: true,
        freeBytes: 40e9,
        totalBytes: 2000e9,
        checkedAt: "2026-12-07T09:00:00.000Z",
      },
      {
        computerId: "pc-2",
        path: "/data/screen",
        ready: true,
        freeBytes: 30e9,
        totalBytes: 2000e9,
        checkedAt: "2026-12-06T09:00:00.000Z",
      },
    ],
  },
];

describe("free space where a size applies", () => {
  const rows = formRows(DECL);
  const start = initialDraft(DECL, null);

  // Rules out: a sub-folder read as unknown, or matched by a mere prefix
  // (`/data-old` is not inside `/data`).
  it("a folder's free space is its nearest reported parent's", () => {
    expect(folderHolding(TARGETS[1], "/data/screen/clips")?.path).toBe(
      "/data/screen"
    );
    expect(folderHolding(TARGETS[1], "/data/other")?.path).toBe("/data");
    expect(folderHolding(TARGETS[1], "/data-old")).toBeNull();
    expect(folderHolding(TARGETS[1], "")).toBeNull();
  });

  it("the location the form names decides; else the computer it installs on", () => {
    const named = {
      ...start,
      storeOn: { computerId: "pc-2", path: "/data/screen/x" },
    };
    expect(freeSpaceFor(rows, named, TARGETS, "pc-1")).toEqual({
      state: "known",
      freeBytes: 30e9,
      path: "/data/screen",
      computerName: "Library box",
      checkedAt: "2026-12-06T09:00:00.000Z",
    });
    // A form with no location: the computer it installs on.
    const noLocation = formRows({
      version: 2,
      fields: DECL.fields.filter((f) => f.type !== "location"),
    });
    expect(freeSpaceFor(noLocation, start, TARGETS, "pc-1")).toEqual({
      state: "known",
      freeBytes: 120e9,
      path: "/Users/me/Movies",
      computerName: "Studio Mac",
      checkedAt: "2026-12-08T09:00:00.000Z",
    });
  });

  // Rules out: a blank location answered with the install computer's disk
  // (the data goes to the location, which may be another computer).
  it("a form whose location is still blank: unknown, never the install computer's disk", () => {
    expect(freeSpaceFor(rows, start, TARGETS, "pc-1")).toEqual({
      state: "unknown",
    });
    const computerOnly = {
      ...start,
      storeOn: { computerId: "pc-1", path: "" },
    };
    expect(freeSpaceFor(rows, computerOnly, TARGETS, "pc-1")).toEqual({
      state: "unknown",
    });
  });

  // Rules out: a macOS folder typed in another case read as unknown (the
  // disk ignores case), and Linux folded the same way (it does not).
  it("on macOS a folder matches whatever its case; on Linux it does not", () => {
    expect(folderHolding(TARGETS[0], "/users/ME/movies/clips")?.path).toBe(
      "/Users/me/Movies"
    );
    expect(folderHolding(TARGETS[1], "/DATA/screen")).toBeNull();
  });

  // Rules out: "not read" folded into "no free space" or "no computer" (an
  // EMPTY answer and a FAILED read are different facts).
  it("computers not read is unread; read with no folder check is unknown", () => {
    expect(freeSpaceFor(rows, start, null, "pc-1")).toEqual({
      state: "unread",
    });
    expect(freeSpaceFor(rows, start, [], "pc-1")).toEqual({
      state: "unknown",
    });
    expect(
      freeSpaceFor(rows, start, [{ ...TARGETS[0], folders: [] }], "pc-1")
    ).toEqual({ state: "unknown" });
  });

  // Rules out: a slider whose end ignores the disk (a keep-free larger than
  // the free space stops the tool at once) or ignores the declared max.
  it("the slider's end is the declared max capped by the free space, in the unit", () => {
    const keepFree = formField("keepFree");
    const known = {
      state: "known" as const,
      freeBytes: 30e9,
      path: "/data",
      computerName: "x",
      checkedAt: "2026-12-07T09:00:00.000Z",
    };
    expect(sizeCeiling(keepFree, known)).toBe(30);
    expect(sizeCeiling(keepFree, { state: "unknown" })).toBeNull();
    const capped = {
      ...keepFree,
      constraints: { ...keepFree.constraints, max: 10e9 },
    };
    expect(sizeCeiling(capped, known)).toBe(10);
    expect(sizeCeiling(capped, { state: "unread" })).toBe(10);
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
      apps: [],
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
    expect(d.apps).toEqual(["Safari", "Mail"]);
    expect(d.rules).toEqual([{ app: "Mail", keep: true }]);
  });

  // Rules out: an empty field sent as "" (the pod would refuse it, or store
  // it over the default), and an untouched default or boolean sent at all.
  it("a first install sends only what the person changed, typed", () => {
    const start = initialDraft(DECL, null);
    const d = {
      ...start,
      storage: "~/Rec",
      apps: ["Safari", "", " Mail "],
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

  // Rules out: a kept row missing a sub-field drawn blank (or a switch
  // off) where a new row starts at the sub-field's default.
  it("a kept row's missing sub-field starts at its default, booleans included", () => {
    const decl: SettingsDeclaration = {
      version: 2,
      fields: [
        {
          key: "rules",
          label: "Rules",
          type: "list",
          items: {
            type: "object",
            fields: [
              { key: "app", label: "App", type: "text", default: "Mail" },
              { key: "keep", label: "Keep", type: "boolean", default: true },
            ],
          },
        },
      ],
    };
    const d = initialDraft(decl, {
      rules: [{}, { app: "Notes", keep: false }],
    });
    expect(d.rules).toEqual([
      { app: "Mail", keep: true },
      { app: "Notes", keep: false },
    ]);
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

  // Rules out: a planned install sitting with nothing explaining it (the
  // founder's first screen-recorder install, 9 Dec 2026).
  it("a planned install that waits: the pod's why comes first", () => {
    const text =
      "Installs from the pod is on for Studio Mac, but its key does not carry it yet: turn the switch off and on again in pod admin › Computers, or reconnect the computer.";
    const r = row({
      status: "planned",
      health: null,
      statusDetail: "screen-recorder needs settings",
      waiting: { reason: "INSTALLS_KEY_MISSING", text, since: null },
    });
    expect(installationNotes(r)).toEqual([
      { kind: "waiting", text },
      { kind: "statusDetail", text: "screen-recorder needs settings" },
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

// Rules out: the recorder's Apps list (what it records, a privacy choice)
// hidden behind "more settings" with fps because it has a default.
describe("foldedKeys keeps what the tool works on in view", () => {
  it("over budget, a list of rows and a location stay; scalars with a default fold", () => {
    const decl: SettingsDeclaration = {
      version: 2,
      fields: DECL.fields.map((f) =>
        f.key === "rules" ? { ...f, default: [{ app: "com.apple.mail" }] } : f
      ),
    };
    const rows = formRows(decl);
    const draft = initialDraft(decl, null);
    const defaults = settingsToFormSpec(decl).initial;
    expect(defaults).toHaveProperty("rules");
    const folded = foldedKeys(
      rows,
      draft,
      freeSpaceFor(rows, draft, [], null),
      defaults
    );
    expect(folded.has("mode")).toBe(true);
    expect(folded.has("rules")).toBe(false);
    expect(folded.has("storeOn")).toBe(false);
  });
});

// Rules out: the title filter drawn on every row (Claude, Mail) while the
// app's choices are not known, and a kept title hidden.
describe("subFieldShown (showWhen, display only)", () => {
  const subs = [
    {
      key: "app",
      label: "App",
      type: "app" as const,
      options: [
        { value: "com.apple.mail" },
        { value: "com.google.Chrome", tags: ["browser"] },
      ],
    },
    {
      key: "titleEndsWith",
      label: "Title ends with",
      type: "text" as const,
      showWhen: { field: "app", tag: "browser" },
    },
  ];
  // The app sub-field as pod admin draws a `choicesFrom` one: typed, no options.
  const { options: _known, ...appTyped } = subs[0]!;
  const typed = [appTyped, subs[1]!];
  const title = subs[1]!;

  it("a known option: shown only when it carries the tag", () => {
    expect(subFieldShown(title, { app: "com.google.Chrome" }, subs)).toBe(true);
    expect(subFieldShown(title, { app: "com.apple.mail" }, subs)).toBe(false);
  });

  it("choices not known: shown only for a row that already holds a title", () => {
    expect(subFieldShown(title, { app: "com.apple.mail" }, typed)).toBe(false);
    expect(subFieldShown(title, { app: "" }, typed)).toBe(false);
    expect(
      subFieldShown(
        title,
        { app: "default-browser", titleEndsWith: "Gmail" },
        typed
      )
    ).toBe(true);
  });
});
