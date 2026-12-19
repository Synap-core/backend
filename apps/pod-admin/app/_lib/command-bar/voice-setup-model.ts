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
 * Three kinds of engine, read from doors that already exist (no door lists
 * "the reachable transcription engines": that is computed here):
 *   1. a cloud provider the pod already has with a key, which transcribes by
 *      default (`aiProviders.list`; admins only);
 *   2. a cloud provider of the person's own, added through the existing add
 *      flow (`AddProviderModal`, prefilled) or given a key on its page;
 *   3. a tool that writes down audio on the person's computer, found by the
 *      `transcribe_media` intent (`knowledge.find`, its marketplace arm,
 *      which matches packages by their declared `provides`). That arm is the
 *      CATALOG: it never says whether the tool is already on a computer, so
 *      where it stands is read from the person's installations
 *      (`installations.list`, keyed by the same slug).
 *
 * Dictation itself goes ONLY through the AI service (`media-transcribe.ts`
 * calls `client.transcribe`), so a computer tool does not give this input a
 * microphone yet; its option says so rather than promising it.
 */

import {
  aiProviderHref,
  intelligenceHref,
  myComputerHref,
  navHref,
} from "../../../lib/console-nav";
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
 * The providers the AI service transcribes with when their config names no
 * transcription model, keyed by provider id. A MIRROR of the intelligence
 * service's `DEFAULT_TRANSCRIPTION_MODELS` (`extraction/transcription.ts`):
 * no pod door says which ids transcribe by default. The name and address
 * prefill the add form; the order puts the provider last, so adding it for
 * dictation does not change which provider answers chats.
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

/** `aiProviders.list`, the fields this reads. */
export interface SetupProviderLike {
  providerId: string;
  name: string;
  enabled: boolean;
  hasApiKey: boolean;
  /**
   * The provider's own transcription model (backend PR #2062, column
   * `transcription_model`). Absent on a pod without that column: then only
   * the default ids above transcribe.
   */
  transcriptionModel?: string | null;
}

/** It can write down speech once it is on and has a key. */
export function transcribes(p: SetupProviderLike): boolean {
  return (
    !!p.transcriptionModel?.trim() ||
    TRANSCRIBING_PRESETS.some((preset) => preset.providerId === p.providerId)
  );
}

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

/** `installations.list` (the viewer's own computers), the fields this reads. */
export interface ComputerInstallLike {
  computerId: string;
  computerName: string;
  /** The capability's catalog slug: the find's `slug`. */
  capabilityKey: string;
  status: string;
}

/** Where a computer tool stands on the viewer's computers. */
export type ToolMark = "connected" | "installing" | "failed";

const MARK_OF: Readonly<Record<string, ToolMark>> = {
  installed: "connected",
  planned: "installing",
  installing: "installing",
  updating: "installing",
  failed: "failed",
};

/** What a marked tool's row says next, naming its computer. */
const MARK_NEXT: Readonly<Record<ToolMark, VoiceSetupCopyKey>> = {
  connected: "option.tool.connected",
  installing: "option.tool.installing",
  failed: "option.tool.failed",
};

/** Most usable first: one computer that has it outweighs one on its way. */
const MARK_ORDER: readonly ToolMark[] = ["connected", "installing", "failed"];

/**
 * The tool on the viewer's computers: the most usable of its installations
 * (`installed` first, then on its way, then failed); null when it is on
 * none of them (a row being removed does not count).
 */
export function toolOnComputers(
  slug: string,
  installs: readonly ComputerInstallLike[]
): { mark: ToolMark; computerId: string; computerName: string } | null {
  let best: {
    mark: ToolMark;
    computerId: string;
    computerName: string;
  } | null = null;
  for (const row of installs) {
    const mark = row.capabilityKey === slug ? MARK_OF[row.status] : undefined;
    if (!mark) continue;
    if (!best || MARK_ORDER.indexOf(mark) < MARK_ORDER.indexOf(best.mark))
      best = {
        mark,
        computerId: row.computerId,
        computerName: row.computerName,
      };
  }
  return best;
}

// ── The view ────────────────────────────────────────────────────────────

/**
 * How long the list waits for a read before it says it could not read, with
 * Try again (a read that lands later still replaces that).
 */
export const SETUP_READ_TIMEOUT_MS = 8_000;

export type Read<T> =
  { state: "loading" } | { state: "failed" } | { state: "read"; value: T };

export type SetupAction =
  /** Open the provider's page (turn it on, or give it a key). */
  | { kind: "open"; href: string }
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

/**
 * The engines a provider row offers, for a viewer who manages providers.
 * A provider that writes down speech and is ready (on, with a key) is
 * offered too: the AI service has not taken it up, so its door is the
 * service's page.
 */
