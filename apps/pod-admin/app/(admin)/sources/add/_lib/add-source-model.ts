/**
 * "Add a source", pure: ONE grid with two halves (Sources redesign, pod
 * document 71c39d04; the founder validated the prototype, 23 Dec 2026).
 *
 *   grid     From a tool: the services of `connectors.intakeOffers` (every
 *            intake type, one read), with their logos, searchable; the intake
 *            types are FILTER chips on it ({@link gridTools}), kept in the
 *            address as `?intent=` (`?service=` narrows to one service's
 *            tools). A connected tool adds another account (two accounts of
 *            one service are ONE source with two connections: {@link
 *            offerDoor}). From an address: a web page or feed, an API, a
 *            service that sends to the pod ({@link scratchAnswers}); a
 *            member sees one line saying a pod admin adds them.
 *   service  Connect a broker service (the one connect widget).
 *   vault    Connect an installed package with a key: its own steps for
 *            getting one, ONE masked field, saved by
 *            `capabilities.credentials.add` ({@link vaultKeyCall}).
 *   feed     A feed to follow: its address and a space
 *            (`sourceConfigs.create`, type `rss-direct`).
 *   api      A JSON API: its address, a key if it needs one, a space
 *            (`http-api`; the key goes in `secrets`, to the vault).
 *            Both are tested, then followed and their first fetch queued,
 *            in ONE call (`sourceConfigs.createAndFollow`, {@link
 *            followOutcomeOf}); a failed test keeps the form.
 *   webhook  The webhook form, then its secret shown once.
 *   done     What comes in, and Done (the connection's page).
 *   synced   A feed or API, followed: whether its first sync ran, is
 *            running, or failed and why ({@link firstSyncView}).
 *
 * The page only draws: the tools shown, the door of each, who may take which
 * address answer and the address are decided here. Words are
 * `add-source-copy.ts`; intake words come from the vocabulary door, service
 * names from the service-marks door.
 */

import {
  INTAKE_TYPES,
  recordKindOfIntakeKey,
  resolveIntakeType,
  type IntakeTypeKey,
} from "@synap-core/types/capability-intents";
import { resolveServiceFamily } from "@synap-core/types/service-marks";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { obtainOf, type Obtain } from "../../../../_lib/secret/obtain";
import {
  isProposalUndecided,
  type ProposalStatusValue,
} from "@synap-core/types/proposals/attention";
import {
  isCodeHostProvider,
  type ProviderConnectView,
} from "../../../../_lib/connect/provider-connect-model";
import {
  readLandingParams,
  type LandingAsk,
} from "../../../../accounts/connect/_lib/landing-model";

// ─── The grid: From a tool ──────────────────────────────────────────

/** One offer of `connectors.intakeOffers`: only what this reads. */
export interface OfferInput {
  key: string;
  packageSlug?: string;
  capabilityId?: string;
  providerId?: string;
  name: string;
  state: "connected" | "installed" | "installable" | "not_offered";
  connect: "broker" | "vault" | "none";
  arrival: "pull" | "push" | "feed";
  /** Every intake type it brings (the filter chips narrow by these). */
  intakes: readonly string[];
  /** The kinds it brings as records (a `record.<kind>` filter narrows by these). */
  recordKinds?: readonly string[];
  /**
   * The connection, when the pod names it (a broker account). A connected
   * offer with none opens the Sources list.
   */
  connectionId?: string | null;
}

/**
 * `not_offered`: installed, but the pod has nothing to connect it through yet
 * (a pod admin sets it up). The tile says so and has no door: a Connect would
 * fail. An admin reads what to do, a member that a pod admin sets it up.
 */
