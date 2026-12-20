/**
 * Setting up dictation when the pod cannot write down speech yet, pure.
 *
 * The input draws its microphone only when `GET /api/media/transcribe`
 * answers `available: true` (`voice-model.ts`, `micShown`). When it answers
 * `available: false`, the input draws a setup door instead, and this file
 * decides what that door offers: ONLY the engines this viewer can reach now,
 * each with what happens to the audio, in plain words. Nothing is offered
 * that cannot be pressed (rule ui-composition §3, §12).
 *
 * Two reads, no more:
 *   1. the pod's dictation engines, from the same `GET` that answers
 *      `available` (`engines`, `@synap-core/types/dictation`): its providers
 *      that write down speech, each with why it is not ready, and the tools
 *      already on the viewer's computers. Provider options are an admin's;
 *      a provider the pod lacks (Groq, OpenAI) is offered to add, through
 *      the existing add flow (`AddProviderModal`, prefilled);
 *   2. the tools that could be installed, found by the `transcribe_media`
 *      intent (`knowledge.find`, its marketplace arm, which matches packages
 *      by their declared `provides`): the catalog, discovery's door.
 *
 * Dictation itself goes ONLY through the AI service (`media-transcribe.ts`
 * calls `client.transcribe`), so a computer tool does not give this input a
 * microphone yet; its option says so rather than promising it.
 */

import {
  providerEngineId,
  toolEngineId,
  type DictationEngine,
} from "@synap-core/types/dictation";

import { aiProviderHref, navHref } from "../../../lib/console-nav";
import {
  isMarketKind,
  type MarketEntryRef,
} from "../../(admin)/marketplace/_lib/market-address";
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

// ── Computer tools ──────────────────────────────────────────────────────

/** The intent a transcription engine declares (`0413_media_intents.sql`). */
export const TRANSCRIBE_INTENT = "transcribe_media";

/**
 * What `knowledge.find` is asked to find the tools: one word, one intent
 * (`limit: 1`), so its marketplace arm answers for that intent alone (the
 * arm follows the first unserved or the best intent of the matches).
 */
export const TRANSCRIBE_FIND = {
  query: "transcribe",
  catalogs: ["intents"],
  limit: 1,
} as const;

/** One package of `knowledge.find`'s marketplace arm, the fields this reads. */
export interface ToolMatchLike {
  slug: string;
  name: string;
  kind: string;
  runsOn?: ReadonlyArray<string>;
  computers?: ReadonlyArray<{ canInstall?: boolean }>;
}

/** `knowledge.find`'s answer, the fields this reads. */
export interface FindAnswerLike {
  intents?: { matches: ReadonlyArray<{ intent: string }> };
  marketplace?: { matches: ReadonlyArray<ToolMatchLike> } | { error: string };
}

/** Where a computer tool stands on the viewer's computers. */
export type ToolMark = "connected" | "installing" | "failed";

/** A tool engine's mark, from its state (the pod reads its installations). */
export function toolMark(engine: DictationEngine): ToolMark {
  if (engine.reason === "installing") return "installing";
  if (engine.reason === "install_failed") return "failed";
  return "connected";
}

/** What a marked tool's row says next, naming its computer. */
const MARK_NEXT: Readonly<Record<ToolMark, VoiceSetupCopyKey>> = {
  connected: "option.tool.connected",
  installing: "option.tool.installing",
  failed: "option.tool.failed",
};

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
  /**
   * Open the provider's page (turn it on, or give it a key). `market`: the
   * package to show in the Marketplace modal where there is one; `href` is
   * its page, for where there is none.
   */
  | { kind: "open"; href: string; market?: MarketEntryRef }
  /** Open the add form, prefilled. */
  | { kind: "add"; preset: TranscribingPreset };

export interface SetupOption {
  /** Stable key for the list. */
  id: string;
  /** Which of the three engines it is. */
  engine: "your-provider" | "add-provider" | "computer-tool";
  title: SetupWords;
  /** What pressing it leads to. */
  next: SetupWords;
  /** What happens to the audio. */
  privacy: SetupWords;
  /** A limit the person must know before choosing it. */
  caveat?: SetupWords;
  /** Where a computer tool stands on the viewer's computers, as a mark. */
  mark?: ToolMark;
  action: SetupAction;
}

