/**
 * Dictation engines (WP6 S1, founder 20 Dec 2026): ONE honest list of what
 * can write down speech for this pod, in an order the pod admin keeps, with a
 * switch that says whether cloud engines may be used.
 *
 * The list is DERIVED at read time (`GET /api/media/transcribe`, api
 * `services/dictation/engines.ts`); only the ORDER and the switch are stored,
 * on the singleton `pod_settings.settings.transcription`. The order holds
 * POINTERS (engine ids), never copies of a provider or a capability: an id
 * whose engine is gone is skipped at read, an engine the order does not name
 * is drawn after the ones it does.
 *
 * Routing (api `services/dictation/route.ts`): the first ready and allowed
 * engine in this order writes the audio down, then the next if it fails. The
 * AI service picks its OWN cloud provider, so the order places "the cloud"
 * (at the provider the service uses) but does not choose between providers.
 *
 * A tool on a computer is NOT a dictation engine: it cannot take a microphone
 * clip. Kind `tool` stays in the types because stored orders may name one
 * (skipped at read).
 */

/** What an engine is. `service` runs on the pod; `device` is reserved. */
export const DICTATION_ENGINE_KINDS = [
  "provider",
  "tool",
  "service",
  "device",
] as const;
export type DictationEngineKind = (typeof DICTATION_ENGINE_KINDS)[number];

/** Where the audio is written down. */
export type DictationEngineWhere = "device" | "computer" | "pod" | "cloud";

export type DictationEngineState = "ready" | "not-ready" | "not-used-yet";

/** Why an engine is not ready, or not used yet. */
export type DictationEngineReason =
  /** A provider with no key saved on the pod. */
  | "no_key"
  /** A provider turned off. */
  | "turned_off"
  /** A provider on with a key, that the AI service does not transcribe with. */
  | "service_not_using"
  /** A tool on its way to the viewer's computer. */
  | "installing"
  /** A tool whose install on the viewer's computer failed. */
  | "install_failed"
  /** A tool installed, that dictation cannot call yet (no recipe, no routing). */
  | "no_dictation_recipe"
  /** The pod's own engine is on, and does not answer. */
  | "engine_down"
  /**
   * The pod's own engine is writing down another clip. A refusal of ONE clip
   * (the POST's `code`), never a listed state: an engine busy for a few
   * seconds is still ready, and must not take the microphone away.
   */
  | "engine_busy";

export interface DictationEnginePrivacy {
  /** The audio leaves the pod (to a computer or an outside service). */
  leavesPod: boolean;
  /** An outside company hears the audio: a cloud engine. */
  reachesThirdParty: boolean;
  /** The pod's switch allows it (`allowCloud`); false only for a cloud engine with cloud off. */
  allowedByPolicy: boolean;
}

/** One engine, as `GET /api/media/transcribe` answers it in `engines`. */
export interface DictationEngine {
  /** The pointer the order stores: `provider:<providerId>`, `service:<name>`. */
  id: string;
  kind: DictationEngineKind;
  label: string;
  where: DictationEngineWhere;
  privacy: DictationEnginePrivacy;
  state: DictationEngineState;
  reason?: DictationEngineReason;
  /** Pod admin (console) path where it is set up; a provider's needs a pod admin. */
  setupHref?: string;
  /** A tool: the viewer's computer it is on (the most usable install). */
  computer?: { id: string; name: string };
}

/** The stored setting, `pod_settings.settings.transcription`. */
export interface TranscriptionSetting {
  /** Engine ids, most preferred first. */
  order: string[];
  /** Cloud engines may be used. Absent = true. */
  allowCloud: boolean;
  /** User id of the pod admin who last changed it. */
  changedBy: string;
  changedAt: string;
}

/** The setting as read: the stored one, or the default. */
export interface TranscriptionSettings {
  order: string[];
  allowCloud: boolean;
}

export const DEFAULT_TRANSCRIPTION_SETTINGS: TranscriptionSettings = {
  order: [],
  allowCloud: true,
};

