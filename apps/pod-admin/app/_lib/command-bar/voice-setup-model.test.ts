/**
 * The rules of setting up dictation (`voice-setup-model.ts`): when the input
 * draws its setup door instead of the microphone, and which engines that
 * door offers to whom, each with what happens to the audio. The engines are
 * the pod's (`GET /api/media/transcribe`, `engines`); the catalog's tools
 * are the find's.
 *
 * Not covered: the popover, the add form and the reads themselves (no
 * browser and no pod here): dogfood. Which engines the pod derives is
 * `@synap/api` `services/dictation/engines.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { DictationEngine } from "@synap-core/types/dictation";

import { micShown } from "./voice-model";
import { en } from "./voice-setup-copy";
import {
  computerTools,
  enginesRead,
  setupDoorShown,
  TRANSCRIBE_INTENT,
  voiceSetupView,
  type FindAnswerLike,
  type VoiceSetupView,
} from "./voice-setup-model";

const CLOUD = {
  leavesPod: true,
  reachesThirdParty: true,
  allowedByPolicy: true,
};

/** A provider engine as the pod answers it. */
const provider = (over: Partial<DictationEngine> = {}): DictationEngine => ({
  id: "provider:groq",
  kind: "provider",
  label: "Groq",
  where: "cloud",
  privacy: CLOUD,
  state: "not-ready",
  reason: "service_not_using",
  setupHref: "/intelligence?section=service",
  ...over,
});

