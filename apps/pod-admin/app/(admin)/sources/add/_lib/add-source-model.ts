/**
 * "Add a source", pure: intent first, then who brings it (pod document
 * 2168f4cf §2, founder: "add a source should be intent first, and package
 * first (from marketplace) or user can do from scratch").
 *
 *   1. intent   What do you want to bring in? One row per intake type of
 *               `INTAKE_TYPES`, then "Something else" (from scratch). No read.
 *   2. offers   Which service sends your {plural}? `connectors.intakeOffers`,
 *               rows in the order the pod answered (connected, installed,
 *               installable); each row a door ({@link offerDoor}); the last
 *               row is "From scratch".
 *      scratch  How will it reach the pod? Three answers, a pod admin's only
 *               ({@link scratchAnswers}): a member sees them refused.
 *   3. service  Connect a broker service (the one connect widget).
 *      vault    Connect an installed package with a key: its own steps for
 *               getting one, ONE masked field, saved by
 *               `capabilities.credentials.add` ({@link vaultKeyCall}).
 *      feed     A feed to follow: its address and a space
 *               (`sourceConfigs.create`, type `rss-direct`).
 *      api      A JSON API: its address, a key if it needs one, a space
 *               (`http-api`; the key goes in `secrets`, to the vault).
 *               Both are tested, then followed and their first fetch queued,
 *               in ONE call (`sourceConfigs.createAndFollow`, {@link
 *               followOutcomeOf}); a failed test keeps the form.
 *      webhook  The webhook form, then its secret shown once.
 *      done     What comes in, and Done (the connection's page).
      synced   A feed or API, followed: whether its first sync ran, is
               running, or failed and why ({@link firstSyncView}).
 *
 * The page only draws: ordering, the door of each row, who may take which
 * answer and the address are decided here. Words are `add-source-copy.ts`;
 * intake words come from the vocabulary door, service names from the
 * service-marks door.
 */

import {
  INTAKE_TYPES,
  resolveIntakeType,
  type IntakeTypeKey,
} from "@synap-core/types/capability-intents";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { obtainOf, type Obtain } from "../../../../_lib/secret/obtain";

// ─── Step 1: the intent ─────────────────────────────────────────────

/**
 * The intake types that answer the search, in the closed list's order. The
 * search reads the words on screen (`intakeNames`, the plural nouns) and the
 * key, case-insensitive.
 */
export function intentRows(
  query: string,
  intakeNames: Readonly<Record<string, string>>
): IntakeTypeKey[] {
  const q = query.trim().toLowerCase();
  return INTAKE_TYPES.map((t) => t.key).filter(
    (k) =>
      !q || k.includes(q) || (intakeNames[k] ?? "").toLowerCase().includes(q)
  );
}

// ─── Step 2: who brings it ──────────────────────────────────────────

/** One offer of `connectors.intakeOffers`: only what this reads. */
export interface OfferInput {
  key: string;
  packageSlug?: string;
  capabilityId?: string;
  providerId?: string;
  name: string;
  state: "connected" | "installed" | "installable";
  connect: "broker" | "vault" | "none";
  arrival: "pull" | "push" | "feed";
  /**
   * The connection, when the pod names it. `intakeOffers` does not yet (S1),
   * so a connected offer opens the Sources list on its intake.
   */
  connectionId?: string | null;
}

export type OfferSource = "installed" | "providers" | "catalog";

/** A Marketplace entry, as the Marketplace modal opens one. */
export interface PackageRef {
  kind: "capability";
  slug: string;
  source?: string;
}

/** What tapping an offer does. */
export type OfferDoor =
  /** Already bringing it in: open where it shows. */
  | { kind: "open"; href: string }
  /** One step on, in this flow (connect, or the vault step S5 fills). */
  | { kind: "step"; href: string }
  /** Install it from the Marketplace modal; `then` once the pod installed it. */
  | { kind: "market"; entry: PackageRef | null; then: OfferDoor };

/** The Sources list on one intake type (its "What comes in" filter). */
export function sourcesOfIntake(intake: string): string {
  return `/sources?${new URLSearchParams({ kind: intake }).toString()}`;
}

/**
 * A package id as the catalog writes it: a bare slug (Synap's own), or
 * `<source>/<slug>` (`qualifiedPackageId`). A capability's own slug never
 * holds a "/" (`MARKETPLACE_SLUG_PATTERN`), so the first "/" is the cut.
 */
