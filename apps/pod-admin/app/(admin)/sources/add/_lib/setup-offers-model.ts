/**
 * The setup offers of the success step — the pure half (pod document
 * 3cf15254 §4-§8; founder, 27 Dec 2026). `setup-offers.tsx` only draws.
 *
 *   - which rows the two levels of `connectors.setupOffers` give (in-pod
 *     before catalog; a level that FAILED is a fact apart from one that is
 *     empty, and never hides the other);
 *   - where each switch starts: an in-pod offer ON, a catalog one OFF;
 *   - what "Turn on N" sends: `writes` only for an offer that writes, and
 *     the person's choice for it (ask first by default);
 *   - what "Not now" declines: the drawn rows not answered yet;
 *   - what each answer of `connectors.applySetupOffers` means per row.
 *
 * An EMPTY answer and a FAILED read are different facts all the way down.
 */

/** Offers drawn before "Show all N". */
export const OFFER_CAP = 3;

export type OfferKind = "automation" | "playbook" | "package";
export type WritesMode = "ask_first" | "auto";

/** The part of a `SetupOffer` this screen reads. */
export interface OfferLike {
  kind: OfferKind;
  id?: string;
  slug?: string;
  name: string;
  description?: string | null;
  readOnly: boolean;
  /** `installable`: a catalog package, not on the pod yet (any catalog kind). */
  level: "in_pod_off" | "installable";
}

type Level =
  { ok: true; offers: readonly OfferLike[] } | { ok: false; reason?: string };

export interface OffersRead {
  inPod: Level;
  catalog: Level;
}

export interface OfferRow {
  /** One identity for a row: `kind:id` or `kind:slug`. */
  key: string;
  kind: OfferKind;
  id?: string;
  slug?: string;
  name: string;
  description: string | null;
  readOnly: boolean;
  /** A catalog package installs; it has no row to stamp a writes choice on. */
  installable: boolean;
}

export function offerKey(o: Pick<OfferLike, "kind" | "id" | "slug">): string {
  return `${o.kind}:${o.id ?? o.slug ?? ""}`;
}

export interface OffersView {
  rows: OfferRow[];
  inPodFailed: boolean;
  catalogFailed: boolean;
}

/** In-pod offers first, then the catalog's; a row seen twice is drawn once. */
export function offersViewOf(read: OffersRead): OffersView {
  const rows: OfferRow[] = [];
  const seen = new Set<string>();
  for (const level of [read.inPod, read.catalog]) {
    if (!level.ok) continue;
    for (const o of level.offers) {
      const key = offerKey(o);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        key,
        kind: o.kind,
        id: o.id,
        slug: o.slug,
        name: o.name,
        description: o.description?.trim() ? o.description.trim() : null,
        readOnly: o.readOnly,
        installable: o.level === "installable",
      });
    }
  }
  return { rows, inPodFailed: !read.inPod.ok, catalogFailed: !read.catalog.ok };
}

/** What the person set each switch to; a row they never touched is absent. */
export type OfferChoices = ReadonlyMap<string, boolean>;

/**
 * Where a switch starts. An offer from the person's own pod starts ON (founder,
 * 27 Dec 2026); one from the catalog starts OFF, because installing new code
 * stays an explicit choice (founder, 29 Dec 2026, decision f7edcccb).
 */
export function startsOn(row: Pick<OfferRow, "installable">): boolean {
  return !row.installable;
}

/** The switch as the person set it, else where it starts. */
export function isOn(
  choices: OfferChoices,
  row: Pick<OfferRow, "key" | "installable">
): boolean {
  return choices.get(row.key) ?? startsOn(row);
}

/** Offers switched on and not yet answered: what "Turn on N" counts. */
export function pendingCount(
  rows: readonly OfferRow[],
  choices: OfferChoices,
  results: Readonly<Record<string, unknown>>
): number {
  return rows.filter((r) => isOn(choices, r) && !(r.key in results)).length;
}

/**
 * The rows the section draws: the first OFFER_CAP (all of them once "Show all"
 * is pressed), plus any row that failed, past the cap, so its retry stays.
 * "Not now" declines exactly these (the ones the person saw), never a row
 * hidden behind "Show all".
 */
export function shownRows(
  rows: readonly OfferRow[],
  all: boolean,
  results: Readonly<Record<string, RowResult>>
): OfferRow[] {
  return rows.filter(
    (r, i) => all || i < OFFER_CAP || results[r.key]?.status === "failed"
  );
}