/** A tool engine: on one of the viewer's computers. */
const installed = (over: Partial<DictationEngine> = {}): DictationEngine => ({
  id: "tool:media-transcribe",
  kind: "tool",
  label: "Transcribe on your computer",
  where: "computer",
  privacy: { leavesPod: true, reachesThirdParty: false, allowedByPolicy: true },
  state: "not-used-yet",
  reason: "no_dictation_recipe",
  setupHref: "/my-devices/mac-1",
  computer: { id: "mac-1", name: "MacBook" },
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

const NO_ENGINE = read<readonly DictationEngine[]>([]);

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

describe("the engines, as the door's status carries them", () => {
  it("an answer with engines is read; one without is a failed read, never none", () => {
    expect(
      enginesRead(
        { state: "answered", available: false, engines: [provider()] },
        false
      )
    ).toEqual(read([provider()]));
    expect(enginesRead({ state: "answered", available: false }, false)).toEqual(
      { state: "failed" }
    );
  });

  it("loading waits, until the read is past its time", () => {
    expect(enginesRead({ state: "loading" }, false)).toEqual({
      state: "loading",
    });
    expect(enginesRead({ state: "loading" }, true)).toEqual({
      state: "failed",
    });
    expect(enginesRead({ state: "failed" }, false)).toEqual({
      state: "failed",
    });
  });
});

describe("what an admin is offered", () => {
  const admin = (
    engines: readonly DictationEngine[],
    tools: Parameters<typeof voiceSetupView>[0]["tools"] = read(NO_TOOL)
  ) =>
    voiceSetupView({ managesProviders: true, engines: read(engines), tools });

  it("a pod with no provider: add Groq or OpenAI with a key, each saying where audio goes", () => {
    const list = options(admin([]));
    expect(list.map((o) => o.id)).toEqual(["add:groq", "add:openai"]);
    for (const o of list) {
      expect(o.engine).toBe("add-provider");
      expect(o.action.kind).toBe("add");
      expect(o.privacy.key).toBe("privacy.cloud");
    }
  });

  it("a provider that is off: turn it on, on its page", () => {
    const [first] = options(
      admin([
        provider({
          reason: "turned_off",
          setupHref: "/intelligence/providers/groq",
        }),
      ])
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
      admin([
        provider({
          reason: "no_key",
          setupHref: "/intelligence/providers/groq",
        }),
      ])
    );
    expect(first).toMatchObject({
      engine: "add-provider",
      next: { key: "option.use.addKey" },
      action: { kind: "open", href: "/intelligence/providers/groq" },
    });
  });

  it("a ready provider the service has not taken up: the door is the service", () => {
    const [first] = options(admin([provider()]));
    expect(first).toMatchObject({
      next: { key: "option.use.checkService" },
      action: { kind: "open", href: "/intelligence?section=service" },
    });
  });

  it("a provider already on the pod is not offered again as an add, in the pod's order", () => {
    const ids = options(
      admin([
        provider({ id: "provider:my-whisper", label: "Mine" }),
        provider({ reason: "turned_off" }),
      ])
    ).map((o) => o.id);
    expect(ids).toEqual(["provider:my-whisper", "provider:groq", "add:openai"]);
  });

  it("the computer tool comes after the providers, with its limit said", () => {
    const tool = options(admin([], read(FOUND_TOOL))).at(-1)!;
    expect(tool).toMatchObject({
      id: "tool:media-transcribe",
      engine: "computer-tool",
      privacy: { key: "privacy.computer" },
      caveat: { key: "option.tool.notDictation" },
      action: {
        kind: "open",
        href: "/marketplace/media-transcribe",
        market: { kind: "capability", slug: "media-transcribe" },
      },
    });
  });

  it("the provider options stand when the tools read failed", () => {
    expect(options(admin([], { state: "failed" })).length).toBe(2);
  });

  it("a failed engines read is said, never shown as nothing to choose", () => {
    expect(
      voiceSetupView({
        managesProviders: true,
        engines: { state: "failed" },
        tools: read(FOUND_TOOL),
      })
    ).toEqual({ state: "failed" });
  });
});

describe("what a member is offered", () => {
  const member = (
    tools: Parameters<typeof voiceSetupView>[0]["tools"],
    engines: Parameters<typeof voiceSetupView>[0]["engines"] = NO_ENGINE
  ) => voiceSetupView({ managesProviders: false, engines, tools });

  it("only the computer tool: providers are an admin's to change", () => {
    const list = options(
      member(read(FOUND_TOOL), read([provider({ reason: "no_key" })]))
    );
    expect(list.map((o) => o.engine)).toEqual(["computer-tool"]);
  });

  it("nothing reachable: says so, with the door to Marketplace", () => {
    expect(member(read(NO_TOOL))).toEqual({
      state: "none",
      installHref: "/marketplace",
    });
  });

  it("a failed tools read is said", () => {
    expect(member({ state: "failed" })).toEqual({ state: "failed" });
  });

  it("waits while the tools are read, and while the engines are", () => {
    expect(member({ state: "loading" })).toEqual({ state: "loading" });
    expect(member(read(NO_TOOL), { state: "loading" })).toEqual({
      state: "loading",
    });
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
        engines: NO_ENGINE,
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

describe("a computer tool already on the viewer's computers (the pod's engine)", () => {
  const member = (
    engine: DictationEngine,
    tools: Parameters<typeof voiceSetupView>[0]["tools"] = read(FOUND_TOOL)
  ) =>
    options(
      voiceSetupView({
        managesProviders: false,
        engines: read([engine]),
        tools,
      })
    );

  it("installed: marked Connected, its computer is the door, never the Marketplace entry, listed once", () => {
    const list = member(installed());
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: "tool:media-transcribe",
      mark: "connected",
      next: { key: "option.tool.connected", vars: { computer: "MacBook" } },
      privacy: { key: "privacy.computer" },
      action: { kind: "open", href: "/my-devices/mac-1" },
    });
  });

  it("connected still says the microphone does not use it: dictation goes through the AI service only", () => {
    const [tool] = member(installed());
    expect(tool!.caveat?.key).toBe("option.tool.notDictation");
    expect(en["option.tool.notDictation"]).toMatch(/AI service only/);
  });

  it("on its way: marked installing; failed: marked failed, the computer says why", () => {
    expect(
      member(installed({ state: "not-ready", reason: "installing" }))[0]!.mark
    ).toBe("installing");
    const [failed] = member(
      installed({ state: "not-ready", reason: "install_failed" })
    );
    expect(failed!.mark).toBe("failed");
    expect(failed!.action).toEqual({ kind: "open", href: "/my-devices/mac-1" });
  });

  it("is offered even while the catalog's tools are read, or when their read failed", () => {
    const view = voiceSetupView({
      managesProviders: false,
      engines: read([installed()]),
      tools: { state: "failed" },
    });
    expect(options(view).map((o) => o.id)).toEqual(["tool:media-transcribe"]);
    expect(
      voiceSetupView({
        managesProviders: false,
        engines: read([installed()]),
        tools: { state: "loading" },
      })
    ).toMatchObject({ state: "options", toolsPending: true });
  });
});

describe("the list does not wait on the slow read", () => {
  it("an admin's provider options are drawn while the tools are still read", () => {
    const view = voiceSetupView({
      managesProviders: true,
      engines: NO_ENGINE,
      tools: { state: "loading" },
    });
    expect(view).toMatchObject({ state: "options", toolsPending: true });
    expect(options(view).map((o) => o.id)).toEqual(["add:groq", "add:openai"]);
  });

  it("once the tools are read, nothing is pending", () => {
    expect(
      voiceSetupView({
        managesProviders: true,
        engines: NO_ENGINE,
        tools: read(FOUND_TOOL),
      })
    ).toMatchObject({ state: "options", toolsPending: false });
  });
});

describe("the words", () => {
  it("every privacy sentence says where the audio goes and whether it is kept", () => {
    expect(en["privacy.cloud"]).toMatch(/goes from your pod/);
    expect(en["privacy.cloud"]).toMatch(/keeps/);
    expect(en["privacy.computer"]).toMatch(/your own computer only/);
  });

  it("the engine list says dictation does not follow its order yet", () => {
    expect(en["engines.notRouted"]).toMatch(/does not follow this order/);
  });
});