export function packageRefOf(packageSlug: string): PackageRef {
  const cut = packageSlug.indexOf("/");
  if (cut <= 0) return { kind: "capability", slug: packageSlug };
  return {
    kind: "capability",
    source: packageSlug.slice(0, cut),
    slug: packageSlug.slice(cut + 1),
  };
}

/**
 * The door of one offer:
 *   connected              its connection's page, else the Sources list on
 *                          this intake;
 *   installed · broker     the connect step for that service;
 *   installed · vault      the vault step (a placeholder until S5);
 *   installed · none       nothing to connect: the Sources list;
 *   installable            the Marketplace modal on its package, then the
 *                          door the installed offer would have (a broker one
 *                          with no provider named yet: step 2, read again).
 * An installed broker offer the pod names no provider for cannot open the
 * connect widget (it is keyed by provider): it opens the Sources list.
 */
export function offerDoor(offer: OfferInput, intake: string): OfferDoor {
  const list: OfferDoor = { kind: "open", href: sourcesOfIntake(intake) };
  switch (offer.state) {
    case "connected":
      return offer.connectionId
        ? {
            kind: "open",
            href: doneHref({
              kind: "service",
              connectionId: offer.connectionId,
            }),
          }
        : list;
    case "installed":
      if (offer.connect === "broker") {
        return offer.providerId
          ? {
              kind: "step",
              href: flowHref({
                step: "service",
                service: offer.providerId,
                intent: intake,
              }),
            }
          : list;
      }
      if (offer.connect === "vault") {
        return {
          kind: "step",
          href: flowHref({ step: "vault", service: offer.key, intent: intake }),
        };
      }
      return list;
    case "installable":
      return {
        kind: "market",
        entry: offer.packageSlug ? packageRefOf(offer.packageSlug) : null,
        // A broker package the pod names no provider for yet: step 2 again,
        // read anew, where the installed offer shows how to connect it.
        then:
          offer.connect === "broker" && !offer.providerId
            ? {
                kind: "step",
                href: flowHref({ step: "offers", intent: intake }),
              }
            : offerDoor({ ...offer, state: "installed" }, intake),
      };
  }
}

/** What step 2 draws for the read of `connectors.intakeOffers`. */
export type OffersView =
  | { state: "loading" }
  /** The read failed, or every source failed: never an empty list. */
  | { state: "failed" }
  /** Nothing brings it, and every source answered. */
  | { state: "empty" }
  /**
   * Rows in the pod's order; `unavailable` names the sources that failed
   * (offers may be missing). With every row missing and a source failed,
   * `rows` is empty and the page says only what failed, never "none".
   */
  | { state: "rows"; rows: OfferInput[]; unavailable: OfferSource[] };

const ALL_SOURCES: readonly OfferSource[] = [
  "installed",
  "providers",
  "catalog",
];

export function offersView(read: {
  isLoading: boolean;
  isError: boolean;
  data?: { offers: readonly OfferInput[]; unavailable: readonly OfferSource[] };
}): OffersView {
  if (read.isError) return { state: "failed" };
  if (read.isLoading || !read.data) return { state: "loading" };
  const { offers, unavailable } = read.data;
  if (ALL_SOURCES.every((s) => unavailable.includes(s))) {
    return { state: "failed" };
  }
  if (offers.length === 0 && unavailable.length === 0) {
    return { state: "empty" };
  }
  return { state: "rows", rows: [...offers], unavailable: [...unavailable] };
}

/** Rows drawn before "Show all N" (the list is bounded). */
export const ROW_CAP = 8;

/** The rows to draw, and how many "Show all" would add. Order is kept. */
export function capRows<T>(
  rows: readonly T[],
  all: boolean,
  cap: number = ROW_CAP
): { shown: T[]; hidden: number } {
  if (all || rows.length <= cap) return { shown: [...rows], hidden: 0 };
  return { shown: rows.slice(0, cap), hidden: rows.length - cap };
}

// ─── From scratch ───────────────────────────────────────────────────

export type ScratchWay = "webhook" | "feed" | "api";

export const SCRATCH_WAYS: readonly ScratchWay[] = ["webhook", "feed", "api"];

