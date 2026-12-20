/**
 * The dictation engines one viewer sees (WP6 S1): `GET /api/media/transcribe`
 * answers them in `engines`, in the pod's order, beside its existing fields.
 *
 * Read from what the pod already has, nothing copied:
 *   - provider: an `ai_providers` row that writes down speech (a default id,
 *     or a `transcription_model`), plus the AI service's own provider when it
 *     transcribes with one the pod has no row for (its registry key);
 *   - tool: a catalog capability that DECLARES `transcribe_media`
 *     (`selectIntentProviders`, the one reader of `provides`), installed on
 *     one of the viewer's computers (`listInstallations`). A tool not
 *     installed is not an engine: finding one is discovery (`findByIntent`,
 *     `knowledge.find`), not this list;
 *   - service, device: reserved, none yet.
 * The order and the cloud switch: `pod_settings.settings.transcription`.
 *
 * Dictation does not route yet (S2): the POST goes through the AI service,
 * which picks its provider by its own priority. So `defaultEngineId` is the
 * engine dictation uses NOW (the service's provider), never the order's
 * first, and an installed tool is `not-used-yet`.
 */

import {
  applyTranscriptionSettings,
  DEFAULT_TRANSCRIBING_PROVIDERS,
  providerEngineId,
  providerTranscribes,
  toolEngineId,
  type DictationEngine,
  type TranscriptionSettings,
} from "@synap-core/types/dictation";

/** The intent a transcription engine declares (`0413_media_intents.sql`). */
export const TRANSCRIBE_INTENT = "transcribe_media";

/** `ai_providers`, the fields this reads. */
export interface ProviderSource {
  providerId: string;
  name: string;
  enabled: boolean;
  hasApiKey: boolean;
  priority: number;
  transcriptionModel: string | null;
}

/** One installation on the viewer's computers, the fields this reads. */
export interface InstallSource {
  computerId: string;
  computerName: string;
  capabilityKey: string;
  status: string;
}

export interface DictationSources {
  providers: readonly ProviderSource[];
  /** Catalog capabilities that declare the transcription intent. */
  transcribingTools: ReadonlyArray<{ slug: string; name: string }>;
  installs: readonly InstallSource[];
  settings: TranscriptionSettings;
}

/** What the AI service answered (`transcriptionStatus`), the fields this reads. */
export interface ServiceStatus {
  available: boolean;
  provider: string | null;
}

// Pod admin (console) paths, as `apps/pod-admin/lib/console-nav.ts` spells
// them (`aiProviderHref`, `intelligenceHref("service")`, `myComputerHref`).
const providerHref = (id: string) =>
  `/intelligence/providers/${encodeURIComponent(id)}`;
const SERVICE_HREF = "/intelligence?section=service";
const computerHref = (id: string) => `/my-devices/${encodeURIComponent(id)}`;

const CLOUD = {
  leavesPod: true,
  reachesThirdParty: true,
  allowedByPolicy: true,
} as const;
const OWN_COMPUTER = {
  leavesPod: true,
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

/** Where a tool stands on the viewer's computers: most usable first. */
const TOOL_STANDING: Readonly<
  Record<string, Pick<DictationEngine, "state" | "reason">>
> = {
  installed: { state: "not-used-yet", reason: "no_dictation_recipe" },
  planned: { state: "not-ready", reason: "installing" },
  installing: { state: "not-ready", reason: "installing" },
  updating: { state: "not-ready", reason: "installing" },
  failed: { state: "not-ready", reason: "install_failed" },
};
const STANDING_ORDER = [
  "installed",
  "planned",
  "installing",
  "updating",
  "failed",
];

function toolEngine(
  tool: { slug: string; name: string },
  installs: readonly InstallSource[]
): DictationEngine | null {
  let best: InstallSource | null = null;
  for (const row of installs) {
    if (row.capabilityKey !== tool.slug || !TOOL_STANDING[row.status]) continue;
    if (
      !best ||
      STANDING_ORDER.indexOf(row.status) < STANDING_ORDER.indexOf(best.status)
    )
      best = row;
  }
  if (!best) return null;
  return {
    id: toolEngineId(tool.slug),
    kind: "tool",
    label: tool.name,
    where: "computer",
    privacy: { ...OWN_COMPUTER },
    ...TOOL_STANDING[best.status]!,
    setupHref: computerHref(best.computerId),
    computer: { id: best.computerId, name: best.computerName },
  };
}

/** The engine dictation uses now: the AI service's provider, when it transcribes. */
export function engineInUse(status: ServiceStatus): string | null {
  return status.available && status.provider
    ? providerEngineId(status.provider)
    : null;
}

/**
 * The engines in the pod's order, and the one dictation uses now. Derived
 * order (before the stored one): the pod's providers by priority (the AI
 * service's cascade), the service's own provider, then the tools.
 */
export function deriveDictationEngines(
  status: ServiceStatus,
  sources: DictationSources
): { engines: DictationEngine[]; defaultEngineId: string | null } {
  const engines: DictationEngine[] = [...sources.providers]
    .filter(providerTranscribes)
    .sort((a, b) => a.priority - b.priority)
    .map((p) => providerEngine(p, status));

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

  const seen = new Set<string>();
  for (const tool of sources.transcribingTools) {
    if (seen.has(tool.slug)) continue;
    seen.add(tool.slug);
    const engine = toolEngine(tool, sources.installs);
    if (engine) engines.push(engine);
  }

  return {
    engines: applyTranscriptionSettings(engines, sources.settings),
    defaultEngineId: inUse,
  };
}

/**
 * Read the sources for `userId` (the tools are those on THEIR computers).
 * Any failed read THROWS: the caller says "could not read", never "none".
 */
export async function readDictationSources(
  userId: string
): Promise<DictationSources> {
  // Imported here, not at the top: the dictation door stays light to load
  // (and to test) without the installation and catalog services.
  const [
    { db },
    { readTranscriptionSettingsState },
    { AccessContext },
    installations,
    catalog,
    gap,
  ] = await Promise.all([
    import("@synap/database"),
    import("./settings.js"),
    import("../../access/index.js"),
    import("../installations/installations.js"),
    import("../capabilities/catalog-cache-query.js"),
    import("../capabilities/propose-intent-gap-install.js"),
  ]);
  const [rows, installs, entries, settings] = await Promise.all([
    db.query.aiProviders.findMany(),
    installations.listInstallations(
      AccessContext.agent({ userId, agentUserId: null })
    ),
    catalog.queryCatalogCache({ kind: "capability" }),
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
    transcribingTools: gap
      .selectIntentProviders({ entries, intent: TRANSCRIBE_INTENT })
      .candidates.map((c) => ({ slug: c.slug, name: c.name })),
    installs: installs.map((i) => ({
      computerId: i.computerId,
      computerName: i.computerName,
      capabilityKey: i.capabilityKey,
      status: i.status,
    })),
    settings: { order: settings.order, allowCloud: settings.allowCloud },
  };
}
