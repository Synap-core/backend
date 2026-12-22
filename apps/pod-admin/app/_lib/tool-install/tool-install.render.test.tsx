/**
 * The one install flow of a tool, RENDERED (react-dom/server) over the real
 * components: the settings form (every field type, problems under their
 * field), the consent (downloads, folders, login item, steps after), the
 * computer picker (a computer that cannot take it, with its why), and the
 * computer page's "Installed here" (health, the tool's own state, the pod's
 * word, EMPTY vs FAILED, and the owner floor). tRPC is a stub; nothing here
 * reaches a pod.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ answers: new Map<string, unknown>() }));

vi.mock("../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => {
            const data = h.answers.get(path);
            return {
              data,
              isLoading: false,
              error: null,
              refetch: () => undefined,
            };
          };
        if (key === "useMutation")
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/marketplace/screen-recorder",
  useRouter: () => ({ push() {}, replace() {} }),
}));

import { CONTROLS, ToolSettingsForm } from "./settings-form";
import { FORM_FIELD_TYPES, type FormField } from "@synap-core/types/form-spec";
import type { SettingsDeclaration } from "@synap-core/types/capability-manifest";
import { ToolConsent } from "./consent";
import { Installer } from "./tool-installer";
import { InstalledHere, InstalledHereBody } from "./installed-here";
import {
  initialDraft,
  type Draft,
  type InstallConsent,
  type LocationTarget,
  type ToolPlacement,
} from "./model";
import { DECL, row } from "./test-fixtures";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");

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
        { kind: "package", manager: "brew", name: "ffmpeg", removes: false },
      ],
    },
  ],
  folders: [{ path: "{setting:storage}", settingKey: "storage", access: "rw" }],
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
      steps: [
        "Open System Settings, then Privacy & Security, then Screen Recording.",
        "Turn on Synap Recorder.",
      ],
      url: "https://synap.live/help/screen-recording",
    },
  ],
  problem: null,
};

describe("ToolSettingsForm — every field type", () => {
  const render = (
    problems: Array<{ key: string | null; message: string }> = []
  ) =>
    text(
      renderToStaticMarkup(
        <ToolSettingsForm
          declaration={DECL}
          draft={initialDraft(DECL, null)}
          onChange={() => undefined}
          problems={problems}
          firstInstall
          consent={CONSENT}
          targets={TARGETS}
          computerId="pc-1"
        />
      )
    );

  // Rules out: a form over the 15-control budget drawn whole at rest, or
  // folding a field the person must fill (required, or no default).
  it("over its budget: what the tool sets by itself waits behind one door", () => {
    const page = render();
    const folded = [
      "mode",
      "spoolLimitMb",
      "paused",
      "screen",
      "keepFree",
      "buffer",
    ];
    for (const f of DECL.fields) {
      if (folded.includes(f.key)) expect(page).not.toContain(f.label);
      else expect(page).toContain(f.label);
    }
    expect(page).toContain("6 more settings");
    // a list of objects: its sub-fields' add button
    expect(page).toContain("Add");
  });

  // Rules out: a refused field hidden behind the door, the person told to
  // fix what they cannot see.
  it("a folded field the pod refused stays in view", () => {
    const page = render([{ key: "mode", message: "Mode is not allowed" }]);
    expect(page).toContain("Mode");
    expect(page).toContain("Mode is not allowed");
    expect(page).toContain("5 more settings");
  });

  it("a form within its budget folds nothing", () => {
    const small: SettingsDeclaration = {
      version: 2,
      fields: DECL.fields.filter((f) =>
        ["storage", "mode", "spoolLimitMb"].includes(f.key)
      ),
    };
    const page = text(
      renderToStaticMarkup(
        <ToolSettingsForm
          declaration={small}
          draft={initialDraft(small, null)}
          onChange={() => undefined}
          firstInstall
          consent={CONSENT}
          targets={TARGETS}
          computerId="pc-1"
        />
      )
    );
    expect(page).toContain("Mode");
    expect(page).toContain("Local spool limit (MB)");
    expect(page).not.toContain("more setting");
  });

  it("a choicesFrom field says its choices appear once installed", () => {
    expect(render()).toContain("Its choices appear once it is installed.");
  });

  it("a folder says what the tool may do there and the folder rules", () => {
    const page = render();
    expect(page).toContain("The tool may read and write in this folder.");
    expect(page).toContain("Never a whole disk or your whole home folder.");
  });

  it("a default is said; a choice's by its option's label", () => {
    const page = text(
      renderToStaticMarkup(
        <ToolSettingsForm
          declaration={{
            version: 2,
            fields: DECL.fields.filter((f) =>
              ["mode", "spoolLimitMb"].includes(f.key)
            ),
          }}
          draft={initialDraft(DECL, null)}
          onChange={() => undefined}
          firstInstall
          consent={null}
          targets={TARGETS}
        />
      )
    );
    expect(page).toContain("Default: 5000");
    expect(page).toContain("Default: Record everything");
  });

  // Rules out: INVALID_SETTINGS shown as one banner the person must map to a field.
  it("each problem sits under its field; the rest above the form", () => {
    const html = renderToStaticMarkup(
      <ToolSettingsForm
        declaration={DECL}
        draft={initialDraft(DECL, null)}
        onChange={() => undefined}
        problems={[
          { key: "storage", message: "Storage folder is required" },
          { key: null, message: "the whole set is wrong" },
        ]}
        firstInstall
        consent={CONSENT}
        targets={TARGETS}
      />
    );
    const page = text(html);
    expect(page).toContain("These settings can’t be saved:");
    expect(page).toContain("the whole set is wrong");
    // The field's message comes after its label and before the next field's.
    const at = page.indexOf("Storage folder is required");
    expect(at).toBeGreaterThan(page.indexOf("Storage folder"));
    expect(at).toBeLessThan(page.indexOf("Label"));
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
    ],
  },
];

/** A tiny PNG as a data URL: an icon the pod accepts. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("the controls — one per member of the shared form vocabulary", () => {
  const draw = (
    decl: SettingsDeclaration,
    over: {
      draft?: Partial<Draft>;
      targets?: LocationTarget[] | null;
      computerId?: string;
      firstInstall?: boolean;
    } = {}
  ) =>
    renderToStaticMarkup(
      <ToolSettingsForm
        declaration={decl}
        draft={{ ...initialDraft(decl, null), ...over.draft } as Draft}
        onChange={() => undefined}
        firstInstall={over.firstInstall ?? true}
        consent={null}
        targets={over.targets === undefined ? TARGETS : over.targets}
        computerId={over.computerId ?? "pc-1"}
      />
    );
  const one = (field: SettingsDeclaration["fields"][number]) =>
    ({ version: 2, fields: [field] }) as SettingsDeclaration;

  // Derived from the vocabulary itself: a type added to FORM_FIELD_TYPES
  // with no control fails here (and the `satisfies` floor fails the build).
  it("every FORM_FIELD_TYPES member has exactly one control", () => {
    expect(Object.keys(CONTROLS).sort()).toEqual([...FORM_FIELD_TYPES].sort());
    for (const type of FORM_FIELD_TYPES)
      expect(typeof CONTROLS[type]).toBe("function");
  });

  // Rules out: a size typed in bytes with no end, or an end that ignores the
  // disk it applies to.
  it("size: a slider and a number in its unit, capped by the free space where it applies", () => {
    const decl = one({
      key: "keepFree",
      label: "Keep free",
      type: "size",
      unit: "GB",
      boundBy: "freeSpace",
      default: 5_000_000_000,
    });
    const html = draw(decl);
    const page = text(html);
    expect(page).toContain("Keep free");
    expect(page).toContain("GB");
    expect(page).toMatch(/free in \/Users\/me\/Movies on Studio Mac/);
    // The slider's end is the free space in GB (120), not unbounded.
    expect(html).toMatch(
      /type="range"[^>]*max="120"|max="120"[^>]*type="range"/
    );
    expect(page).not.toContain("More than the");
    const over = text(draw(decl, { draft: { keepFree: "500" } }));
    expect(over).toContain("More than the");
  });

  // Rules out: an unread list of computers said as "no free space" or a
  // capped slider drawn from nothing.
  it("size: computers not read is said, and no slider is drawn without an end", () => {
    const decl = one({
      key: "keepFree",
      label: "Keep free",
      type: "size",
      boundBy: "freeSpace",
    });
    const html = draw(decl, { targets: null });
    expect(text(html)).toContain("Your computers could not be read here.");
    expect(html).not.toContain('type="range"');
    expect(text(draw(decl, { targets: [] }))).toContain(
      "Free space there is not known yet"
    );
  });

  // Rules out: the "over the free space" warning on a size the free space
  // does not bound (it would mark a valid value as wrong).
  it("size with no boundBy: never 'over the free space', no slider from the disk", () => {
    const html = draw(
      one({ key: "chunk", label: "Chunk size", type: "size", unit: "GB" }),
      { draft: { chunk: "500" } }
    );
    const page = text(html);
    expect(page).toContain("Chunk size");
    expect(page).not.toContain("More than the");
    expect(page).not.toContain("free in");
    expect(html).not.toContain('type="range"');
    expect(html).not.toMatch(/<input[^>]*type="number"[^>]*max=/);
  });

  // Rules out: a native max read off the disk on the typed number (a kept
  // value above today's free space blocked every save).
  it("size bound by the free space: the typed number carries no max, any step", () => {
    const html = draw(
      one({
        key: "keepFree",
        label: "Keep free",
        type: "size",
        unit: "GB",
        boundBy: "freeSpace",
      })
    );
    const input = html.match(/<input[^>]*type="number"[^>]*>/)?.[0] ?? "";
    expect(input).not.toBe("");
    expect(input).not.toMatch(/\smax=/);
    expect(input).toContain('step="any"');
  });

  // The types no tool setting maps to today, drawn by their control directly.
  const control = (field: FormField, value: string) => {
    const Control = CONTROLS[field.type];
    return renderToStaticMarkup(
      <Control
        field={field}
        value={value}
        onChange={() => undefined}
        problems={[]}
        ctx={{
          firstInstall: true,
          consent: null,
          folders: new Set<string>(),
          defaults: {},
          targets: TARGETS,
          free: { state: "unknown" },
          isDisabled: false,
          locale: "en",
        }}
      />
    );
  };

  // Rules out: a secret typed in clear on the screen.
  it("secret: a password input", () => {
    const html = control({ key: "token", label: "Token", type: "secret" }, "");
    expect(html).toMatch(/<input[^>]*type="password"/);
  });

  // Rules out: a status drawn as its raw token (a hand-written label map's
  // gap): an option with no label reads through the vocabulary door.
  it("status: an option with no label is said by the vocabulary", () => {
    const page = text(
      control(
        {
          key: "state",
          label: "State",
          type: "status",
          constraints: { options: [{ value: "auto_approved" }] },
        },
        "auto_approved"
      )
    );
    expect(page).toContain("Auto-approved");
  });

  it("duration: a number in its declared unit", () => {
    const page = text(
      draw(
        one({
          key: "buffer",
          label: "Buffer",
          type: "duration",
          unit: "hours",
          default: 7200,
        })
      )
    );
    expect(page).toContain("Buffer");
    expect(page).toContain("hours");
  });

  // Rules out: an app list drawn as bare ids with no pictures, or an icon
  // the pod would refuse drawn anyway.
  it("app: picked apps as chips with their icons; an icon the pod refuses is not drawn", () => {
    const html = draw(
      one({
        key: "apps",
        label: "Apps to record",
        type: "list",
        items: { type: "app" },
        options: [
          { value: "com.apple.mail", label: "Mail", icon: PNG },
          {
            value: "com.evil",
            label: "Evil",
            icon: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
          },
        ],
        default: ["com.apple.mail", "com.evil"],
      })
    );
    const page = text(html);
    expect(page).toContain("Mail");
    expect(page).toContain("Evil");
    expect(html).toContain("Add an app");
    expect(html).toContain(`src="${PNG}"`);
    expect(html).not.toContain("data:image/svg+xml");
  });

  it("app read from the computer: typed values with the note, before install", () => {
    const page = text(
      draw(
        one({
          key: "apps",
          label: "Apps to record",
          type: "list",
          items: { type: "app" },
          choicesFrom: { recipe: "list-apps" },
          default: ["com.apple.mail"],
        })
      )
    );
    expect(page).toContain("com.apple.mail");
    expect(page).toContain("Its choices appear once it is installed.");
  });

  const LOCATION = one({
    key: "storeOn",
    label: "Store recordings on",
    type: "location",
    engine: { setting: "storage" },
  });

  // Rules out: a failed or missing read of the person's computers drawn as
  // "you have no computer" (EMPTY and FAILED are different facts).
  it("computer-folder: EMPTY invites the person's computers; NOT READ says so", () => {
    const empty = text(draw(LOCATION, { targets: [] }));
    expect(empty).toContain("You have no computer connected yet.");
    expect(draw(LOCATION, { targets: [] })).toContain('href="/my-devices"');
    const unread = text(draw(LOCATION, { targets: null }));
    expect(unread).toContain("Your computers could not be read here.");
    expect(unread).not.toContain("You have no computer connected yet.");
  });

  it("computer-folder: the picked computer, the folder rules and its free space", () => {
    const html = draw(LOCATION, {
      draft: { storeOn: { computerId: "pc-2", path: "/data/screen" } },
    });
    const page = text(html);
    // The picked computer is named; the others sit in the closed list.
    expect(page).toContain("Library box");
    expect(page).toContain("starting with /");
    expect(page).toMatch(/free in \/data on Library box/);
    expect(page).not.toContain("This folder will be refused");
    const tilde = text(
      draw(LOCATION, {
        draft: { storeOn: { computerId: "pc-2", path: "~/clips" } },
      })
    );
    expect(tilde).toContain("This folder will be refused on that computer.");
  });
});

describe("ToolConsent — what the person agrees to", () => {
  it("on macOS: the download, the package, the folder typed, the login item, the steps after", () => {
    const page = text(
      renderToStaticMarkup(
        <ToolConsent
          consent={CONSENT}
          os="darwin"
          computerName="Studio Mac"
          draft={{ storage: "~/Recordings" }}
        />
      )
    );
    expect(page).toContain("What it installs on macOS");
    expect(page).toContain(
      "Downloads example.com/SynapRecorder.zip, checked before it is used"
    );
    expect(page).toContain("ffmpeg, with Brew");
    expect(page).toContain("~/Recordings: read and write");
    expect(page).toContain("It uses: Screen");
    expect(page).toContain(
      "live.synap.tool.screen-recorder starts each time you sign in to Studio Mac. It starts again if it fails."
    );
    expect(page).toContain("Turn on Synap Recorder.");
    expect(page).toContain("How to do it");
  });

  it("on Linux: says it installs nothing there, and no login item", () => {
    const page = text(
      renderToStaticMarkup(
        <ToolConsent
          consent={CONSENT}
          os="linux"
          computerName="Box"
          draft={{}}
        />
      )
    );
    expect(page).toContain("It declares nothing to install on Linux.");
    expect(page).not.toContain("live.synap.tool.screen-recorder");
    expect(page).toContain("the folder you choose above: read and write");
  });

  // Rules out: a broken block read as "nothing to consent to".
  it("a block the pod cannot read is said", () => {
    const page = text(
      renderToStaticMarkup(
        <ToolConsent
          consent={{ ...CONSENT, problem: "loginItem: name is not declared" }}
          os="darwin"
          computerName="Studio Mac"
          draft={{}}
        />
      )
    );
    expect(page).toContain("What it installs can’t be read");
    expect(page).not.toContain("Downloads");
  });
});

const PLACEMENT = {
  capabilityKey: "screen-recorder",
  onPod: false,
  kind: "tool",
  runsOn: ["computer"],
  systems: ["darwin"],
  computers: [
    {
      id: "pc-1",
      name: "Studio Mac",
      system: "macOS",
      arch: "arm64",
      os: "darwin",
      installsFromPod: true,
      canInstall: true,
    },
  ],
  settings: DECL,
  settingsProblem: null,
  consent: CONSENT,
  definitionDigest: "a".repeat(64),
  name: "Screen recorder",
  installations: [],
} as unknown as ToolPlacement;

describe("Installer — the computer picker", () => {
  // Rules out: a computer that cannot take it offered as a plain choice.
  it("a computer that cannot take it is disabled and says why", () => {
    const html = renderToStaticMarkup(
      <Installer
        placement={
          {
            ...PLACEMENT,
            computers: [
              ...PLACEMENT.computers,
              {
                id: "pc-2",
                name: "Build box",
                system: "Linux",
                arch: "x64",
                os: "linux",
                installsFromPod: false,
                canInstall: false,
                why: 'Turn on "Installs from the pod" for Build box first.',
              },
            ],
          } as ToolPlacement
        }
      />
    );
    const page = text(html);
    expect(page).toContain("Studio Mac");
    expect(page).toContain(
      'Turn on "Installs from the pod" for Build box first.'
    );
    const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios).toHaveLength(2);
    const disabled = radios.filter((r) => /\sdisabled=""/.test(r));
    expect(disabled).toHaveLength(1);
    expect(disabled[0]).toContain('value="pc-2"');
  });

  it("the only computer is picked: its settings and its consent show, and Install names it", () => {
    const page = text(
      renderToStaticMarkup(<Installer placement={PLACEMENT} />)
    );
    expect(page).toContain("Its settings");
    expect(page).toContain("Before it installs on Studio Mac");
    expect(page).toContain("Install on Studio Mac");
  });

  // Rules out: a failed install offered only "Save its settings" (disabled
  // while nothing changed), with no way to ask for it again.
  it("installed there: Save its settings; failed there: Install again", () => {
    const at = (status: string) =>
      text(
        renderToStaticMarkup(
          <Installer
            placement={
              {
                ...PLACEMENT,
                installations: [
                  row({
                    status: status as never,
                    settings: { storage: "~/R" },
                  }),
                ],
              } as ToolPlacement
            }
          />
        )
      );
    expect(at("installed")).toContain("Save its settings on Studio Mac");
    expect(at("failed")).toContain("Install on Studio Mac");
    expect(at("failed")).not.toContain("Save its settings");
  });

  // Rules out: the call site folding an unread `locationTargets` (null)
  // into an empty list, drawn as "You have no computer connected yet."
  it("a location with the computers not read says so, never 'no computer'", () => {
    const located = {
      ...PLACEMENT,
      settings: {
        version: 2,
        fields: [
          {
            key: "storeOn",
            label: "Store recordings on",
            type: "location",
            engine: { setting: "storage" },
          },
        ],
      } as SettingsDeclaration,
    };
    const unread = text(
      renderToStaticMarkup(
        <Installer
          placement={{ ...located, locationTargets: null } as ToolPlacement}
        />
      )
    );
    expect(unread).toContain("Store recordings on");
    expect(unread).toContain("Your computers could not be read here.");
    expect(unread).not.toContain("You have no computer connected yet.");
    const empty = text(
      renderToStaticMarkup(
        <Installer
          placement={{ ...located, locationTargets: [] } as ToolPlacement}
        />
      )
    );
    expect(empty).toContain("You have no computer connected yet.");
  });

  it("no computer: says so and opens the person's computers", () => {
    const html = renderToStaticMarkup(
      <Installer placement={{ ...PLACEMENT, computers: [] } as ToolPlacement} />
    );
    expect(text(html)).toContain("None of your computers is connected yet.");
    expect(html).toContain('href="/my-devices"');
  });
});

describe("InstalledHere — the computer page", () => {
  const computer = { id: "pc-1", name: "Studio Mac" };
  const body = (props: Partial<Parameters<typeof InstalledHereBody>[0]>) =>
    text(
      renderToStaticMarkup(
        <InstalledHereBody
          computer={computer}
          isLoading={false}
          error={null}
          rows={[]}
          onRetry={() => undefined}
          {...props}
        />
      )
    );

  it("health and the tool's own state: stopped with its reason, paused by you", () => {
    const page = body({
      rows: [
        row({
          id: "a",
          health: "degraded",
          healthDetail: "It stopped: only 2.8 GB free",
          toolState: {
            state: "stopped",
            reason: "only 2.8 GB free",
            since: null,
            reportedAt: "2026-12-05T10:00:00.000Z",
          },
        }),
        row({
          id: "b",
          capabilityKey: "media-ffmpeg",
          toolState: {
            state: "paused",
            reason: "turned off by you",
            since: null,
            reportedAt: "2026-12-05T10:00:00.000Z",
          },
        }),
      ],
    });
    expect(page).toContain("Screen recorder");
    expect(page).toContain("Version 1.2.0");
    expect(page).toContain("Degraded");
    expect(page).toContain("Stopped: only 2.8 GB free");
    expect(page).toContain("Paused: turned off by you");
    expect(page).toContain("Change settings");
    expect(page).toContain("Check");
    expect(page).toContain("Remove");
  });

  // Rules out: a planned row with no line saying why it does not move.
  it("a planned install says why it waits", () => {
    const page = body({
      rows: [
        row({
          status: "planned",
          health: null,
          observedVersion: null,
          waiting: {
            reason: "RUNNER_NEVER_SEEN",
            text: "The computer has not asked for its installs yet: is synap worker running on it?",
            since: null,
          },
        }),
      ],
    });
    expect(page).toContain(
      "The computer has not asked for its installs yet: is synap worker running on it?"
    );
  });

  it("a tool is named as the pod lists it, else by its key in words", () => {
    const page = body({
      rows: [
        row({ id: "a", capabilityName: "Synap Recorder" } as never),
        row({ id: "b", capabilityKey: "media-ffmpeg" }),
      ],
    });
    expect(page).toContain("Synap Recorder");
    expect(page).toContain("Media ffmpeg");
  });

  it("the pod's word on what to fill, and a broken post-install block", () => {
    const page = body({
      rows: [
        row({
          status: "planned",
          health: null,
          statusDetail:
            "screen-recorder needs settings before it can be installed on Studio Mac: Storage folder is required.",
          postInstallProblem: "postInstall: steps is empty",
        }),
      ],
    });
    expect(page).toContain("Storage folder is required.");
    expect(page).toContain(
      "Its steps to finish can’t be read: postInstall: steps is empty"
    );
  });

  it("the steps to finish, once installed, as their own card", () => {
    const page = body({
      rows: [
        row({
          postInstall: {
            steps: ["Turn on Synap Recorder."],
            url: "https://synap.live/help/screen-recording",
          },
        }),
      ],
    });
    expect(page).toContain("To finish Screen recorder on Studio Mac");
    expect(page).toContain("Turn on Synap Recorder.");
  });

  // Rules out: a failed read drawn as "nothing installed" (EMPTY vs FAILED).
  it("EMPTY invites a tool; FAILED says so with Try again, never empty", () => {
    const empty = body({ rows: [] });
    expect(empty).toContain(
      "Nothing is installed on Studio Mac from the pod yet."
    );
    expect(empty).toContain("Find a tool");
    const failed = body({ rows: undefined, error: new Error("boom") });
    expect(failed).toContain("Couldn’t read what is installed on Studio Mac.");
    expect(failed).toContain("Try again");
    expect(failed).not.toContain("Nothing is installed");
  });

  it("caps the list and offers Show all", () => {
    const rows = Array.from({ length: 7 }, (_, i) =>
      row({ id: `r${i}`, capabilityKey: `tool-${i}` })
    );
    const page = body({ rows });
    expect(page).toContain("Show all 7");
    expect(page).toContain("Tool 4");
    expect(page).not.toContain("Tool 5");
  });

  // Rules out: a pod admin on someone else's computer shown an empty list
  // (the pod's read is owner-floored).
  it("another person's computer says only its person sees it", () => {
    const page = text(
      renderToStaticMarkup(<InstalledHere computer={computer} isOwn={false} />)
    );
    expect(page).toContain("Only the person whose computer it is sees");
    expect(page).not.toContain("Nothing is installed");
  });
});