export type ScratchAnswer =
  | { way: ScratchWay; refused: false; href: string }
  /** A member's: shown with its reason, no door. */
  | { way: ScratchWay; refused: true };

/**
 * "How will it reach the pod?": a webhook any service can post to, a page or
 * feed to follow, an HTTP API with a key. Each makes a pod-wide source, so
 * only a pod admin takes one (`adminCreateInboundSource`); a member sees all
 * three refused, with the reason, and nothing else.
 */
export function scratchAnswers(
  isPodAdmin: boolean,
  intent: string | null
): ScratchAnswer[] {
  return SCRATCH_WAYS.map((way) =>
    isPodAdmin
      ? { way, refused: false, href: flowHref({ step: way, intent }) }
      : { way, refused: true }
  );
}

// ─── Step 3 and the landing ─────────────────────────────────────────

/** One row of `connectors.providers`: only what the landing reads. */
export interface ServiceRowInput {
  id: string;
  sourceName: string;
  connected: boolean;
  connectionId?: string;
  /** What a connection brings; `undefined` = unknown. */
  syncKinds?: ReadonlyArray<{ kind: string }>;
}

export interface ServiceEntry {
  id: string;
  name: string;
  connectionId: string | null;
  /** The intake types it brings, in the closed list's order. */
  intakes: string[];
}

const INTAKE_ORDER: readonly string[] = INTAKE_TYPES.map((t) => t.key);

/** The intake types a service brings, deduped, in the closed list's order. */
export function intakesOf(kinds: ServiceRowInput["syncKinds"]): string[] {
  const found = new Set<string>();
  for (const k of kinds ?? []) {
    const type = resolveIntakeType(k.kind);
    if (type) found.add(type);
  }
  return INTAKE_ORDER.filter((k) => found.has(k));
}

/** One entry per provider id (the first row wins), no filtering. */
export function serviceEntries(
  rows: readonly ServiceRowInput[]
): ServiceEntry[] {
  const byId = new Map<string, ServiceEntry>();
  for (const r of rows) {
    if (byId.has(r.id)) continue;
    byId.set(r.id, {
      id: r.id,
      name: r.sourceName,
      connectionId: r.connectionId ?? null,
      intakes: intakesOf(r.syncKinds),
    });
  }
  return [...byId.values()];
}

/** Where "Done" goes: the connection's page, else the list. */
export function doneHref(
  target:
    | { kind: "service"; connectionId: string | null }
    | { kind: "webhook" | "source"; sourceId: string | null }
): string {
  if (target.kind !== "service" && target.sourceId) {
    return `/sources/${encodeURIComponent(target.sourceId)}`;
  }
  if (target.kind === "service" && target.connectionId) {
    return `/sources/${encodeURIComponent(target.connectionId)}`;
  }
  return "/sources";
}

/** A webhook's form is complete: a name and a space. */
export function webhookFormReady(name: string, workspaceId: string): boolean {
  return name.trim().length > 0 && workspaceId.length > 0;
}

// ─── The flow in the address ────────────────────────────────────────

export type FlowStep =
  | "intent"
  | "offers"
  | "scratch"
  | "service"
  | "vault"
  | "webhook"
  | "feed"
  | "api"
  | "done"
  | "synced";

export interface FlowState {
  step: FlowStep;
  /** The intake type chosen at step 1 (a known key), else null. */
  intent: IntakeTypeKey | null;
  /** A provider id (`service`, `done`) or an offer key (`vault`). */
  service: string | null;
}

/** Steps written as `?step=`; `intent` and `offers` are implied. */
const WRITTEN_STEPS: readonly FlowStep[] = [
  "scratch",
  "service",
  "vault",
  "webhook",
  "feed",
  "api",
  "done",
  "synced",
];
// `synced` carries the followed source's id in `service`.
const NEEDS_SERVICE: readonly FlowStep[] = [
  "service",
  "vault",
  "done",
  "synced",
];
const ADMIN_ONLY: readonly FlowStep[] = ["webhook", "feed", "api"];

/**
 * The step the address names (`?intent=&step=&service=`), so Back works and a
 * reload lands where the person was. `?intent=<key>` alone is step 2; an
 * unknown intake key is dropped. A step that needs a service and has none, or
 * an unknown step, reads as the step before it. The from-scratch answers are
 * a pod admin's: a member's address naming one reads as "How will it reach
 * the pod?", where they see why. The vault step needs its intake (it reads
 * the offer from that intake's list). The webhook secret never rides in the
 * address: after a reload the webhook step is its form again.
 */