function providerOption(p: SetupProviderLike): SetupOption | null {
  if (!transcribes(p)) return null;
  const base = {
    id: `provider:${p.providerId}`,
    title: { key: "option.use", vars: { name: p.name } },
    privacy: cloudPrivacy(p.name),
  } as const;
  if (!p.hasApiKey)
    return {
      ...base,
      engine: "add-provider",
      next: { key: "option.use.addKey", vars: { name: p.name } },
      action: { kind: "open", href: aiProviderHref(p.providerId) },
    };
  if (!p.enabled)
    return {
      ...base,
      engine: "your-provider",
      next: { key: "option.use.turnOn" },
      action: { kind: "open", href: aiProviderHref(p.providerId) },
    };
  return {
    ...base,
    engine: "your-provider",
    next: { key: "option.use.checkService", vars: { name: p.name } },
    action: { kind: "open", href: intelligenceHref("service") },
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

function toolOption(
  tool: ToolMatchLike,
  installs: readonly ComputerInstallLike[]
): SetupOption {
  const base = {
    id: `tool:${tool.slug}`,
    engine: "computer-tool",
    title: { key: "option.tool", vars: { name: tool.name } },
    privacy: { key: "privacy.computer" },
    // Said even once it is connected: the microphone still goes through the
    // AI service only (`media-transcribe.ts`).
    caveat: { key: "option.tool.notDictation" },
  } as const;
  // Already on one of the viewer's computers: that computer is its door,
  // never the Marketplace entry it came from.
  const on = toolOnComputers(tool.slug, installs);
  if (on)
    return {
      ...base,
      mark: on.mark,
      next: { key: MARK_NEXT[on.mark], vars: { computer: on.computerName } },
      action: { kind: "open", href: myComputerHref(on.computerId) },
    };
  // `computers` is listed for a capability that runs on one: none of them
  // can take it means the package page will say why.
  const somewhere = (tool.computers ?? []).some((c) => c.canInstall);
  return {
    ...base,
    next: { key: somewhere ? "option.tool.install" : "option.tool.noComputer" },
    action: {
      kind: "open",
      href: `${navHref("marketplace")}/${encodeURIComponent(tool.slug)}`,
    },
  };
}

/**
 * What the setup door offers this viewer: the provider options for one who
 * manages providers (an admin), then the computer tools anyone can ask for.
 * A read still in flight waits; a failed read is said, never shown as
 * "nothing" (rule ui-composition §2). An admin's provider options do not
 * wait for the tools (a find over the whole registry, the slow read): they
 * are drawn at once, with the tools marked pending until they land.
 */
export function voiceSetupView(input: {
  /**
   * The viewer may add and change AI providers: what they may open is the
   * admin console (`useConsoleGate`), an owner with operations off included.
   */
  managesProviders: boolean;
  /** `aiProviders.list`; ignored when the viewer does not manage them. */
  providers: Read<readonly SetupProviderLike[]>;
  /** `knowledge.find` for the transcription intent. */
  tools: Read<FindAnswerLike>;
  /** `installations.list`: where those tools already are. */
  installs: Read<readonly ComputerInstallLike[]>;
}): VoiceSetupView {
  const { managesProviders, providers } = input;
  // The tools are known once both the find and the installations are.
  const tools: Read<{
    answer: FindAnswerLike;
    installs: readonly ComputerInstallLike[];
  }> =
    input.tools.state === "failed" || input.installs.state === "failed"
      ? { state: "failed" }
      : input.tools.state === "read" && input.installs.state === "read"
        ? {
            state: "read",
            value: {
              answer: input.tools.value,
              installs: input.installs.value,
            },
          }
        : { state: "loading" };
  if (managesProviders) {
    if (providers.state === "loading") return { state: "loading" };
    // An admin's provider options stand without the tools.
    if (providers.state === "failed") return { state: "failed" };
  } else {
    // A viewer without providers has only the tools to read: their
    // failure is the whole answer.
    if (tools.state === "loading") return { state: "loading" };
    if (tools.state === "failed") return { state: "failed" };
  }

  const options: SetupOption[] = [];
  if (managesProviders && providers.state === "read") {
    const rows = providers.value;
    for (const p of rows) {
      const option = providerOption(p);
      if (option) options.push(option);
    }
    for (const preset of TRANSCRIBING_PRESETS) {
      if (rows.some((p) => p.providerId === preset.providerId)) continue;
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
  if (tools.state === "read")
    for (const tool of computerTools(tools.value.answer))
      options.push(toolOption(tool, tools.value.installs));

  const toolsPending = tools.state === "loading";
  if (options.length === 0)
    return toolsPending
      ? { state: "loading" }
      : { state: "none", installHref: navHref("marketplace") };
  return { state: "options", options, toolsPending };
}
