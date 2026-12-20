/**
 * The rules of setting up dictation (`voice-setup-model.ts`): when the input
 * draws its setup door instead of the microphone, and which engines that
 * door offers to whom, each with what happens to the audio.
 *
 * Not covered: the popover, the add form and the reads themselves (no
 * browser and no pod here): dogfood.
 */
import { describe, expect, it } from "vitest";

import { micShown } from "./voice-model";
import { en } from "./voice-setup-copy";
import {
  computerTools,
  setupDoorShown,
  toolOnComputers,
  transcribes,
  TRANSCRIBE_INTENT,
  voiceSetupView,
  type ComputerInstallLike,
  type FindAnswerLike,
  type SetupProviderLike,
  type VoiceSetupView,
} from "./voice-setup-model";

const provider = (
  over: Partial<SetupProviderLike> = {}
): SetupProviderLike => ({
  providerId: "groq",
  name: "Groq",
  enabled: true,
  hasApiKey: true,
  ...over,
});

const read = <T>(value: T) => ({ state: "read" as const, value });

const FOUND_TOOL: FindAnswerLike = {
  intents: { matches: [{ intent: TRANSCRIBE_INTENT }] },
  marketplace: {
    matches: [
      {
        slug: "media-transcribe",
        name: "Transcribe on your computer",
        kind: "capability",
        runsOn: ["computer"],
        computers: [{ canInstall: true }],
      },
    ],
  },
};

const NO_TOOL: FindAnswerLike = { intents: { matches: [] } };

type VoiceSetupInstalls = Parameters<typeof voiceSetupView>[0]["installs"];

const NO_INSTALL: VoiceSetupInstalls = read<readonly ComputerInstallLike[]>([]);

const install = (
  over: Partial<ComputerInstallLike> = {}
): ComputerInstallLike => ({
  computerId: "mac-1",
  computerName: "MacBook",
  capabilityKey: "media-transcribe",
  status: "installed",
  ...over,
});

function options(view: VoiceSetupView) {
  if (view.state !== "options") throw new Error(`no options: ${view.state}`);
  return view.options;
}

describe("the setup door in the input", () => {
  it("is drawn when the pod answered it cannot write down speech", () => {
    expect(setupDoorShown({ state: "answered", available: false }, true)).toBe(
      true
    );
  });

  it("is never drawn beside the microphone", () => {
    const ready = { state: "answered", available: true } as const;
    expect(setupDoorShown(ready, true)).toBe(false);
    expect(micShown(ready, true)).toBe(true);
  });

  it("is not drawn while the pod has not answered, or its read failed", () => {
    expect(setupDoorShown({ state: "loading" }, true)).toBe(false);
    expect(setupDoorShown({ state: "failed" }, true)).toBe(false);
  });

  it("is not drawn in a browser that cannot record: setting up would not help", () => {
    expect(setupDoorShown({ state: "answered", available: false }, false)).toBe(
      false
    );
  });
});

describe("which providers write down speech", () => {
  it("the default ids do, without a transcription model", () => {
    expect(transcribes(provider({ providerId: "groq" }))).toBe(true);
    expect(transcribes(provider({ providerId: "openai" }))).toBe(true);
    expect(transcribes(provider({ providerId: "anthropic" }))).toBe(false);
  });

  it("any provider does once it names a transcription model (PR #2062)", () => {
    expect(
      transcribes(
        provider({ providerId: "my-whisper", transcriptionModel: "whisper-x" })
      )
    ).toBe(true);
    expect(
      transcribes(
        provider({ providerId: "my-whisper", transcriptionModel: "  " })
      )
    ).toBe(false);
    expect(
      transcribes(
        provider({ providerId: "my-whisper", transcriptionModel: null })
      )
    ).toBe(false);
  });
});