export function readFlow(
  params: { get(key: string): string | null },
  viewer: { isPodAdmin: boolean }
): FlowState {
  const intent = resolveIntakeType(params.get("intent")?.trim() ?? "") ?? null;
  const service = params.get("service")?.trim() || null;
  const raw = params.get("step") as FlowStep | null;
  const before: FlowState = intent
    ? { step: "offers", intent, service: null }
    : { step: "intent", intent: null, service: null };
  if (!raw || !WRITTEN_STEPS.includes(raw)) return before;
  if (ADMIN_ONLY.includes(raw) && !viewer.isPodAdmin) {
    return { step: "scratch", intent, service: null };
  }
  if (NEEDS_SERVICE.includes(raw)) {
    // The vault step reads the offer again from its intake's list: without
    // an intake there is no list to read it from.
    if (raw === "vault" && !intent) return before;
    return service ? { step: raw, intent, service } : before;
  }
  return { step: raw, intent, service: null };
}

export function flowHref(flow: {
  step: FlowStep;
  intent?: string | null;
  service?: string | null;
}): string {
  const q = new URLSearchParams();
  if (flow.intent) q.set("intent", flow.intent);
  if (flow.step !== "intent" && flow.step !== "offers")
    q.set("step", flow.step);
  if (flow.service && NEEDS_SERVICE.includes(flow.step)) {
    q.set("service", flow.service);
  }
  // Step 1 is the bare address; step 2 is its intent alone.
  if (flow.step === "intent") return "/sources/add";
  const s = q.toString();
  return s ? `/sources/add?${s}` : "/sources/add";
}

/** Where Back goes from a step: the question before it. */
export function backHref(flow: FlowState): string {
  switch (flow.step) {
    case "intent":
      return "/sources";
    case "offers":
      return flowHref({ step: "intent" });
    case "scratch":
      return flowHref({
        step: flow.intent ? "offers" : "intent",
        intent: flow.intent,
      });
    case "webhook":
    case "feed":
    case "api":
      return flowHref({ step: "scratch", intent: flow.intent });
    case "service":
    case "vault":
    case "done":
      return flowHref({
        step: flow.intent ? "offers" : "intent",
        intent: flow.intent,
      });
    // The source is made: Back would add it twice, so it goes to the list.
    case "synced":
      return "/sources";
  }
}

/**
 * "Step n of total" for a step. A service path is four steps (intent,
 * service, connect, done); from scratch is four from "Something else" and
 * five from step 2's "From scratch" (the intent was chosen first). The
 * minted secret is one after the webhook form.
 */
export function stepPosition(
  step: FlowStep | "minted",
  intent: string | null
): { n: number; total: number } {
  const viaOffers = intent !== null;
  switch (step) {
    case "intent":
      return { n: 1, total: 4 };
    case "offers":
      return { n: 2, total: 4 };
    case "service":
    case "vault":
      return { n: 3, total: 4 };
    case "done":
      return { n: 4, total: 4 };
    case "scratch":
      return { n: viaOffers ? 3 : 2, total: viaOffers ? 5 : 4 };
    case "webhook":
    case "feed":
    case "api":
      return { n: viaOffers ? 4 : 3, total: viaOffers ? 5 : 4 };
    case "minted":
    case "synced":
      return { n: viaOffers ? 5 : 4, total: viaOffers ? 5 : 4 };
  }
}

/** Why a create was refused, from the pod's error code (never its English). */
export type CreateRefusal = "forbidden" | "conflict" | "noVault" | "other";

/**
 * `noVault`: the pod's vault has no server key, so it cannot keep a key
 * (`PRECONDITION_FAILED`, `utils/vault-refusal.ts`); the words name the fix.
 */
export function createRefusalOf(
  code: string | null | undefined
): CreateRefusal {
  if (code === "FORBIDDEN") return "forbidden";
  if (code === "CONFLICT") return "conflict";
  if (code === "PRECONDITION_FAILED") return "noVault";
  return "other";
}

/** The only choice is the choice: the id to pre-pick, else none. */
export function onlySpace(
  spaces: ReadonlyArray<{ id: string }>
): string | null {
  return spaces.length === 1 ? (spaces[0]?.id ?? null) : null;
}

