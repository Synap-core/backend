/**
 * What `/intelligence` decides, apart from how it draws: the three tabs (Your
 * AI, Models, Service) and the provider and service pages. Pure, so each rule
 * runs in a test.
 *
 * Every rule here reads a door the desktop reads too (founder, 28 Nov 2026:
 * pod admin and the desktop show providers and routing through the SAME
 * doors): `synapAi.status` / `synapAi.runsOn`, `aiProviders.list` /
 * `aiProviders.selectable`, `intelligenceRegistry.list` / `.get`. A
 * provider's state is the shared connection rule (`resolveModelConnection`,
 * the desktop's `providerMark`), never a second table.
 */

import { resolveModelConnection } from "@synap-core/types/membrane";
import {
  RUN_CHOICE_PROVIDER_KEY_LABELS,
  resolveConnectionStateLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import type { IntelligenceSection } from "../../../../lib/console-nav";
import type { StatusMark } from "../../components/status-pill";
import { unitTonePill } from "../../components/status-tone";

type Pill = StatusMark;

// ── The page ────────────────────────────────────────────────────────────

/** The query param that names the tab (`/intelligence?section=models`). */
export const INTELLIGENCE_TAB_PARAM = "section";

/**
 * The tabs, in order. The first is the default and is encoded by omitting
 * the param, so `/intelligence` lands on Your AI; the pod's "not connected"
 * refusal links `?section=your-ai` (`intelligenceHref`).
 */
export const INTELLIGENCE_TABS = [
  { key: "your-ai", label: "Your AI" },
  { key: "models", label: "Models" },
  { key: "service", label: "Service" },
] as const satisfies ReadonlyArray<{
  key: IntelligenceSection;
  label: string;
}>;

// ── Your AI ─────────────────────────────────────────────────────────────

/** `synapAi.status`, the fields this page reads. */
export interface SynapAiStatusLike {
  connected: boolean;
  paused: boolean;
  grants: ReadonlyArray<{
    permissions: readonly string[];
    workspaceIds?: readonly string[] | null;
  }>;
}

export type YourAiAction = "choose-access" | "resume";

export interface YourAiView {
  status: Pill;
  /** One sentence: what the person's Synap AI does now. */
  sentence: string;
  /** The one thing to do: resume when paused, else choose what it may read. */
  primary: YourAiAction;
}

/**
 * Paused wins over connected: a paused Synap AI keeps its grants but does
 * nothing, and every app chat is refused (`synapAiGate`, `SYNAP_AI_PAUSED`).
 * Not connected = no live grant, so every app chat is refused too.
 */
export function yourAiView(s: SynapAiStatusLike): YourAiView {
  if (s.paused)
    return {
      status: { kind: "stale", label: resolveStatusLabel("paused") },
      sentence:
        "Paused: it takes no work, and apps cannot chat with it until you resume it.",
      primary: "resume",
    };
  if (!s.connected)
    return {
      status: {
        kind: "stale",
        label: resolveConnectionStateLabel("available"),
      },
      sentence:
        "Apps cannot chat with it yet: choose what it may read, and they can.",
      primary: "choose-access",
    };
  return {
    status: {
      kind: "healthy",
      label: resolveConnectionStateLabel("ready"),
      quiet: true,
    },
    sentence: "Apps can chat with it, within what you let it read.",
    primary: "choose-access",
  };
}

/** How many permission lines show before "and N more". */
export const READ_LINES_CAP = 6;

/**
 * What it may read, in words: one line per distinct permission (in the
 * order the grants hold them), capped, and where (every space, or a count).
 */
export function whatItMayRead(
  grants: SynapAiStatusLike["grants"],
  label: (permission: string) => string
): { lines: string[]; more: number; where: string | null } {
  const seen = new Set<string>();
  for (const g of grants) for (const p of g.permissions) seen.add(label(p));
  const all = [...seen];
  if (all.length === 0) return { lines: [], more: 0, where: null };
  const spaces = new Set<string>();
  let everywhere = false;
  for (const g of grants) {
    if (!g.workspaceIds || g.workspaceIds.length === 0) everywhere = true;
    else for (const w of g.workspaceIds) spaces.add(w);
  }
  const where = everywhere
    ? "In every space you can open"
    : `In ${spaces.size} ${spaces.size === 1 ? "space" : "spaces"}`;
  return {
    lines: all.slice(0, READ_LINES_CAP),
    more: Math.max(0, all.length - READ_LINES_CAP),
    where,
  };
}

/** `synapAi.runsOn`: the run choice's own read. */
export interface RunsOnLike {
  providerId: string | null;
  name: string;
  key: string;
}

/** "Anthropic (your key)", or "Synap credits" when it runs on no key of yours. */
export function runsOnLine(p: RunsOnLike): string {
  const whose =
    (RUN_CHOICE_PROVIDER_KEY_LABELS as Readonly<Record<string, string>>)[
      p.key
    ] ?? "";
  return whose ? `${p.name} (${whose})` : p.name;
}

// ── Models ──────────────────────────────────────────────────────────────

/** `aiProviders.list`, the fields this page reads. */
export interface ProviderLike {
  providerId: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  hasApiKey: boolean;
  priority: number;
  models: ReadonlyArray<{ id: string }>;
  /** Speech-to-text model (backend #2062); null: the AI service's default. */
  transcriptionModel?: string | null;
}

export interface ProviderRowView {
  /** Null when it works: a ready connection carries no chip on a row. */
  status: Pill | null;
  /** The detail page's mark, ready included. */
  pagePill: Pill;
  line: string;
}

/** "openrouter.ai/api/v1" from "https://openrouter.ai/api/v1/". */
export function hostOf(baseUrl: string): string {
  return baseUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

export function modelCount(n: number): string {
  return n === 0 ? "No models listed" : `${n} ${n === 1 ? "model" : "models"}`;
}

/**
 * One provider's row: its state through the shared connection rule (Off,
 * Not connected = no key, Failing = the last check failed here, Connected),
 * then its order, model count and host.
 */
export function providerRowView(
  p: ProviderLike,
  lastTestFailed?: boolean | null
): ProviderRowView {
  const view = resolveModelConnection({
    enabled: p.enabled,
    hasKey: p.hasApiKey,
    lastTestFailed,
  });
  const pill: Pill = { kind: unitTonePill(view.tone), label: view.label };
  return {
    status: view.showChip ? pill : null,
    pagePill: pill,
    line: [`#${p.priority}`, modelCount(p.models.length), hostOf(p.baseUrl)]
      .filter(Boolean)
      .join(" · "),
  };
}

/** Cascade order: lower priority first, then id (the IS routing order). */
export function byOrder<
  P extends Pick<ProviderLike, "priority" | "providerId">,
>(rows: readonly P[]): P[] {
  return rows
    .slice()
    .sort(
      (a, b) =>
        a.priority - b.priority || a.providerId.localeCompare(b.providerId)
    );
}

/** The models a check found that the provider does not list yet. */
export function modelsToAdd(
  declared: ReadonlyArray<{ id: string }>,
  probed: readonly string[]
): string[] {
  const have = new Set(declared.map((m) => m.id));
  return [...new Set(probed)].filter((id) => !have.has(id));
}

/** The provider's list with `ids` appended, every declared field kept. */
export function withModels<M extends { id: string }>(
  declared: readonly M[],
  ids: readonly string[]
): Array<M | { id: string }> {
  const add = modelsToAdd(declared, ids).map((id) => ({ id }));
  return [...declared, ...add];
}

/**
 * What an edit of the provider's transcription model sends: only a change.
 * Blank stands for "the AI service's default for this provider id"
 * (`push-providers-to-is.ts` omits a blank model), so clearing a stored
 * model sends "" and an untouched field sends nothing.
 */
export function transcriptionPatch(
  stored: string | null | undefined,
  typed: string
): { transcriptionModel?: string } {
  const next = typed.trim();
  return next === (stored?.trim() ?? "") ? {} : { transcriptionModel: next };
}

/** `aiProviders.selectable`, the fields a picker reads. */
export interface SelectableLike {
  id: string;
  label: string;
  providerName: string;
  isDefault: boolean;
}

export interface PickerOption {
  key: string;
  label: string;
  /** The stored id names no model apps can choose any more. */
  missing?: boolean;
}

/**
 * The options of an image or embedding model picker: every model apps can
 * choose, and the stored one too when it is no longer among them (said, not
 * dropped: a picker that silently shows "none" would lie about the setting).
 */
export function pickerOptions(
  models: readonly SelectableLike[],
  current: string | null
): PickerOption[] {
  const options: PickerOption[] = models.map((m) => ({
    key: m.id,
    label: `${m.label} · ${m.providerName}`,
  }));
  if (current && !models.some((m) => m.id === current))
    options.push({
      key: current,
      label: `${current} (no longer offered)`,
      missing: true,
    });
  return options;
}

// ── Service ─────────────────────────────────────────────────────────────

/** `intelligenceRegistry.list`, the fields this page reads. */
export interface ServiceLike {
  id: string;
  serviceId: string;
  name: string;
  status: string;
  enabled: boolean;
  /** The resolver's verdict: what a space with no pin routes to. */
  isDefault: boolean;
}

/** The service that answers: the one the pod's resolver picks, or none. */
export function answeringService<S extends ServiceLike>(
  rows: readonly S[]
): S | null {
  return rows.find((s) => s.isDefault) ?? null;
}

/**
 * How the answering service was chosen, from its stored `is_default` flag
 * (`intelligenceRegistry.get`): marked as the default, or picked because it
 * is the first working one (the resolver's failover).
 */
export function howChosen(flaggedDefault: boolean): string {
  return flaggedDefault
    ? "Marked as the pod's default"
    : "The first working service (none is marked as the default)";
}

/**
 * The last health check's verdict (`last_health_status`, written by the
 * health worker and by Check now). Never checked is not healthy.
 */
export function serviceHealthPill(status: string | null | undefined): Pill {
  switch (status) {
    case "healthy":
      return { kind: "healthy", label: "Healthy", quiet: true };
    case "degraded":
      return { kind: "stale", label: "Degraded" };
    case "unhealthy":
      return { kind: "down", label: "Not answering" };
    case "unmonitored":
      return { kind: "stale", label: "Not monitored" };
    default:
      return { kind: "unknown", label: "Not checked yet" };
  }
}

/**
 * A registered service's own state (`status`, `enabled`), the words the
 * console already gave it. Not the vocabulary's status table: there
 * `suspended` reads "Payment needed", a subscription's word, not a service's.
 */
export function serviceStatePill(
  s: Pick<ServiceLike, "status" | "enabled">
): Pill {
  if (!s.enabled)
    return { kind: "unknown", label: resolveConnectionStateLabel("off") };
  switch (s.status) {
    case "active":
      return {
        kind: "healthy",
        label: resolveConnectionStateLabel("ready"),
        quiet: true,
      };
    case "suspended":
      return { kind: "stale", label: "Suspended" };
    case "inactive":
      return { kind: "down", label: "Inactive" };
    default:
      return { kind: "unknown", label: s.status };
  }
}
