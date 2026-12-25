/**
 * Marketplace › Catalog — the pure shaping between the pod's `marketplace.*`
 * answers and what the console says. No React, so every sentence is tested.
 *
 * Words come from `@synap-core/types/vocabulary`: a catalog kind is named by
 * the registry kind the server pairs it with (`objectKind` — a `template` is
 * a `workspace`, so it reads "Space"). The three tool-family kinds share ONE
 * user word ("Tool"), so a filter that lists them side by side uses the
 * registry's own kind labels for that family (`TOOL_KIND_LABELS`: Capability,
 * Skill) — the same door a detail page uses to name which kind of tool.
 */

import {
  TOOL_KIND_LABELS,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import { formatRelative } from "../../../../lib/format";
import type { en as installCopy } from "./install-copy";
import type { CatalogSource, InstallOutcome } from "./types";
import { readableError } from "../../../../lib/format";

/** The chip/badge word for a catalog kind, from its registry kind. */
export function catalogKindLabel(objectKind: string): string {
  return TOOL_KIND_LABELS[objectKind] ?? resolveObjectNoun(objectKind);
}

/**
 * "1 rule" / "3 rules" — both words from the vocabulary door (never `+ "s"`),
 * in `locale` when given (the console's), else the ambient catalog locale.
 */
export function countNoun(
  kind: string,
  count: number,
  locale?: Locale
): string {
  const word =
    count === 1
      ? resolveObjectNoun(kind, locale)
      : locale
        ? resolveObjectNounPlural(kind, locale)
        : resolveObjectNounPlural(kind);
  return `${count} ${word.toLowerCase()}`;
}

/**
 * The detail link for a catalog entry. `kind` and `source` ride the query:
 * a slug is unique only within (source, kind), and a request that names no
 * source reads Synap's official catalog — so a link to another source's
 * package must say which source.
 */
export function catalogDetailHref(entry: {
  kind: string;
  slug: string;
  source: string;
}): string {
  const query = new URLSearchParams({ kind: entry.kind, source: entry.source });
  return `/marketplace/${encodeURIComponent(entry.slug)}?${query}`;
}

/**
 * One line on where the catalog comes from and how fresh it is — null when the
 * pod has no source at all (the empty state says that instead).
 */
export function catalogFreshness(
  sources: Pick<
    CatalogSource,
    "name" | "enabled" | "lastSyncAt" | "unreachable"
  >[]
): string | null {
  const live = sources.filter((s) => s.enabled);
  if (live.length === 0) return null;
  return live
    .map((s) => {
      if (!s.lastSyncAt) {
        return `${s.name} has not synced yet — the pod refreshes its catalog every 10 minutes.`;
      }
      const when = formatRelative(s.lastSyncAt);
      return s.unreachable
        ? `Couldn't reach ${s.name} at the last attempt (${when}) — showing the copy the pod already has.`
        : `From ${s.name} · refreshed ${when}.`;
    })
    .join(" ");
}

/**
 * Why "Add it to my pod" is still disabled on a checked plan, in one line, or
 * null when it can be pressed. The first unmet condition wins, in the order
 * the Review step reads top to bottom. Worded in the install's catalog.
 */
export function installBlockedHint(
  t: TFunction<typeof installCopy>,
  state: {
    ok: boolean;
    /** Labels of the required fields still empty. */
    missing: string[];
    unconfirmed: boolean;
  }
): string | null {
  if (!state.ok) return t("review.blocked");
  if (state.missing.length > 0) {
    return t("review.fill", { fields: state.missing.join(", ") });
  }
  if (state.unconfirmed) return t("review.tick");
  return null;
}

export type InstallTone = "healthy" | "stale";

/**
 * Whether a tool just added can reach its service, as the pod's install
 * result says it (`result.connection`, the installed card's own connection).
 * `state` is null only when no tool needs a connection; `unverified` is a
 * connection the pod could not check.
 */
export interface InstallConnection {
  required: boolean;
  state:
    "connected" | "missing" | "expired" | "unavailable" | "unverified" | null;
}

const CONNECTION_STATES = new Set([
  "connected",
  "missing",
  "expired",
  "unavailable",
  "unverified",
]);

/**
 * The install result's `connection`, read: null when the result carries none
 * (another kind, or a pod older than the field), so nothing is claimed.
 */
export function installConnectionOf(result: unknown): InstallConnection | null {
  const c = (result as { connection?: unknown } | null)?.connection as
    { required?: unknown; state?: unknown } | null | undefined;
  if (!c || typeof c !== "object" || typeof c.required !== "boolean")
    return null;
  if (!c.required) return { required: false, state: null };
  return typeof c.state === "string" && CONNECTION_STATES.has(c.state)
    ? { required: true, state: c.state as InstallConnection["state"] }
    : { required: true, state: "unverified" };
}

export interface InstallSummary {
  /** The guides it brought that are off; absent = none. */
  guidesOff?: InstalledGuides;
  tone: InstallTone;
  sentence: string;
  /** All of a template is there but these keys or accounts of the person's. */
  waitsForSetup?: string[];
  /** With it: a part also waits on somebody's approval. */
  waitsForApproval?: boolean;
  /** The space a template built or brought up to date. */
  workspaceId: string | null;
  /** Set when the install became a proposal someone must approve. */
  proposalId: string | null;
  /**
   * A tool's connection, as the pod reported it with the install; null for
   * any other kind (and for a pod that reports none).
   */
  connection: InstallConnection | null;
}

type Bag = Record<string, unknown>;

function list(value: unknown): Bag[] {
  return Array.isArray(value)
    ? value.filter((v): v is Bag => !!v && typeof v === "object")
    : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

/** A part that failed, with the pod's sentence only when it is one. */
function nameAndWhy(name: unknown, why: unknown): string {
  const words = typeof why === "string" ? readableError(why) : undefined;
  return words ? `${String(name)} (${words})` : String(name);
}

function done(sentence: string, tone: InstallTone = "healthy"): InstallSummary {
  return {
    tone,
    sentence,
    workspaceId: null,
    proposalId: null,
    connection: null,
  };
}

function describeTemplate(result: Bag): InstallSummary {
  const workspaceId =
    typeof result.workspaceId === "string" ? result.workspaceId : null;
  const waitsForSetup = strings(result.waitsForSetup);
  if (waitsForSetup.length > 0) {
    return {
      ...done(
        `The space is there. It waits for: ${waitsForSetup.join(", ")}.`,
        "stale"
      ),
      waitsForSetup,
      waitsForApproval: result.waitsForApproval === true,
      workspaceId,
    };
  }
  const failed = list(result.layers).find((l) => l.status === "failed");
  if (failed) {
    return {
      tone: "stale",
      sentence: `The space is there, but part of the package did not apply${
        readableError(String(failed.message ?? ""))
          ? `: ${readableError(String(failed.message))}`
          : "."
      } Install again to resume.`,
      workspaceId,
      proposalId: null,
      connection: null,
    };
  }
  return {
    tone: "healthy",
    sentence:
      result.created === true
        ? "A new space was created from this package."
        : "Already installed — the pod brought the existing space in line with this package.",
    workspaceId,
    proposalId: null,
    connection: null,
  };
}

function describeAutomation(result: Bag): InstallSummary {
  const items = list(result.automations);
  const created = items.filter((a) => a.status === "created").length;
  const reused = items.filter((a) => a.status === "reused").length;
  const errors = items.filter((a) => a.status === "error");
  const parts: string[] = [];
  if (created > 0) parts.push(`Added ${countNoun("automation", created)}.`);
  if (reused > 0) {
    parts.push(
      `${countNoun("automation", reused)} ${reused === 1 ? "was" : "were"} already there.`
    );
  }
  if (errors.length > 0) {
    parts.push(
      `${countNoun("automation", errors.length)} could not be added: ${errors
        .map((e) => nameAndWhy(e.name, e.message))
        .join("; ")}.`
    );
  }
  return done(
    parts.join(" ") || "Nothing to add.",
    errors.length > 0 ? "stale" : "healthy"
  );
}

function describeView(result: Bag): InstallSummary {
  const created = strings(result.created).length;
  const updated = strings(result.updated).length;
  const failed = list(result.failed);
  const parts: string[] = [];
  if (created > 0) parts.push(`Added ${countNoun("view", created)}.`);
  if (updated > 0) parts.push(`Updated ${countNoun("view", updated)}.`);
  if (failed.length > 0) {
    parts.push(
      `${countNoun("view", failed.length)} could not be added: ${failed
        .map((f) => nameAndWhy(f.name, f.error))
        .join("; ")}.`
    );
  }
  return done(parts.join(" "), failed.length > 0 ? "stale" : "healthy");
}

/**
 * A tool: added, or brought up to date, and whether it can reach its service
 * (`result.connection`, the installed card's own). `created` is the
 * applier's ledger, never a boolean: the container's own status says whether
 * it was already there. It reads as working only when the connection is
 * connected or the tool needs none; a result that says nothing about the
 * connection (an older pod) claims nothing.
 */
function describeCapability(result: Bag): InstallSummary {
  const container = (result.created as { container?: { status?: unknown } })
    ?.container;
  const added =
    container?.status === "reused"
      ? "Already on your pod — the install brought it up to date."
      : "Installed.";
  const connection = installConnectionOf(result);
  const summary = (sentence: string, tone: InstallTone): InstallSummary => ({
    ...done(sentence, tone),
    connection,
  });
  if (!connection) {
    return summary(`${added} Could not check the connection.`, "stale");
  }
  if (!connection.required || connection.state === "connected") {
    return summary(added, "healthy");
  }
  switch (connection.state) {
    case "missing":
      return summary(`${added} Not connected yet.`, "stale");
    case "expired":
      return summary(`${added} Needs you to reconnect.`, "stale");
    case "unavailable":
      return summary(`${added} This pod can't connect it yet.`, "stale");
    default:
      return summary(`${added} Could not check the connection.`, "stale");
  }
}

/**
 * What the pod says it did, as one sentence — read from the result's own
 * fields, never inferred from the absence of an error.
 */
export function describeInstall(outcome: InstallOutcome): InstallSummary {
  const guidesOff =
    outcome.status === "proposed" ? null : installedGuidesOf(outcome.result);
  return { ...describeOutcome(outcome), ...(guidesOff ? { guidesOff } : {}) };
}

/** The guides the install left off, as the pod reports them (`guidesOff`). */
export interface InstalledGuides {
  guides: Array<{ id: string; name: string }>;
  /** The pod's sentence on the ones the reader may not turn on. */
  forOthers: string | null;
}

function installedGuidesOf(result: unknown): InstalledGuides | null {
  const raw = (result as Bag | null)?.guidesOff as
    { guides?: unknown; forOthers?: unknown } | undefined;
  if (!raw || !Array.isArray(raw.guides)) return null;
  return {
    guides: raw.guides as InstalledGuides["guides"],
    forOthers: typeof raw.forOthers === "string" ? raw.forOthers : null,
  };
}

function describeOutcome(outcome: InstallOutcome): InstallSummary {
  if (outcome.status === "proposed") {
    return {
      tone: "stale",
      sentence:
        "Sent for review. It installs once someone with access approves it.",
      workspaceId: null,
      proposalId: outcome.proposalId,
      connection: null,
    };
  }
  const result = outcome.result as Bag;
  switch (result.kind) {
    case "template":
      return describeTemplate(result);
    case "automation":
      return describeAutomation(result);
    case "view":
      return describeView(result);
    case "capability":
      return describeCapability(result);
    case "cell":
      return done(
        result.changeType === "updated"
          ? "Already installed — the pod updated it to this version."
          : "Installed."
      );
    default:
      return done("Installed.");
  }
}

/**
 * A Marketplace tab's label, with its count when the tab's list is already in
 * the cache — "Installed (14)". Unknown stays bare: never a 0 that only means
 * "not loaded yet".
 */
export function tabLabel(label: string, count: number | undefined): string {
  return count === undefined ? label : `${label} (${count})`;
}