// ─── Step 3: a package that connects with a key ─────────────────────

/** The offer the vault step connects, read again from its intake's list. */
export interface VaultOffer {
  capabilityId: string;
  name: string;
}

/** What the vault step draws for the read of `connectors.intakeOffers`. */
export type VaultView =
  | { state: "loading" }
  | { state: "failed" }
  /** Connected since (a key saved elsewhere, another tab): nothing to ask. */
  | { state: "connected" }
  /** The list no longer offers it as a key to give: back to step 2. */
  | { state: "gone" }
  | { state: "ready"; offer: VaultOffer };

/**
 * The offer named in the address (`service` = its key). Only an installed
 * package that connects with a key is asked for one; a failed read (or the
 * installed tools that could not be read) is never "gone".
 */
export function vaultView(
  read: {
    isLoading: boolean;
    isError: boolean;
    data?: {
      offers: readonly OfferInput[];
      unavailable: readonly OfferSource[];
    };
  },
  key: string
): VaultView {
  if (read.isError) return { state: "failed" };
  if (read.isLoading || !read.data) return { state: "loading" };
  const offer = read.data.offers.find((o) => o.key === key);
  if (offer?.state === "connected") return { state: "connected" };
  if (offer?.state === "installed" && offer.connect === "vault") {
    return offer.capabilityId
      ? {
          state: "ready",
          offer: { capabilityId: offer.capabilityId, name: offer.name },
        }
      : { state: "gone" };
  }
  if (!offer && read.data.unavailable.includes("installed")) {
    return { state: "failed" };
  }
  return { state: "gone" };
}

/** A package's install param, as `capabilities.catalog` serves it. */
export interface InstallParamInput {
  name: string;
  label?: string;
  description?: string;
  secret?: boolean;
  obtain?: { url?: string; steps: string[] };
}

/** The key the package asks for: its declared words and how to get one. */
export interface KeyParam {
  label: string;
  description: string | null;
  obtain: Obtain | null;
}

/**
 * The key a package declares (its first secret install param, from the
 * catalog card of that capability), or null when it declares none: the
 * step then names the field with its own word.
 */
export function keyParamOf(
  cards: ReadonlyArray<{
    id: string | null;
    installParams?: InstallParamInput[];
  }>,
  capabilityId: string
): KeyParam | null {
  const card = cards.find((c) => c.id === capabilityId);
  const param = card?.installParams?.find((p) => p.secret);
  if (!param) return null;
  return {
    label: param.label?.trim() || humanizeToken(param.name),
    description: param.description?.trim() || null,
    obtain: obtainOf(param.obtain),
  };
}

/**
 * What `capabilities.credentials.add` is sent, or null with no key. The key
 * is the value and nothing else: no account hint (never derived from it);
 * the label the door requires is the service's own name.
 */
export function vaultKeyCall(
  offer: VaultOffer,
  key: string
): { capabilityId: string; label: string; value: string } | null {
  const value = key.trim();
  if (!value) return null;
  return {
    capabilityId: offer.capabilityId,
    label: (offer.name.trim() || offer.capabilityId).slice(0, 255),
    value,
  };
}

// ─── From scratch: a feed, a JSON API ───────────────────────────────