export function offerSetupNote(
  offer: OfferInput,
  isPodAdmin: boolean
): "admin" | "member" | null {
  if (offer.state !== "not_offered") return null;
  return isPodAdmin ? "admin" : "member";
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
export function sourcesOfIntake(intake: string | null): string {
  // The list filters by TYPE: a `record.<kind>` key reads as its type.
  const type = intake && (resolveIntakeType(intake) ?? intake);
  return type
    ? `/sources?${new URLSearchParams({ kind: type }).toString()}`
    : "/sources";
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
 *   connected · broker     the connect step again (another account of the
 *                          same service); "Open" ({@link offerOpenDoor}) is
 *                          its page;
 *   connected · other      its connection's page, else the Sources list (on
 *                          the chip's intake, when one is on);
 *   installed · broker     the connect step for that service;
 *   installed · vault      the vault step (a placeholder until S5);
 *   installed · none       nothing to connect: the Sources list;
 *   installable            the Marketplace modal on its package, then the
 *                          door the installed offer would have (a broker one
 *                          with no provider named yet: the grid, read again).
 * An installed broker offer the pod names no provider for cannot open the
 * connect widget (it is keyed by provider): it opens the Sources list.
 */
export function offerDoor(offer: OfferInput, intake: string | null): OfferDoor {
  const list: OfferDoor = { kind: "open", href: sourcesOfIntake(intake) };
  switch (offer.state) {
    case "connected":
      // Two accounts of one service are ONE source with two connections: a
      // connected broker tile adds another account; "Open" is its other door
      // ({@link offerOpenDoor}).
      if (offer.connect === "broker" && offer.providerId) {
        return {
          kind: "step",
          href: flowHref({
            step: "service",
            service: offer.providerId,
            intent: intake,
            add: true,
          }),
        };
      }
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
    // No door: the tile is not pressable ({@link offerSetupNote}).
    case "not_offered":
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
                href: flowHref({ step: "grid", intent: intake }),
              }
            : offerDoor({ ...offer, state: "installed" }, intake),
      };
  }
}

/**
 * The second door of a connected broker tile: where its connections show
 * (its page, else the Sources list). Other tiles have one door.
 */
export function offerOpenDoor(
  offer: OfferInput,
  intake: string | null
): OfferDoor | null {
  if (
    offer.state !== "connected" ||
    offer.connect !== "broker" ||
    !offer.providerId
  ) {
    return null;
  }
  return offer.connectionId
    ? {
        kind: "open",
        href: doneHref({ kind: "service", connectionId: offer.connectionId }),
      }
    : { kind: "open", href: sourcesOfIntake(intake) };
}

/** Two service ids that are one family (`google` and `google-mail`, `gmail`). */
export function sameServiceFamily(a: string, b: string): boolean {
  const fa = resolveServiceFamily(a);
  const fb = resolveServiceFamily(b);
  return fa !== null && fa === fb;
}

/**
 * The provider the connect step opens for the service the address names. A
 * family key that is not itself a provider (`google`) opens the one provider of
 * that family; null = several or none, so the grid shows the family's tools.
 * Anything else is left as named, as is every name while the providers are
 * unread (`null`) and a code host (not a broker provider).
 */
export function connectTargetOf(
  service: string,
  providerIds: readonly string[] | null
): string | null {
  if (
    !providerIds ||
    isCodeHostProvider(service) ||
    providerIds.includes(service) ||
    resolveServiceFamily(service) !== service
  ) {
    return service;
  }
  const family = providerIds.filter((id) => sameServiceFamily(service, id));
  return family.length === 1 ? family[0]! : null;
}

/** What the grid's tools half draws for the read of `connectors.intakeOffers`. */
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

/**
 * The filter's values: the closed list of intake types, in its order. The one
 * on is the address's `?intent=`.
 */
export const INTAKE_FILTERS: readonly IntakeTypeKey[] = INTAKE_TYPES.filter(
  // A declared record has no one word for a person: its kinds are named.
  (t) => t.shape !== "record/declared"
).map((t) => t.key);

/**
 * The tools the grid shows: the chip's intake (or the address's
 * `record.<kind>`) narrows the offers to those that bring it, the search to those whose name or key holds the words
 * (case-insensitive). The pod's order is kept.
 */