/** What "Not now" declines: the drawn rows the person has not answered yet. */
export function declineOffersOf(
  shown: readonly OfferRow[],
  results: Readonly<Record<string, unknown>>
): Array<Pick<OfferRow, "kind" | "id" | "slug">> {
  return shown
    .filter((r) => !(r.key in results))
    .map((r) =>
      r.installable
        ? { kind: r.kind, slug: r.slug }
        : { kind: r.kind, id: r.id }
    );
}

export interface ApplyOffer {
  kind: OfferKind;
  id?: string;
  slug?: string;
  writes?: WritesMode;
}

/**
 * Whether the person can choose how an offer's writes run. Not for a catalog
 * package: its install returns no row to stamp the choice on
 * (`writesApplied: false`), so the screen never offers a choice it cannot keep.
 */
export function canChooseWrites(row: OfferRow): boolean {
  return !row.readOnly && !row.installable;
}

/**
 * The request for these rows. An installable (catalog) offer is asked for as
 * `package` by its slug, whatever its catalog kind (the door's contract).
 * `writes` goes ONLY with an in-pod offer that writes (a read-only one runs
 * by itself, a catalog install stamps no mode: nothing to choose); ask first
 * unless the person chose "Runs by itself" for that offer.
 */
export function applyOffersOf(
  rows: readonly OfferRow[],
  auto: ReadonlySet<string>
): ApplyOffer[] {
  return rows.map((r) => ({
    kind: r.installable ? ("package" as const) : r.kind,
    ...(r.installable ? { slug: r.slug } : { id: r.id }),
    ...(r.readOnly || r.installable
      ? {}
      : {
          writes: auto.has(r.key) ? ("auto" as const) : ("ask_first" as const),
        }),
  }));
}

export type RowResult =
  | { status: "applied"; modeNotSet: boolean }
  | { status: "proposed"; modeNotSet: boolean; proposalId: string | null }
  | { status: "failed"; reason: string | null };

interface ApplyResultLike {
  status: "applied" | "proposed" | "failed";
  reason?: string | null;
  /** False when the asked-for writes mode could not be put in effect. */
  writesApplied?: boolean;
  /** `proposed`: the proposal waiting for the person. */
  proposalId?: string;
}

/** The error shape `redirectToLoginIfUnauthorized` reads, narrowed from unknown. */
export function trpcErrorOf(
  error: unknown
): { data?: { code?: string | null } | null } | null {
  if (typeof error !== "object" || error === null) return null;
  const data = (error as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return {};
  const code = (data as { code?: unknown }).code;
  return { data: { code: typeof code === "string" ? code : null } };
}

/**
 * The answers are in request order (`applySetupOffers`): row i gets answer i.
 * A request the pod answered with fewer results than rows leaves the rest
 * as failed, never as success.
 */
export function resultsByKey(
  rows: ReadonlyArray<Pick<OfferRow, "key" | "installable">>,
  results: readonly ApplyResultLike[]
): Record<string, RowResult> {
  const out: Record<string, RowResult> = {};
  rows.forEach(({ key, installable }, i) => {
    const r = results[i];
    if (!r) out[key] = { status: "failed", reason: null };
    else if (r.status === "failed")
      out[key] = { status: "failed", reason: r.reason?.trim() || null };
    else {
      // A catalog install was never asked for a mode: nothing to say about one.
      const modeNotSet = !installable && r.writesApplied === false;
      out[key] =
        r.status === "applied"
          ? { status: "applied", modeNotSet }
          : {
              status: "proposed",
              modeNotSet,
              proposalId: r.proposalId ?? null,
            };
    }
  });
  return out;
}

/**
 * Where a finished row leads: a proposal waiting for a yes opens its review;
 * an in-pod automation or playbook that was switched on opens its page. A
 * catalog install has no page the result names, so no door.
 */
export function offerDoorOf(row: OfferRow, result: RowResult): string | null {
  if (result.status === "proposed") {
    return result.proposalId
      ? `/proposal/${encodeURIComponent(result.proposalId)}`
      : null;
  }
  if (result.status !== "applied" || row.installable || !row.id) return null;
  const id = encodeURIComponent(row.id);
  return row.kind === "automation"
    ? `/automations/${id}`
    : row.kind === "playbook"
      ? `/processes/${id}`
      : null;
}

/** How many rows ended in each way: what the step announces once, after a request. */
export function outcomeCounts(results: Readonly<Record<string, RowResult>>): {
  applied: number;
  proposed: number;
  failed: number;
} {
  const out = { applied: 0, proposed: 0, failed: 0 };
  for (const r of Object.values(results)) out[r.status] += 1;
  return out;
}