export type VoiceSetupView =
  | { state: "loading" }
  | { state: "failed" }
  /** Nothing this viewer can press: say so, and the one door to add one. */
  | { state: "none"; installHref: string }
  | {
      state: "options";
      options: SetupOption[];
      /** The computer tools are still being read: the options stand meanwhile. */
      toolsPending: boolean;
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

/** The computer tools serving the intent, from the find answer; [] when none. */
export function computerTools(answer: FindAnswerLike): ToolMatchLike[] {
  // The marketplace arm answers for the one intent asked (`TRANSCRIBE_FIND`);
  // keep it only when that intent is the transcription one.
  const intended = answer.intents?.matches[0]?.intent === TRANSCRIBE_INTENT;
  const market = answer.marketplace;
  if (!intended || !market || !("matches" in market)) return [];
  return market.matches.filter(
    (m) => m.kind === "capability" && (m.runsOn ?? []).includes("computer")
  );
}

const TOOL_BASE = {
  engine: "computer-tool",
  privacy: { key: "privacy.computer" },
  // Said even once it is connected: the microphone still goes through the
  // AI service only (`media-transcribe.ts`).
  caveat: { key: "option.tool.notDictation" },
} as const;

/** A tool already on one of the viewer's computers: that computer is its door. */
function installedToolOption(engine: DictationEngine): SetupOption {
  const mark = toolMark(engine);
  return {
    ...TOOL_BASE,
    id: engine.id,
    title: { key: "option.tool", vars: { name: engine.label } },
    mark,
    next: {
      key: MARK_NEXT[mark],
      vars: { computer: engine.computer?.name ?? engine.label },
    },
    action: { kind: "open", href: engine.setupHref ?? navHref("marketplace") },
  };
}

/** A tool on none of the viewer's computers: its Marketplace page. */
function catalogToolOption(tool: ToolMatchLike): SetupOption {
  // `computers` is listed for a capability that runs on one: none of them
  // can take it means the package page will say why.
  const somewhere = (tool.computers ?? []).some((c) => c.canInstall);
  return {
    ...TOOL_BASE,
    id: toolEngineId(tool.slug),
    title: { key: "option.tool", vars: { name: tool.name } },
    next: { key: somewhere ? "option.tool.install" : "option.tool.noComputer" },
    action: {
      kind: "open",
      href: `${navHref("marketplace")}/${encodeURIComponent(tool.slug)}`,
      ...(isMarketKind(tool.kind)
        ? { market: { kind: tool.kind, slug: tool.slug } }
        : {}),
    },
  };
}

/**
 * What the setup door offers this viewer: the provider options for one who
 * manages providers (an admin), then the computer tools anyone can ask for.
 * A read still in flight waits; a failed read is said, never shown as
 * "nothing" (rule ui-composition §2). The engines come with the door's own
 * status read; the catalog's tools (a find over the whole registry, the slow
 * read) do not hold up the options already known: they are drawn at once,
 * with the tools marked pending until they land.
 */
export function voiceSetupView(input: {
  /**
   * The viewer may add and change AI providers: what they may open is the
   * admin console (`useConsoleGate`), an owner with operations off included.
   */
  managesProviders: boolean;
  /** The pod's engines (`GET /api/media/transcribe`, `engines`). */
  engines: Read<readonly DictationEngine[]>;
  /** `knowledge.find` for the transcription intent. */
  tools: Read<FindAnswerLike>;
}): VoiceSetupView {
  const { managesProviders, engines, tools } = input;
  if (engines.state === "loading") return { state: "loading" };
  if (engines.state === "failed") return { state: "failed" };

  const options: SetupOption[] = [];
  if (managesProviders) {
    for (const engine of engines.value)
      if (engine.kind === "provider") options.push(providerOption(engine));
    for (const preset of TRANSCRIBING_PRESETS) {
      if (
        engines.value.some((e) => e.id === providerEngineId(preset.providerId))
      )
        continue;
      options.push({
        id: `add:${preset.providerId}`,
        engine: "add-provider",
        title: { key: "option.add", vars: { name: preset.name } },
        next: { key: "option.add.next", vars: { name: preset.name } },
        privacy: cloudPrivacy(preset.name),
        action: { kind: "add", preset },
      });
    }
  }
  const installed = engines.value.filter((e) => e.kind === "tool");
  for (const engine of installed) options.push(installedToolOption(engine));
  if (tools.state === "read")
    for (const tool of computerTools(tools.value)) {
      if (installed.some((e) => e.id === toolEngineId(tool.slug))) continue;
      options.push(catalogToolOption(tool));
    }

  const toolsPending = tools.state === "loading";
  if (options.length === 0) {
    if (toolsPending) return { state: "loading" };
    // A viewer without providers has only the tools to read: their
    // failure is the whole answer.
    if (tools.state === "failed") return { state: "failed" };
    return { state: "none", installHref: navHref("marketplace") };
  }
  return { state: "options", options, toolsPending };
}