describe("what an admin is offered", () => {
  it("a pod with no provider: add Groq or OpenAI with a key, each saying where audio goes", () => {
    const list = options(
      voiceSetupView({
        managesProviders: true,
        providers: read([]),
        installs: NO_INSTALL,
        tools: read(NO_TOOL),
      })
    );
    expect(list.map((o) => o.id)).toEqual(["add:groq", "add:openai"]);
    for (const o of list) {
      expect(o.engine).toBe("add-provider");
      expect(o.action.kind).toBe("add");
      expect(o.privacy.key).toBe("privacy.cloud");
    }
  });

  it("a provider that writes down speech but is off: turn it on, on its page", () => {
    const [first] = options(
      voiceSetupView({
        managesProviders: true,
        providers: read([provider({ enabled: false })]),
        installs: NO_INSTALL,
        tools: read(NO_TOOL),
      })
    );
    expect(first).toMatchObject({
      id: "provider:groq",
      engine: "your-provider",
      next: { key: "option.use.turnOn" },
      action: { kind: "open", href: "/intelligence/providers/groq" },
    });
  });

  it("a provider with no key: give it one on its page; never offered as ready", () => {
    const [first] = options(
      voiceSetupView({
        managesProviders: true,
        providers: read([provider({ hasApiKey: false })]),
        installs: NO_INSTALL,
        tools: read(NO_TOOL),
      })
    );
    expect(first).toMatchObject({
      engine: "add-provider",
      next: { key: "option.use.addKey" },
      action: { kind: "open", href: "/intelligence/providers/groq" },
    });
  });

  it("a ready provider the service has not taken up: the door is the service", () => {
    const [first] = options(
      voiceSetupView({
        managesProviders: true,
        providers: read([provider()]),
        installs: NO_INSTALL,
        tools: read(NO_TOOL),
      })
    );
    expect(first).toMatchObject({
      next: { key: "option.use.checkService" },
      action: { kind: "open", href: "/intelligence?section=service" },
    });
  });

  it("a provider already on the pod is not offered again as an add", () => {
    const ids = options(
      voiceSetupView({
        managesProviders: true,
        providers: read([provider({ enabled: false })]),
        installs: NO_INSTALL,
        tools: read(NO_TOOL),
      })
    ).map((o) => o.id);
    expect(ids).toEqual(["provider:groq", "add:openai"]);
  });

  it("a provider that cannot write down speech is never offered", () => {
    const ids = options(
      voiceSetupView({
        managesProviders: true,
        providers: read([
          provider({ providerId: "anthropic", name: "Anthropic" }),
        ]),
        installs: NO_INSTALL,
        tools: read(NO_TOOL),
      })
    ).map((o) => o.id);
    expect(ids).not.toContain("provider:anthropic");
  });

  it("the computer tool comes after the providers, with its limit said", () => {
    const list = options(
      voiceSetupView({
        managesProviders: true,
        providers: read([]),
        installs: NO_INSTALL,
        tools: read(FOUND_TOOL),
      })
    );
    const tool = list.at(-1)!;
    expect(tool).toMatchObject({
      id: "tool:media-transcribe",
      engine: "computer-tool",
      privacy: { key: "privacy.computer" },
      caveat: { key: "option.tool.notDictation" },
      action: { kind: "open", href: "/marketplace/media-transcribe" },
    });
  });

  it("the provider options stand when the tools read failed", () => {
    const view = voiceSetupView({
      managesProviders: true,
      providers: read([]),
      installs: NO_INSTALL,
      tools: { state: "failed" },
    });
    expect(options(view).length).toBe(2);
  });

  it("a failed providers read is said, never shown as nothing to choose", () => {
    expect(
      voiceSetupView({
        managesProviders: true,
        providers: { state: "failed" },
        installs: NO_INSTALL,
        tools: read(FOUND_TOOL),
      })
    ).toEqual({ state: "failed" });
  });
});

describe("what a member is offered", () => {
  it("only the computer tool: providers are an admin's to change", () => {
    const list = options(
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        installs: NO_INSTALL,
        tools: read(FOUND_TOOL),
      })
    );
    expect(list.map((o) => o.engine)).toEqual(["computer-tool"]);
  });

  it("nothing reachable: says so, with the door to Marketplace", () => {
    expect(
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        installs: NO_INSTALL,
        tools: read(NO_TOOL),
      })
    ).toEqual({ state: "none", installHref: "/marketplace" });
  });

  it("a failed tools read is said", () => {
    expect(
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        installs: NO_INSTALL,
        tools: { state: "failed" },
      })
    ).toEqual({ state: "failed" });
  });

  it("waits while the tools are read", () => {
    expect(
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        installs: NO_INSTALL,
        tools: { state: "loading" },
      })
    ).toEqual({ state: "loading" });
  });
});

describe("the computer tools found for the intent", () => {
  it("are kept only when the find landed on the transcription intent", () => {
    expect(
      computerTools({
        ...FOUND_TOOL,
        intents: { matches: [{ intent: "edit_video" }] },
      })
    ).toEqual([]);
  });

  it("drop a package that does not run on a computer, or is not a capability", () => {
    expect(
      computerTools({
        intents: { matches: [{ intent: TRANSCRIBE_INTENT }] },
        marketplace: {
          matches: [
            { slug: "a", name: "A", kind: "capability", runsOn: ["pod"] },
            { slug: "b", name: "B", kind: "template", runsOn: ["computer"] },
          ],
        },
      })
    ).toEqual([]);
  });

  it("a failed marketplace arm is no tool, not an error of the whole find", () => {
    expect(
      computerTools({
        intents: { matches: [{ intent: TRANSCRIBE_INTENT }] },
        marketplace: { error: "catalog down" },
      })
    ).toEqual([]);
  });

  it("no computer can take it: the option says so", () => {
    const [tool] = options(
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        installs: NO_INSTALL,
        tools: read({
          ...FOUND_TOOL,
          marketplace: {
            matches: [
              {
                slug: "media-transcribe",
                name: "T",
                kind: "capability",
                runsOn: ["computer"],
                computers: [{ canInstall: false }],
              },
            ],
          },
        }),
      })
    );
    expect(tool!.next.key).toBe("option.tool.noComputer");
  });
});

