/**
 * Setting up dictation when the pod cannot write down speech yet, pure.
 *
 * The input draws its microphone only when `GET /api/media/transcribe`
 * answers `available: true` (`voice-model.ts`, `micShown`). When it answers
 * `available: false`, the input draws a setup door instead, and this file
 * decides what that door offers: ONLY what this viewer can press now, each
 * with what happens to the audio, in plain words (rule ui-composition §3,
 * §12).
 *
 * One read: the pod's dictation engines, from the same `GET`
 * (`@synap-core/types/dictation`). The cloud providers are a pod admin's to
 * set up; one the pod lacks (Groq, OpenAI) is offered to add, through the
 * existing add flow (`AddProviderModal`, prefilled). With cloud engines off
 * for the pod, no provider would be used: the one option is to allow them.
 *
 * The pod's own speech engine is SHOWN, never offered: whoever runs the
 * pod's server switches it on. A tool on a computer is not a dictation
 * engine: it cannot take a microphone clip.
 */

import {
  providerEngineId,
  type DictationEngine,
} from "@synap-core/types/dictation";

import { aiProviderHref, intelligenceHref } from "../../../lib/console-nav";
import type { VoiceSetupCopyKey } from "./voice-setup-copy";
import type { VoiceDoorStatus } from "./voice-model";

export interface SetupWords {
  key: VoiceSetupCopyKey;
  vars?: Record<string, string>;
}

/** Whether the input draws the setup door in the microphone's place. */
export function setupDoorShown(
  status: VoiceDoorStatus,
  browserRecords: boolean
): boolean {
  return (
    browserRecords && status.state === "answered" && status.available === false
  );
}

// ── Cloud providers ─────────────────────────────────────────────────────

/**
 * The providers the add form is prefilled with, for the ids the AI service
 * transcribes with by default (`DEFAULT_TRANSCRIBING_PROVIDERS`,
 * `@synap-core/types/dictation`). The name and address prefill the add form;
 * the order puts the provider last, so adding it for dictation does not
 * change which provider answers chats.
 */
export const TRANSCRIBING_PRESETS = [
  {
    providerId: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    priority: "100",
  },
  {
    providerId: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    priority: "100",
  },
] as const;

export type TranscribingPreset = (typeof TRANSCRIBING_PRESETS)[number];

// ── The view ────────────────────────────────────────────────────────────

/**
 * How long the list waits for a read before it says it could not read, with
 * Try again (a read that lands later still replaces that).
 */
export const SETUP_READ_TIMEOUT_MS = 8_000;

export type Read<T> =
  { state: "loading" } | { state: "failed" } | { state: "read"; value: T };

/**
 * The engines as the door's status carries them: unknown (absent) is a
 * failed read, never "none".
 */
export function enginesRead(
  status: VoiceDoorStatus,
  timedOut: boolean
): Read<readonly DictationEngine[]> {
  if (status.state === "answered")
    return status.engines
      ? { state: "read", value: status.engines }
      : { state: "failed" };
  if (status.state === "failed" || timedOut) return { state: "failed" };
  return { state: "loading" };
}

export type SetupAction =
  /** Open the page where it is set up. */
  | { kind: "open"; href: string }
  /** Open the add form, prefilled. */
  | { kind: "add"; preset: TranscribingPreset };

export interface SetupOption {
  /** Stable key for the list. */
  id: string;
  /** What it is. */
  engine: "your-provider" | "add-provider" | "allow-cloud";
  title: SetupWords;
  /** What pressing it leads to. */
  next: SetupWords;
  /** What happens to the audio; absent when the option names no engine. */
  privacy?: SetupWords;
  action: SetupAction;
}

export type VoiceSetupView =
  | { state: "loading" }
  | { state: "failed" }
  | {
      /** `none`: nothing this viewer can press; it says so. */
      state: "none" | "options";
      options: SetupOption[];
      /** The pod's own engine, to show with its state; null = not switched on. */
      podEngine: DictationEngine | null;
    };

const cloudPrivacy = (name: string): SetupWords => ({
  key: "privacy.cloud",
  vars: { name },
});

const providerIdOf = (engine: DictationEngine) =>
  engine.id.slice("provider:".length);

/**
 * A provider engine, for a viewer who manages providers: no key, give it one
 * on its page; off, turn it on; on with a key, the AI service has not taken
 * it up, so its door is the service's page (the pod says which).
 */
function providerOption(engine: DictationEngine): SetupOption {
  const href = engine.setupHref ?? aiProviderHref(providerIdOf(engine));
  const base = {
    id: engine.id,
    title: { key: "option.use", vars: { name: engine.label } },
    privacy: cloudPrivacy(engine.label),
    action: { kind: "open", href },
  } as const;
  if (engine.reason === "no_key")
    return {
      ...base,
      engine: "add-provider",
      next: { key: "option.use.addKey", vars: { name: engine.label } },
    };
  if (engine.reason === "turned_off")
    return {
      ...base,
      engine: "your-provider",
      next: { key: "option.use.turnOn" },
    };
  return {
    ...base,
    engine: "your-provider",
    next: { key: "option.use.checkService", vars: { name: engine.label } },
  };
}

const ALLOW_CLOUD: SetupOption = {
  id: "allow-cloud",
  engine: "allow-cloud",
  title: { key: "option.allowCloud" },
  next: { key: "option.allowCloud.next" },
  action: { kind: "open", href: intelligenceHref("models") },
};

/** The cloud providers, for one who manages them: the pod's, then those to add. */
function providerOptions(engines: readonly DictationEngine[]): SetupOption[] {
  return [
    ...engines.filter((e) => e.kind === "provider").map(providerOption),
    ...TRANSCRIBING_PRESETS.filter(
      (preset) =>
        !engines.some((e) => e.id === providerEngineId(preset.providerId))
    ).map((preset): SetupOption => ({
      id: `add:${preset.providerId}`,
      engine: "add-provider",
      title: { key: "option.add", vars: { name: preset.name } },
      next: { key: "option.add.next", vars: { name: preset.name } },
      privacy: cloudPrivacy(preset.name),
      action: { kind: "add", preset },
    })),
  ];
}

/**
 * What the setup door offers this viewer, and the pod's own engine beside
 * it. A read still in flight waits; a failed read is said, never shown as
 * "nothing" (rule ui-composition §2).
 */
export function voiceSetupView(input: {
  /**
   * The viewer may add and change AI providers: what they may open is the
   * admin console (`useConsoleGate`), an owner with operations off included.
   */
  managesProviders: boolean;
  /** The pod's engines (`GET /api/media/transcribe`, `engines`). */
  engines: Read<readonly DictationEngine[]>;
  /** The pod answered that its cloud switch is why there is no engine. */
  cloudOff?: boolean;
}): VoiceSetupView {
  const { managesProviders, engines } = input;
  if (engines.state !== "read") return { state: engines.state };
  // With the pod's own engine down, the pod names that as the reason: a
  // provider it lists as not allowed then says the switch is off.
  const cloudOff =
    input.cloudOff || engines.value.some((e) => !e.privacy.allowedByPolicy);
  const options = !managesProviders
    ? []
    : cloudOff
      ? [ALLOW_CLOUD]
      : providerOptions(engines.value);
  return {
    state: options.length > 0 ? "options" : "none",
    options,
    podEngine: engines.value.find((e) => e.kind === "service") ?? null,
  };
}