/** An http(s) address as typed, normalised; null when it is not one. */
export function httpUrlOf(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/** The source's name: its address without the scheme (what a person reads). */
export function sourceNameOf(url: string): string {
  const u = new URL(url);
  const path = u.pathname.replace(/\/+$/, "");
  return `${u.host}${path}`.slice(0, 255);
}

/** What `sourceConfigs.create` is sent. */
export interface ScratchCreateCall {
  providerType: "rss-direct" | "http-api";
  name: string;
  config: Record<string, string>;
  workspaceId: string;
  /** The key, to the vault: the stored config holds only its reference. */
  secrets?: Array<{ field: string; value: string }>;
}

/** Where an API key goes: the bearer header the API is called with. */
export const API_KEY_FIELD = "headers.Authorization";

/** What is missing from a from-scratch form, in field order. */
export function scratchProblems(form: {
  url: string;
  workspaceId: string;
}): Array<"url" | "space"> {
  const out: Array<"url" | "space"> = [];
  if (!httpUrlOf(form.url)) out.push("url");
  if (!form.workspaceId) out.push("space");
  return out;
}

/**
 * The create call for a from-scratch answer, or null while the form is not
 * complete. A feed is `rss-direct` (its address); a JSON API is `http-api`
 * (its address, read with no mapping), with its key, when given, sent as
 * `secrets` so it goes to the vault and never into the stored config.
 */
export function scratchCall(
  way: "feed" | "api",
  form: { url: string; key?: string; workspaceId: string }
): ScratchCreateCall | null {
  const url = httpUrlOf(form.url);
  if (!url || !form.workspaceId) return null;
  const name = sourceNameOf(url);
  if (way === "feed") {
    return {
      providerType: "rss-direct",
      name,
      config: { url },
      workspaceId: form.workspaceId,
    };
  }
  const key = form.key?.trim() ?? "";
  return {
    providerType: "http-api",
    name,
    config: { endpoint: url },
    workspaceId: form.workspaceId,
    ...(key
      ? { secrets: [{ field: API_KEY_FIELD, value: `Bearer ${key}` }] }
      : {}),
  };
}

/**
 * What `sourceConfigs.createAndFollow` answered: followed lands on the
 * "first sync" step of the new source; unreachable keeps the form with the
 * pod's reason as the detail (the page shows it only when it reads as a
 * sentence, `readableError`). The pod removed the source in that case.
 */
export type FollowOutcome =
  | { state: "followed"; href: string }
  | { state: "unreachable"; detail: string | null };

export function followOutcomeOf(
  intent: string | null,
  result:
    | { status: "followed"; sourceConfigId: string }
    | { status: "unreachable"; error?: string | null }
): FollowOutcome {
  return result.status === "followed"
    ? {
        state: "followed",
        href: flowHref({
          step: "synced",
          intent,
          service: result.sourceConfigId,
        }),
      }
    : { state: "unreachable", detail: result.error?.trim() || null };
}

// ─── The first sync, as the done step says it ───────────────────────

/** One subscription, as `sourceSubscriptions.listBySourceConfig` serves it. */
export interface SubscriptionInput {
  status: string;
  lastFetchedAt: string | Date | null;
  errorMessage: string | null;
  createdAt: string | Date;
}

/** A first sync with no answer after this long is "late", not "running". */
export const FIRST_SYNC_LATE_MS = 2 * 60 * 1000;

/**
 * What the "first sync" step draws. A failed read is `readFailed`, never
 * "nothing yet"; a sync that failed carries the pod's reason.
 *   running     followed, no check recorded yet (the page keeps asking)
 *   late        still no check after {@link FIRST_SYNC_LATE_MS}: the first
 *               fetch did not start; the scheduled one will run it
 *   synced      a check ran; `at` is when
 *   failed      the check failed (`detail` is the pod's reason, or null)
 *   paused      followed but paused: no check will run
 *   notFollowed the source has no subscription (removed since, or never made)
 */
export type FirstSyncView =
  | { state: "loading" }
  | { state: "readFailed" }
  | { state: "running" }
  | { state: "late" }
  | { state: "synced"; at: Date }
  | { state: "failed"; detail: string | null }
  | { state: "paused" }
  | { state: "notFollowed" };

export function firstSyncView(
  read: {
    isLoading: boolean;
    isError: boolean;
    data?: readonly SubscriptionInput[];
  },
  now: Date
): FirstSyncView {
  if (read.isError) return { state: "readFailed" };
  if (read.isLoading || !read.data) return { state: "loading" };
  const sub = read.data[0];
  if (!sub) return { state: "notFollowed" };
  if (sub.status === "error") {
    return { state: "failed", detail: sub.errorMessage?.trim() || null };
  }
  if (sub.status === "paused") return { state: "paused" };
  if (sub.lastFetchedAt) {
    return { state: "synced", at: new Date(sub.lastFetchedAt) };
  }
  const age = now.getTime() - new Date(sub.createdAt).getTime();
  return { state: age > FIRST_SYNC_LATE_MS ? "late" : "running" };
}

/** How often the step asks again while the first sync has not answered. */
export const FIRST_SYNC_POLL_MS = 2000;

/** The refetch interval for a read: only while the first sync is running. */
export function firstSyncPollMs(view: FirstSyncView): number | false {
  return view.state === "running" ? FIRST_SYNC_POLL_MS : false;
}