describe("a computer tool already on the viewer's computers", () => {
  const member = (installs: readonly ComputerInstallLike[]) =>
    options(
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        tools: read(FOUND_TOOL),
        installs: read(installs),
      })
    )[0]!;

  it("installed: marked Connected, its computer is the door, never the Marketplace entry", () => {
    expect(member([install()])).toMatchObject({
      id: "tool:media-transcribe",
      mark: "connected",
      next: { key: "option.tool.connected", vars: { computer: "MacBook" } },
      privacy: { key: "privacy.computer" },
      action: { kind: "open", href: "/my-devices/mac-1" },
    });
  });

  it("connected still says the microphone does not use it: dictation goes through the AI service only", () => {
    const tool = member([install()]);
    expect(tool.caveat?.key).toBe("option.tool.notDictation");
    expect(en["option.tool.notDictation"]).toMatch(/AI service only/);
  });

  it("the founder's pod: failed on one computer, installed on another, reads Connected on the one that has it", () => {
    const tool = member([
      install({
        computerId: "devbox",
        computerName: "devbox",
        status: "failed",
      }),
      install(),
    ]);
    expect(tool.mark).toBe("connected");
    expect(tool.next.vars).toEqual({ computer: "MacBook" });
  });

  it("on its way: marked installing; failed alone: marked failed, the computer says why", () => {
    expect(member([install({ status: "planned" })]).mark).toBe("installing");
    expect(member([install({ status: "updating" })]).mark).toBe("installing");
    const failed = member([install({ status: "failed" })]);
    expect(failed.mark).toBe("failed");
    expect(failed.action).toEqual({ kind: "open", href: "/my-devices/mac-1" });
  });

  it("another tool's installation, or one being removed, does not count", () => {
    const tool = member([
      install({ capabilityKey: "media-ffmpeg" }),
      install({ status: "removing" }),
    ]);
    expect(tool.mark).toBeUndefined();
    expect(tool.action).toEqual({
      kind: "open",
      href: "/marketplace/media-transcribe",
    });
  });

  it("toolOnComputers: null when it is on none", () => {
    expect(toolOnComputers("media-transcribe", [])).toBeNull();
  });

  it("a failed installations read is a failed tools read, never 'not installed'", () => {
    expect(
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        tools: read(FOUND_TOOL),
        installs: { state: "failed" },
      })
    ).toEqual({ state: "failed" });
  });
});

describe("the list does not wait on the slow read", () => {
  it("an admin's provider options are drawn while the tools are still read", () => {
    const view = voiceSetupView({
      managesProviders: true,
      providers: read([]),
      tools: { state: "loading" },
      installs: NO_INSTALL,
    });
    expect(view).toMatchObject({ state: "options", toolsPending: true });
    expect(options(view).map((o) => o.id)).toEqual(["add:groq", "add:openai"]);
  });

  it("once the tools are read, nothing is pending", () => {
    expect(
      voiceSetupView({
        managesProviders: true,
        providers: read([]),
        tools: read(FOUND_TOOL),
        installs: NO_INSTALL,
      })
    ).toMatchObject({ state: "options", toolsPending: false });
  });

  it("a member waits for the installations too, then sees the empty answer with its Marketplace door", () => {
    const member = (installs: VoiceSetupInstalls) =>
      voiceSetupView({
        managesProviders: false,
        providers: { state: "loading" },
        tools: read(NO_TOOL),
        installs,
      });
    expect(member({ state: "loading" })).toEqual({ state: "loading" });
    expect(member(NO_INSTALL)).toEqual({
      state: "none",
      installHref: "/marketplace",
    });
  });
});

describe("the words", () => {
  it("every privacy sentence says where the audio goes and whether it is kept", () => {
    expect(en["privacy.cloud"]).toMatch(/goes from your pod/);
    expect(en["privacy.cloud"]).toMatch(/keeps/);
    expect(en["privacy.computer"]).toMatch(/your own computer only/);
  });
});