export function gridTools(
  offers: readonly OfferInput[],
  filter: { intake: string | null; query: string; service?: string | null }
): OfferInput[] {
  const q = filter.query.trim().toLowerCase();
  const family = filter.service ?? null;
  const kind = filter.intake ? recordKindOfIntakeKey(filter.intake) : undefined;
  return offers.filter(
    (o) =>
      (!filter.intake ||
        (kind
          ? !!o.recordKinds?.includes(kind)
          : o.intakes.includes(filter.intake))) &&
      (!family || sameServiceFamily(family, o.providerId ?? o.key)) &&
      (!q ||
        o.name.toLowerCase().includes(q) ||
        o.key.toLowerCase().includes(q))
  );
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

// ─── The grid: From an address ──────────────────────────────────────

export type ScratchWay = "webhook" | "feed" | "api";

export const SCRATCH_WAYS: readonly ScratchWay[] = ["webhook", "feed", "api"];

export type ScratchAnswer =
  | { way: ScratchWay; refused: false; href: string }
  /** A member's: shown with its reason, no door. */
  | { way: ScratchWay; refused: true };

/**
 * "From an address": a webhook any service can post to, a page or feed to
 * follow, an HTTP API with a key. Each makes a pod-wide source, so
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

// ─── Follow events: a service that posts straight to the pod ────────

/** The services that can post their events to the pod and become typed facts. */
export type FollowService = "github";

/** The service a grid (`?service=`) follows events of, else null. */
export function followServiceOf(
  service: string | null | undefined
): FollowService | null {
  return resolveServiceFamily(service) === "github" ? "github" : null;
}

export type FollowAnswer =
  | { service: FollowService; refused: false; href: string }
  /** A member's: told who can set it up, no door. */
  | { service: FollowService; refused: true };

/** "Follow events" beside connecting the account: a pod admin's, a member is told so. */
export function followAnswer(
  service: string | null | undefined,
  isPodAdmin: boolean,
  intent: string | null
): FollowAnswer | null {
  const follow = followServiceOf(service);
  if (!follow) return null;
  return isPodAdmin
    ? {
        service: follow,
        refused: false,
        href: flowHref({ step: "follow", intent, service: follow }),
      }
    : { service: follow, refused: true };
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
  | "grid"
  | "service"
  | "vault"
  | "webhook"
  | "follow"
  | "feed"
  | "api"
  | "done"
  | "synced";

export interface FlowState {
  step: FlowStep;
  /**
   * The filter chip that is on (a known intake type), or the full
   * `record.<kind>` key the address names, else null.
   */
  intent: IntakeTypeKey | `record.${string}` | null;
  /**
   * A provider id (`service`, `done`) or an offer key (`vault`); on the grid,
   * the service whose tools it shows (`?service=`).
   */
  service: string | null;
  /** `add=1`: add ANOTHER account of a service that is already connected. */
  add?: boolean;
  /**
   * The success step only (`done`): the broker connection a sign-in just
   * added or reconnected (`connection=`), so the step names that account,
   * and `reconnected=1` when it replaced one. Read from the address because
   * the connect step hands over by navigating; a wrong id names nothing.
   */
  connection?: string;
  reconnected?: boolean;
}

/** A broker connection id as the address may carry it: bounded, no spaces. */
const CONNECTION_ID = /^[A-Za-z0-9._:@-]{1,200}$/;

/** Steps written as `?step=`; the grid is the bare address. */
const WRITTEN_STEPS: readonly FlowStep[] = [
  "service",
  "vault",
  "webhook",
  "follow",
  "feed",
  "api",
  "done",
  "synced",
];
// `synced` carries the followed source's id in `service`.
const NEEDS_SERVICE: readonly FlowStep[] = [
  "service",
  "vault",
  "follow",
  "done",
  "synced",
];
const ADMIN_ONLY: readonly FlowStep[] = ["webhook", "follow", "feed", "api"];

/**
 * The step the address names (`?intent=&step=&service=`), so Back works and a
 * reload lands where the person was. The bare address (or `?intent=<key>`
 * alone) is the grid, with that chip on; an unknown intake key is dropped.
 * `?intake=record.<kind>` (a kind's "Add a source") is the same filter on ONE
 * kind; its key is kept whole. A
 * step that needs a service and has none, or an unknown step (the retired
 * `scratch` too), reads as the grid. The address answers (feed, API, webhook)
 * are a pod admin's: a member's address naming one reads as the grid, where
 * they see them refused. The webhook secret never rides in the address: after
 * a reload the webhook step is its form again.
 */
export function readFlow(
  params: { get(key: string): string | null },
  viewer: { isPodAdmin: boolean }
): FlowState {
  const asked = (params.get("intake") ?? params.get("intent"))?.trim() ?? "";
  const intent: FlowState["intent"] = recordKindOfIntakeKey(asked)
    ? (asked as `record.${string}`)
    : (resolveIntakeType(asked) ?? null);
  const service = params.get("service")?.trim() || null;
  const raw = params.get("step") as FlowStep | null;
  const grid: FlowState = { step: "grid", intent, service: null };
  // The bare address with `?service=` (the service page's "Add a connection")
  // is the grid on that service's tools.
  if (!raw) return { ...grid, service };
  if (!WRITTEN_STEPS.includes(raw)) return grid;
  if (ADMIN_ONLY.includes(raw) && !viewer.isPodAdmin) return grid;
  // `follow` names a service that posts its events (GitHub), nothing else.
  if (raw === "follow" && !followServiceOf(service)) return grid;
  if (NEEDS_SERVICE.includes(raw)) {
    const add = params.get("add") === "1" ? { add: true } : {};
    const connection = params.get("connection")?.trim() ?? "";
    const landed =
      raw === "done" && CONNECTION_ID.test(connection)
        ? {
            connection,
            ...(params.get("reconnected") === "1" ? { reconnected: true } : {}),
          }
        : {};
    return service ? { step: raw, intent, service, ...add, ...landed } : grid;
  }
  return { step: raw, intent, service: null };
}

export function flowHref(flow: {
  step: FlowStep;
  intent?: string | null;
  service?: string | null;
  add?: boolean;
  connection?: string | null;
  reconnected?: boolean;
}): string {
  const q = new URLSearchParams();
  if (flow.intent) q.set("intent", flow.intent);
  if (flow.step !== "grid") q.set("step", flow.step);
  if (
    flow.service &&
    (flow.step === "grid" || NEEDS_SERVICE.includes(flow.step))
  ) {
    q.set("service", flow.service);
  }
  if (flow.add) q.set("add", "1");
  if (flow.step === "done" && flow.connection) {
    q.set("connection", flow.connection);
    if (flow.reconnected) q.set("reconnected", "1");
  }
  const s = q.toString();
  return s ? `/sources/add?${s}` : "/sources/add";
}

/** The same step, keeping where the flow goes back to once connected. */
export function withReturn(
  href: string,
  returnTo: string | null,
  appReturn: AppReturn | null = null
): string {
  const back: Record<string, string> | null = returnTo
    ? { return: returnTo }
    : appReturn
      ? { return: appReturn.url, app: appReturn.app }
      : null;
  if (!back) return href;
  return `${href}${href.includes("?") ? "&" : "?"}${new URLSearchParams(back)}`;
}

/** An app's id and the https address it asked to be sent back to. */
export interface AppReturn {
  app: string;
  url: string;
}

const APP_ID = /^[A-Za-z0-9_-]{1,200}$/;

// ─── The connect step's link: an ask to answer, an approval, a way back ──

/**
 * What a link into the connect step carries besides the service (the pod's
 * `sourcesConnectUrl`; the retired /accounts/connect redirects here with the
 * same names): `session` + `label` + `fp` (the owed ask the connection
 * answers), `proposal` (an install awaiting approval), `return` (where to go
 * once connected: a path this console serves, never another site).
 */
export interface ConnectParams {
  /** The whole owed slot, only when the link names all three parts. */
  ask: LandingAsk | null;
  proposalId: string | null;
  returnTo: string | null;
  /**
   * An APP's https address to go back to (`return` + `app`, from the pod's
   * providers door for an app). Only read here, never followed: the pod
   * checks it against the app's registered redirect URIs first
   * (`connectors.appReturn`).
   */
  appReturn: AppReturn | null;
  /** `replaces`: a reconnect, of this broker connection alone. */
  replaces?: string;
}

export function readConnectParams(params: {
  get(key: string): string | null;
}): ConnectParams {
  const source: Record<string, string | undefined> = {};
  for (const k of ["session", "ask", "label", "fp", "proposal", "return"]) {
    source[k] = params.get(k) ?? undefined;
  }
  const p = readLandingParams(source);
  const replaces = params.get("replaces")?.trim();
  const app = params.get("app")?.trim() ?? "";
  const url = params.get("return") ?? "";
  return {
    ask: p.ask,
    proposalId: p.proposalId,
    returnTo: p.returnTo,
    appReturn:
      !p.returnTo && APP_ID.test(app) && url.startsWith("https://")
        ? { app, url }
        : null,
    ...(replaces ? { replaces } : {}),
  };
}

/**
 * Where the connect step goes once the account is connected. `landed` is the
 * broker connection the wait saw land, carried only for an added account or
 * a reconnect: a first connect has one account, which needs no naming.
 */
export function afterConnectHref(
  flow: { intent: string | null; add?: boolean },
  service: string,
  returnTo: string | null,
  landed: { connectionId: string | null; replaces: string | null } = {
    connectionId: null,
    replaces: null,
  }
): string {
  const fresh = Boolean(flow.add || landed.replaces);
  return (
    returnTo ??
    flowHref({
      step: "done",
      service,
      intent: flow.intent,
      add: flow.add,
      ...(fresh && landed.connectionId
        ? {
            connection: landed.connectionId,
            reconnected: Boolean(landed.replaces),
          }
        : {}),
    })
  );
}

/** The install proposal as the connect step reads it. */
export type InstallRead =
  | { state: "none" }
  | { state: "loading" }
  | { state: "failed" }
  | { state: "read"; status: string };

const INSTALLED: readonly ProposalStatusValue[] = ["approved", "auto_approved"];

/**
 * The install proposal the step follows: the link's, else the one the
 * account's row names while it waits, else the one already followed (once
 * decided the row no longer names it, and a declined install must still read
 * declined, not "connect").
 */
export function installProposalOf(input: {
  proposalId: string | null;
  connect: ProviderConnectView | null;
  seen: string | null;
}): string | null {
  if (input.proposalId) return input.proposalId;
  if (
    input.connect?.kind === "pending_install" &&
    input.connect.proposalIds[0]
  ) {
    return input.connect.proposalIds[0];
  }
  return input.seen;
}

/**
 * What the connect step draws: the install's approval card while one is
 * undecided (its own review, inline), a plain "declined" once it was, else
 * the connect widget.
 */
export type ConnectStepView =
  | { kind: "approve"; proposalId: string }
  | { kind: "declined"; proposalId: string }
  | { kind: "connect" };

export function connectStepView(input: {
  proposalId: string | null;
  install: InstallRead;
  connect: ProviderConnectView | null;
}): ConnectStepView {
  const { proposalId, install, connect } = input;
  if (proposalId && install.state !== "none") {
    // Reading, failed or undecided: the proposal's own review draws it (its
    // skeleton, its retry, its verbs). Only a decided install moves on.
    if (install.state !== "read" || isProposalUndecided(install.status)) {
      return { kind: "approve", proposalId };
    }
    if (!(INSTALLED as readonly string[]).includes(install.status)) {
      return { kind: "declined", proposalId };
    }
  }
  if (connect?.kind === "pending_install" && connect.proposalIds[0]) {
    return { kind: "approve", proposalId: connect.proposalIds[0] };
  }
  return { kind: "connect" };
}

/** Where Back goes from a step: the grid (chip kept), or the list from it. */
export function backHref(flow: FlowState): string {
  switch (flow.step) {
    case "grid":
      return "/sources";
    case "service":
    case "vault":
    case "feed":
    case "api":
    case "webhook":
    case "done":
      return flowHref({ step: "grid", intent: flow.intent });
    // Back to the service's own tools, where Follow events was offered.
    case "follow":
      return flowHref({
        step: "grid",
        intent: flow.intent,
        service: flow.service,
      });
    // The source is made: Back would add it twice, so it goes to the list.
    case "synced":
      return "/sources";
  }
}

/**
 * "Step n of 3" for a step: choose (the grid), connect (a service, a key,
 * a feed, an API, a webhook), then done. The minted secret is the last,
 * after the webhook form.
 */
export function stepPosition(step: FlowStep | "minted"): {
  n: number;
  total: number;
} {
  switch (step) {
    case "grid":
      return { n: 1, total: 3 };
    case "service":
    case "vault":
    case "webhook":
    case "follow":
    case "feed":
    case "api":
      return { n: 2, total: 3 };
    case "done":
    case "minted":
    case "synced":
      return { n: 3, total: 3 };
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
  const path = u.pathname.replace(/(?<!\/)\/+$/, "");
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
 *   failed      the check failed (`detail` is the pod's reason, or null);
 *               `retrying` while the source is still followed: the pod
 *               tries again at its next turn
 *   paused      followed but paused: no check will run
 *   notFollowed the source has no subscription (removed since, or never made)
 */
export type FirstSyncView =
  | { state: "loading" }
  | { state: "readFailed" }
  | { state: "running" }
  | { state: "late" }
  | { state: "synced"; at: Date }
  | { state: "failed"; detail: string | null; retrying: boolean }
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
    return {
      state: "failed",
      detail: sub.errorMessage?.trim() || null,
      retrying: false,
    };
  }
  if (sub.status === "paused") return { state: "paused" };
  if (sub.lastFetchedAt) {
    return { state: "synced", at: new Date(sub.lastFetchedAt) };
  }
  // Still followed: a temporary failure, tried again at its next turn.
  if (sub.errorMessage?.trim()) {
    return {
      state: "failed",
      detail: sub.errorMessage.trim(),
      retrying: true,
    };
  }
  const age = now.getTime() - new Date(sub.createdAt).getTime();
  return { state: age > FIRST_SYNC_LATE_MS ? "late" : "running" };
}

/**
 * Why a feed's read failed, in a person's terms, from the pod's own line
 * ("Fetch: The feed answered: 429 Too Many Requests"). The generic error
 * filter hides any line with an HTTP status (nothing a person can act on), so
 * a feed's status is named here instead. Null when the line names none of
 * these: the caller shows the line itself if it is readable.
 */
export type FeedFailure =
  "rateLimited" | "notFound" | "refused" | "serverError" | "unreachable";

export function feedFailureOf(detail: string | null): FeedFailure | null {
  if (!detail) return null;
  const status =
    /\b(?:answered|status(?: code)?|HTTP|responded(?: with)?)\D{0,12}([1-5]\d\d)\b/i.exec(
      detail
    )?.[1];
  if (status === "429") return "rateLimited";
  if (status === "404" || status === "410") return "notFound";
  if (status === "401" || status === "403") return "refused";
  if (status?.startsWith("5")) return "serverError";
  if (
    /\bE(?:NOTFOUND|CONNREFUSED|CONNRESET|TIMEDOUT)\b|timed out|could not be reached|fetch failed/i.test(
      detail
    )
  )
    return "unreachable";
  return null;
}

/** How often the step asks again while the first sync has not answered. */
export const FIRST_SYNC_POLL_MS = 2000;

/** The refetch interval for a read: only while the first sync is running. */
export function firstSyncPollMs(view: FirstSyncView): number | false {
  return view.state === "running" ? FIRST_SYNC_POLL_MS : false;
}
