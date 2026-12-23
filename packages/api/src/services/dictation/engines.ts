/**
 * The dictation engines of the pod, in its order: `GET /api/media/transcribe`
 * answers them in `engines`, and `route.ts` picks from the SAME list, so what
 * is shown and what is used cannot differ.
 *
 * Read from what the pod already has, nothing copied:
 *   - service: the pod's own engine (`pod-engine-client.ts`), listed only
 *     when the operator turned it on;
 *   - provider: an `ai_providers` row that writes down speech (a default id,
 *     or a `transcription_model`), plus the AI service's own provider when it
 *     transcribes with one the pod has no row for (its registry key).
 * A tool on a computer is not one: it cannot take a microphone clip.
 * The order and the cloud switch: `pod_settings.settings.transcription`.
 */

import {
  applyTranscriptionSettings,
  DEFAULT_TRANSCRIBING_PROVIDERS,
  providerEngineId,
  providerTranscribes,
  serviceEngineId,
  type DictationEngine,
  type TranscriptionSettings,
} from "@synap-core/types/dictation";
import type { PodEngineStatus } from "./pod-engine-client.js";

/** The pod's own engine, as the stored order names it. */
export const POD_ENGINE_ID = serviceEngineId("transcription");

/** `ai_providers`, the fields this reads. */
export interface ProviderSource {
  providerId: string;
  name: string;
  enabled: boolean;
  hasApiKey: boolean;
  priority: number;
  transcriptionModel: string | null;
}

export interface DictationSources {
  providers: readonly ProviderSource[];
  settings: TranscriptionSettings;
}

/** What the AI service answered (`transcriptionStatus`), the fields this reads. */
export interface ServiceStatus {
  available: boolean;
  provider: string | null;
}

// Pod admin (console) paths, as `apps/pod-admin/lib/console-nav.ts` spells
// them (`aiProviderHref`, `intelligenceHref("service")`).
const providerHref = (id: string) =>
  `/intelligence/providers/${encodeURIComponent(id)}`;
const SERVICE_HREF = "/intelligence?section=service";

const CLOUD = {
  leavesPod: true,
  reachesThirdParty: true,
  allowedByPolicy: true,
} as const;
const ON_POD = {
  leavesPod: false,
  reachesThirdParty: false,
  allowedByPolicy: true,
} as const;

function providerEngine(
  p: ProviderSource,
  status: ServiceStatus
): DictationEngine {
  const base = {
    id: providerEngineId(p.providerId),
    kind: "provider",
    label: p.name,
    where: "cloud",
    privacy: { ...CLOUD },
  } as const;
  // The service transcribes with it now (an operator key, say): ready, whatever
  // the pod's row says.
  if (base.id === engineInUse(status))
    return { ...base, state: "ready", setupHref: providerHref(p.providerId) };
  if (!p.hasApiKey)
    return {
      ...base,
      state: "not-ready",
      reason: "no_key",
      setupHref: providerHref(p.providerId),
    };
  if (!p.enabled)
    return {
      ...base,
      state: "not-ready",
      reason: "turned_off",
      setupHref: providerHref(p.providerId),
    };
  // On with a key, and the service transcribes with nothing: it has not
  // taken this one up, and the door is the service.
  if (!status.available)
    return {
      ...base,
      state: "not-ready",
      reason: "service_not_using",
      setupHref: SERVICE_HREF,
    };
  return { ...base, state: "ready", setupHref: providerHref(p.providerId) };
}

function podEngine(status: PodEngineStatus): DictationEngine {
  return {
    id: POD_ENGINE_ID,
    kind: "service",
    label: "Speech engine on this pod",
    where: "pod",
    privacy: { ...ON_POD },
    ...(status.state === "ready"
      ? { state: "ready" }
      : { state: "not-ready", reason: "engine_down" }),
  };
}

/** The cloud engine a clip would reach: the AI service's provider, when it transcribes. */
function engineInUse(status: ServiceStatus): string | null {
  return status.available && status.provider
    ? providerEngineId(status.provider)
    : null;
}

/**
 * The engines in the pod's order, and those a clip can take, first choice
 * first (`route`): ready, allowed by the switch, and reachable. Of the ready
 * providers only the AI service's own is reachable: it picks its provider.
 *
 * Derived order (before the stored one): the pod's own engine, the providers
 * by priority (the AI service's cascade), the service's own provider. An
 * engine a stored order does not name comes after the ones it does.
 */
export function deriveDictationEngines(
  status: ServiceStatus,
  sources: DictationSources,
  pod: PodEngineStatus | null
): { engines: DictationEngine[]; route: DictationEngine[] } {
  const engines: DictationEngine[] = [
    ...(pod ? [podEngine(pod)] : []),
    ...[...sources.providers]
      .filter(providerTranscribes)
      .sort((a, b) => a.priority - b.priority)
      .map((p) => providerEngine(p, status)),
  ];

  const inUse = engineInUse(status);
  // The service transcribes with a provider the pod has no row for (its own
  // registry, an operator key): it is an engine all the same.
  if (inUse && status.provider && !engines.some((e) => e.id === inUse))
    engines.push({
      id: inUse,
      kind: "provider",
      label: DEFAULT_TRANSCRIBING_PROVIDERS[status.provider] ?? status.provider,
      where: "cloud",
      privacy: { ...CLOUD },
      state: "ready",
      setupHref: SERVICE_HREF,
    });

  const ordered = applyTranscriptionSettings(engines, sources.settings);
  return {
    engines: ordered,
    route: ordered.filter(
      (e) =>
        e.state === "ready" &&
        e.privacy.allowedByPolicy &&
        (e.kind === "service" || e.id === inUse)
    ),
  };
}

/** Read the sources. Any failed read THROWS: the caller says "could not read", never "none". */
export async function readDictationSources(): Promise<DictationSources> {
  // Imported here, not at the top: the dictation door stays light to load.
  const [{ db }, { readTranscriptionSettingsState }] = await Promise.all([
    import("@synap/database"),
    import("./settings.js"),
  ]);
  const [rows, settings] = await Promise.all([
    db.query.aiProviders.findMany(),
    readTranscriptionSettingsState(),
  ]);
  return {
    providers: rows.map((r) => ({
      providerId: r.providerId,
      name: r.name,
      enabled: r.enabled,
      hasApiKey: !!r.encryptedApiKey,
      priority: r.priority,
      transcriptionModel: r.transcriptionModel ?? null,
    })),
    settings: { order: settings.order, allowCloud: settings.allowCloud },
  };
}