/** The most ids an order keeps. */
export const ENGINE_ORDER_MAX = 50;

const ENGINE_ID = /^(provider|tool|service|device):[^\s:][^\s]{0,199}$/;

export function isEngineId(value: unknown): value is string {
  return typeof value === "string" && ENGINE_ID.test(value);
}

export const providerEngineId = (providerId: string) =>
  `provider:${providerId}`;
export const toolEngineId = (slug: string) => `tool:${slug}`;
export const serviceEngineId = (name: string) => `service:${name}`;

/**
 * An order as stored or sent: engine ids only, each once, first kept, at most
 * {@link ENGINE_ORDER_MAX}. Anything else (not an array, a malformed id) is
 * dropped, never thrown: a bad blob reads as no order.
 */
export function normaliseEngineOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const id of raw) {
    if (!isEngineId(id) || seen.has(id)) continue;
    seen.add(id);
    if (seen.size === ENGINE_ORDER_MAX) break;
  }
  return [...seen];
}

/** The stored blob as read; absent or malformed fields take the default. */
export function readTranscriptionSettings(raw: unknown): TranscriptionSettings {
  if (!raw || typeof raw !== "object")
    return { ...DEFAULT_TRANSCRIPTION_SETTINGS };
  const r = raw as { order?: unknown; allowCloud?: unknown };
  return {
    order: normaliseEngineOrder(r.order),
    allowCloud: r.allowCloud !== false,
  };
}

/**
 * A new order from an admin, merged with the stored one: the ids sent first,
 * in their order, then the stored ids the sender did not name (an engine the
 * sender cannot see, a tool on another person's computer, keeps its place
 * after them, never dropped by a reorder).
 */
export function mergeEngineOrder(
  sent: readonly string[],
  stored: readonly string[]
): string[] {
  return normaliseEngineOrder([...sent, ...stored]);
}

/**
 * The engines in the stored order, the switch applied. Engines the order
 * names come first, in its order; the others keep their derived order after
 * them. A cloud engine with cloud off stays listed, marked not allowed.
 */
export function applyTranscriptionSettings<T extends DictationEngine>(
  engines: readonly T[],
  settings: TranscriptionSettings
): T[] {
  const rank = new Map(settings.order.map((id, i) => [id, i]));
  return engines
    .map((engine, i) => ({ engine, i }))
    .sort((a, b) => {
      const ra = rank.get(a.engine.id) ?? Infinity;
      const rb = rank.get(b.engine.id) ?? Infinity;
      return ra === rb ? a.i - b.i : ra - rb;
    })
    .map(({ engine }) => ({
      ...engine,
      privacy: {
        ...engine.privacy,
        allowedByPolicy:
          !engine.privacy.reachesThirdParty || settings.allowCloud,
      },
    }));
}

/** `ids` with the one at `index` moved one place up (-1) or down (+1). */
export function moveEngine(
  ids: readonly string[],
  index: number,
  by: -1 | 1
): string[] {
  const to = index + by;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length)
    return [...ids];
  const next = [...ids];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}

/**
 * The providers the AI service transcribes with when their config names no
 * transcription model, by registry provider id. A MIRROR of the intelligence
 * service's `DEFAULT_TRANSCRIPTION_MODELS` (`extraction/transcription.ts`):
 * no pod door says which ids transcribe by default.
 */
export const DEFAULT_TRANSCRIBING_PROVIDERS: Readonly<Record<string, string>> =
  {
    groq: "Groq",
    openai: "OpenAI",
  };

/** A provider row writes down speech: it names a model, or its id has one. */
export function providerTranscribes(p: {
  providerId: string;
  transcriptionModel?: string | null;
}): boolean {
  return (
    !!p.transcriptionModel?.trim() ||
    Object.prototype.hasOwnProperty.call(
      DEFAULT_TRANSCRIBING_PROVIDERS,
      p.providerId
    )
  );
}
