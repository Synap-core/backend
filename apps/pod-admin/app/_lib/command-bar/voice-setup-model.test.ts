/**
 * The rules of setting up dictation (`voice-setup-model.ts`): when the input
 * draws its setup door instead of the microphone, and what that door offers
 * to whom, each with what happens to the audio. The engines are the pod's
 * (`GET /api/media/transcribe`, `engines`).
 *
 * Not covered: the popover, the add form and the reads themselves (no
 * browser and no pod here): dogfood. Which engines the pod derives is
 * `@synap/api` `services/dictation/engines.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { DictationEngine } from "@synap-core/types/dictation";

import { micShown } from "./voice-model";
import { en, fr } from "./voice-setup-copy";
import {
  enginesRead,
  setupDoorShown,
  voiceSetupView,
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

/** The pod's own engine, on and not answering (ready, there is no setup door). */
const POD_DOWN: DictationEngine = {
  id: "service:transcription",
  kind: "service",
  label: "Speech engine on this pod",
  where: "pod",
  privacy: {
    leavesPod: false,
    reachesThirdParty: false,
    allowedByPolicy: true,
  },
  state: "not-ready",
  reason: "engine_down",
};

const read = <T>(value: T) => ({ state: "read" as const, value });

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
  const admin = (engines: readonly DictationEngine[], cloudOff?: boolean) =>
    voiceSetupView({
      managesProviders: true,
      engines: read(engines),
      cloudOff,
    });

  it("a pod with no provider: add Groq or OpenAI with a key, each saying where audio goes", () => {
    const list = options(admin([]));
    expect(list.map((o) => o.id)).toEqual(["add:groq", "add:openai"]);
    for (const o of list) {
      expect(o.engine).toBe("add-provider");
      expect(o.action.kind).toBe("add");
      expect(o.privacy?.key).toBe("privacy.cloud");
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

  it("cloud engines off: the one option is to allow them, never a provider that would not be used", () => {
    const off = provider({
      state: "ready",
      reason: undefined,
      privacy: { ...CLOUD, allowedByPolicy: false },
    });
    // The pod says it (no engine of its own), or a provider it lists does.
    for (const view of [admin([], true), admin([POD_DOWN, off])]) {
      const list = options(view);
      expect(list.map((o) => o.id)).toEqual(["allow-cloud"]);
      expect(list[0]!.action).toEqual({
        kind: "open",
        href: "/intelligence?section=models",
      });
    }
  });

  it("a read in flight waits, a failed one is said, never shown as nothing to choose", () => {
    for (const state of ["loading", "failed"] as const)
      expect(
        voiceSetupView({ managesProviders: true, engines: { state } })
      ).toEqual({ state });
  });
});

describe("what a member is offered", () => {
  it("nothing to press, and it says so: providers are an admin's to change", () => {
    expect(
      voiceSetupView({
        managesProviders: false,
        engines: read([provider({ reason: "no_key" })]),
      })
    ).toEqual({ state: "none", options: [], podEngine: null });
  });
});

describe("a tool on a computer", () => {
  it("is never offered: it cannot take a microphone clip", () => {
    const tool: DictationEngine = {
      ...POD_DOWN,
      id: "tool:media-transcribe",
      kind: "tool",
      where: "computer",
    };
    for (const managesProviders of [true, false]) {
      const view = voiceSetupView({ managesProviders, engines: read([tool]) });
      expect(JSON.stringify(view)).not.toContain("tool:");
    }
  });
});

describe("the pod's own engine", () => {
  const view = (
    managesProviders: boolean,
    engines: readonly DictationEngine[]
  ) => voiceSetupView({ managesProviders, engines: read(engines) });

  it("switched on: shown with its state, never as something to press", () => {
    expect(view(false, [POD_DOWN])).toEqual({
      state: "none",
      options: [],
      podEngine: POD_DOWN,
    });
    const admin = view(true, [POD_DOWN]);
    expect(admin).toMatchObject({ podEngine: POD_DOWN });
    expect(options(admin).map((o) => o.id)).toEqual(["add:groq", "add:openai"]);
  });

  it("not switched on: absent, and the words say who switches it on", () => {
    expect(view(true, [])).toMatchObject({ podEngine: null });
    expect(view(false, [])).toMatchObject({ podEngine: null });
    expect(en["setup.podEngineOff"]).toMatch(/admin has to switch that on/);
  });
});

describe("the words", () => {
  it("every privacy sentence says where the audio goes and whether it is kept", () => {
    expect(en["privacy.cloud"]).toMatch(/sent through the AI service to/);
    expect(en["privacy.cloud"]).toMatch(/keeps/);
    expect(en["privacy.pod"]).toMatch(/stays here/);
    expect(en["privacy.pod"]).toMatch(/isn’t kept/);
  });

  it("the engine list says dictation follows its order, and cloud off holds", () => {
    expect(en["engines.order"]).toMatch(/follows this order/);
    expect(en["cloud.hint"]).toMatch(/never leaves your Synap/);
  });

  it("no sentence sends the person to a computer tool or the Marketplace", () => {
    for (const words of [...Object.values(en), ...Object.values(fr)])
      expect(words).not.toMatch(/marketplace|your computer|votre ordinateur/i);
  });
});
