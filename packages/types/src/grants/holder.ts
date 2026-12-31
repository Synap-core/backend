/**
 * resolveHolderAccess — the ONE reading of what a HOLDER (an AI agent, an app,
 * a key) may do to the pod: the header sentence, the three tiers (read /
 * change / approve), the danger marks, where, how long, and how it acts.
 *
 * It composes the grant leaves and re-derives nothing:
 *  - words and rows come from `summarizeGrant` / `describeKeyAccess`;
 *  - whether a holder may do a thing comes from the grammar's `patternMatches`;
 *  - an agent's ceiling is `agentCapabilitiesToDraft` (+ AGENT_ALWAYS_ALLOWED).
 *
 * An agent's live keys narrow its ceiling (capability ∩ key grant). A key that
 * is revoked, expired or whose access ended cannot call, so it narrows
 * nothing; an agent with no live key acts through the pod itself and is bound
 * by its ceiling alone.
 *
 * Every holder also reads per AREA (`./access-areas.ts`, Access in pod admin
 * P1): None / See / Change / Full in Records, Content, …, each with the
 * source it comes from (its key, its agent limits, its computer's limit, the
 * app's ask, a role), and every line names its source too. A computer, a
 * device (read as its computer) and a member are holders as well (founder
 * decision 4 of 29 Nov 2026: a device shows its computer's access).
 *
 * Copy says "can read / change / approve" and "spaces" — never grant, scope or
 * permission. Every word of the sentence is a vocabulary message
 * (`vocabulary.access.*`): `locale` words it for its reader (Access in pod
 * admin P4: the pod words each viewer's reading in their language); absent,
 * the ambient catalog locale, English byte-identical. Pure: no I/O.
 */

import type { AppConnectRequestLike } from "../proposals/intent.js";
import type { Locale } from "../i18n/locale.js";
import { catalogLocaleOf, sentences } from "../vocabulary/translate.js";
import {
  ACCESS_AREAS,
  areaLevels,
  levelAbove,
  type AccessLayer,
  type AccessSource,
  type AreaAccess,
} from "./access-areas.js";
import {
  nounInSentence,
  resolveObjectNoun,
  resolveSpacesLabel,
  resolveStatusLabel,
  sentenceCaseLabel,
} from "../vocabulary/index.js";
import {
  accessModelOfParts,
  candidateRows,
  describeAccess,
  HOLDER_EVERYTHING,
  HOLDER_NOTHING,
  permissionsMatch,
  rowRequest,
  tierReachOf,
  tierValue,
  type AccessPart,
  type TierPlace,
} from "./access-model.js";
import {
  AGENT_ALWAYS_ALLOWED,
  AGENT_GRANT_CATALOG,
  agentCapabilitiesToDraft,
} from "./agent.js";
import {
  GRANT_SUBJECT_CATALOG,
  grantQualifierLabel,
  grantSubjectLabel,
  isQualifiedGrantSubject,
  type GrantSubjectSpec,
} from "./catalog.js";
import { isFullAccess, type GrantDraft } from "./draft.js";
import { NO_SPACE_ID, parsePermission, type GrantRequest } from "./grammar.js";
import {
  meetPlaces,
  NO_SPACE_PLACE,
  parsePlace,
  placeKey,
  spacesPlace,
  UNBOUNDED_PLACE,
  type Place,
  type PlaceHolder,
} from "./reach.js";
import {
  describeKeyAccess,
  summarizeGrant,
  type GrantSummary,
  type KeyAccess,
  type KeyAccessGrant,
  type KeyAccessLine,
} from "./summary.js";

/**
 * Who holds the access. A computer (its machine user), a device (read as its
 * computer) and a member read a grant with no space the way a key does.
 */
export type HolderKind = PlaceHolder | "computer" | "device" | "member";

/**
 * A member's reading when a role given to them on a project allows less there
 * than their spaces do: the areas it answers for read "only some", and the
 * sentence says so. `limited`: that role's project and the grant subjects it
 * answers for.
 */
export function limitedOnProjects(
  access: HolderAccess,
  limited: readonly { projectId: string; subjects: readonly string[] }[],
  locale?: Locale
): HolderAccess {
  const less = (a: AreaAccess) =>
    limited.some(({ projectId, subjects }) => {
      const area = ACCESS_AREAS.find((x) => x.id === a.area)!;
      if (!area.subjects.some((s) => subjects.includes(s.subject)))
        return false;
      const there = a.placeLevels?.find(
        (p) => p.place.kind === "projects" && p.place.ids.includes(projectId)
      );
      return !there || there.partial || levelAbove(a.level, there.level);
    });
  const areas = access.areas.map((a) =>
    a.level !== "none" && less(a)
      ? {
          ...a,
          partial: true,
          placeLevels: a.placeLevels?.map((p) => ({ ...p, partial: true })),
        }
      : a
  );
  if (areas.every((a, i) => a === access.areas[i])) return access;
  const t = sentences(catalogLocaleOf(locale));
  return {
    ...access,
    areas,
    sentence: `${access.sentence} ${t("vocabulary.access.lessOnProjects")}`,
  };
}

/**
 * A member's reading with the role given to them at the POD, when it limits: it
 * answers wherever they hold no seat of their own, which their spaces do not
 * say. `subjects`: the grant subjects that role names.
 */
export function limitedAtPod(
  access: HolderAccess,
  role: { name: string; subjects: readonly string[] } | null,
  locale?: Locale
): HolderAccess {
  const areas = (role?.subjects ?? []).map((s) =>
    nounInSentence(grantSubjectLabel(s, locale))
  );
  if (!role || areas.length === 0) return access;
  const t = sentences(catalogLocaleOf(locale));
  const line = t("vocabulary.access.atThePod", {
    role: role.name,
    areas: areas.join(", "),
  });
  return { ...access, sentence: `${access.sentence} ${line}` };
}

/** What a grant with no space means for this holder (`parsePlace`). */
export function placeHolderOf(kind: HolderKind): PlaceHolder {
  return kind === "app" || kind === "agent" ? kind : "key";
}

export interface HolderKeyInput {
  readonly id: string;
  /** The key's name, for its source ("key: claude-code@Mac"). */
  readonly name?: string;
  readonly access: KeyAccess;
  readonly grants: readonly KeyAccessGrant[];
  readonly expiresAt: Date | string | null;
  readonly lastUsedAt: Date | string | null;
  readonly revokedAt: Date | string | null;
}

export interface HolderAccessInput {
  readonly kind: HolderKind;
  readonly name: string;
  /** The holder's id: the default source of its limits names it. */
  readonly id?: string;
  /**
   * Where its limits come from (each area and line says it). Default: an
   * agent's own limits, a key's or a computer's own key, an app's ask.
   */
  readonly source?: AccessSource;
  /** The ceiling. agent: users.agent_metadata.capabilities; app/key: live grant set. */
  readonly limits:
    | {
        readonly source: "capabilities";
        readonly capabilities: readonly string[] | null;
      }
    | {
        readonly source: "grants";
        readonly access: KeyAccess;
        readonly grants: readonly KeyAccessGrant[];
      };
  /** Agent only: its keys narrow further (grant ∩ capabilities). */
  readonly keys?: readonly HolderKeyInput[];
  /**
   * A hosted agent (or its key): its computer's limit, the live grants of the
   * computer's own keys. It narrows everything above, and an area it holds
   * below the holder's own sources says so (`AreaAccess.clippedBy`).
   * Absent/null = no computer above it.
   */
  readonly ceiling?: {
    readonly source: AccessSource;
    readonly grants: readonly KeyAccessGrant[];
  } | null;
  /** An open connect request (app/connect, agent/connect). */
  readonly pending?: {
    readonly proposalId: string;
    readonly requests: readonly AppConnectRequestLike[];
  } | null;
  /**
   * agentUsers.governance — null = not read (never a calm default).
   * `workspaceId`: where the mode holds — null = everywhere, one id, or
   * several (ask-first may hold in more than one space).
   */
  readonly posture?: {
    readonly mode: "ask" | "auto";
    readonly workspaceId: string | readonly string[] | null;
  } | null;
  readonly expiresAt?: Date | string | null;
  readonly lastUsedAt?: Date | string | null;
  readonly revokedAt?: Date | string | null;
  readonly workspaceNames?: Readonly<Record<string, string>>;
  readonly kindNames?: Readonly<Record<string, string>>;
  readonly now?: number;
  /**
   * The reader's language: the sentence, the tier values and the places are
   * worded in it. Absent = the ambient catalog locale.
   */
  readonly locale?: Locale;
}

export interface HolderAccess {
  readonly state: "nothing" | "limited" | "full" | "ended";
  /** The header sentence: "Reads everything, changes Notes in Sales. Asks you first." */
  readonly sentence: string;
  /** "Everything", "Nothing" or the labels ("Notes, Documents"). change/approve null = it cannot. */
  readonly tiers: {
    readonly read: string;
    readonly change: string | null;
    readonly approve: string | null;
  };
  readonly danger: {
    readonly full: boolean;
    readonly approves: boolean;
    readonly deletes: boolean;
  };
  /**
   * Per tier, where it holds and what there (`describeAccess`): the reads it
   * has pod-wide get their own place, never folded into the spaces of its
   * changes. Empty = the tier is empty. Each place is the parsed `Place`.
   */
  readonly places: {
    readonly read: readonly TierPlace[];
    readonly change: readonly TierPlace[];
    readonly approve: readonly TierPlace[];
  };
  /** Per grant (key/app: describeKeyAccess lines; agent: its ceiling). Empty once ended. */
  readonly lines: readonly HolderLine[];
  /**
   * Per area: None / See / Change / Full, where, and from which source
   * (`areaLevels`). Every area is listed, None included; all None once ended.
   */
  readonly areas: readonly AreaAccess[];
  readonly where: {
    readonly anywhere: boolean;
    readonly spaces: readonly { id: string; name: string }[];
    /** The projects it is narrowed to (none = no project narrowing). */
    readonly projectIds: readonly string[];
  };
  readonly lifetime: {
    readonly when: string;
    readonly expired: boolean;
    readonly expiresAt: Date | null;
  };
  /**
   * null = the holder has no posture (a person's own key); 'unread' = not
   * read. `where` null = everywhere, else the spaces it holds in ("Sales and
   * Finance", "3 spaces").
   */
  readonly posture:
    { mode: "ask" | "auto"; where: string | null } | "unread" | null;
  /** Patterns no catalog row names (vault.redeem, apiKey.*), for "Tools and secrets". */
  readonly other: readonly string[];
  /** What GrantSelector edits: agent → its capabilities; one grant → it; else null. */
  readonly draft: GrantDraft | null;
}

/** One line of what it may do, and the source it comes from. */
export interface HolderLine extends KeyAccessLine {
  readonly source: AccessSource | null;
}

type Gate = (req: GrantRequest) => boolean;

/** The source a holder's limits come from when the caller names none. */
function defaultSource(input: HolderAccessInput): AccessSource {
  const id = input.id ?? "";
  switch (input.kind) {
    case "agent":
      return { kind: "limits", id, name: input.name };
    case "app":
      return { kind: "app", id, name: input.name };
    case "member":
      return { kind: "role", role: "member", id: null, name: input.name };
    default:
      return { kind: "key", id, name: input.name };
  }
}

function toDate(v: Date | string | null | undefined): Date | null {
  if (v === null || v === undefined) return null;
  const d = typeof v === "string" ? new Date(v) : v;
  return Number.isNaN(d.getTime()) ? null : d;
}

const isPast = (v: Date | string | null | undefined, now: number) => {
  const d = toDate(v);
  return d !== null && d.getTime() <= now;
};

/** `agentUsers.governance().postures` — the posture at the pod and in each space. */
export interface AskFirstPostures {
  readonly pod: string | null;
  readonly spaces: ReadonlyArray<{
    readonly workspaceId: string;
    readonly name: string;
    readonly posture: string | null;
  }>;
}

export type AskFirstWhere =
  | null
  | { readonly kind: "pod" }
  | {
      readonly kind: "spaces";
      readonly spaces: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
      }>;
    };

/** Where ask-first holds. Pod-wide wins (it already covers every space). */
export function askFirstWhere(postures: AskFirstPostures): AskFirstWhere {
  if (postures.pod === "ask-first") return { kind: "pod" };
  const spaces = postures.spaces
    .filter((s) => s.posture === "ask-first")
    .map((s) => ({ id: s.workspaceId, name: s.name }));
  return spaces.length > 0 ? { kind: "spaces", spaces } : null;
}

/**
 * `agentUsers.governance` as the holder reader's posture. A failed read
 * (`null`) stays unread — never a calm "acts". An older pod without
 * `postures` reads the pod-wide switch. The spaces' names ride along.
 */
export function holderPostureOf(
  read: {
    readonly askFirst: boolean;
    readonly postures?: AskFirstPostures | null;
  } | null
): {
  posture: HolderAccessInput["posture"];
  spaceNames: Record<string, string>;
} {
  if (!read) return { posture: null, spaceNames: {} };
  if (!read.postures) {
    return {
      posture: { mode: read.askFirst ? "ask" : "auto", workspaceId: null },
      spaceNames: {},
    };
  }
  const where = askFirstWhere(read.postures);
  if (!where)
    return { posture: { mode: "auto", workspaceId: null }, spaceNames: {} };
  if (where.kind === "pod") {
    return { posture: { mode: "ask", workspaceId: null }, spaceNames: {} };
  }
  return {
    posture: { mode: "ask", workspaceId: where.spaces.map((s) => s.id) },
    spaceNames: Object.fromEntries(where.spaces.map((s) => [s.id, s.name])),
  };
}

/**
 * A summary's rows named in the reader's language (the pod's own kind names
 * stay as written): the model's tier labels read them.
 */
function relabeled(
  summary: GrantSummary,
  locale: Locale,
  kindNames: Readonly<Record<string, string>> | undefined
): GrantSummary {
  return {
    ...summary,
    rows: summary.rows.map((r) => ({
      ...r,
      label:
        r.kind === null || r.kind === "*"
          ? grantSubjectLabel(r.subject, locale)
          : grantQualifierLabel(r.subject, r.kind, kindNames?.[r.kind], locale),
    })),
  };
}

export function resolveHolderAccess(input: HolderAccessInput): HolderAccess {
  const now = input.now ?? Date.now();
  const t = sentences(catalogLocaleOf(input.locale));
  const { limits } = input;
  const holder = placeHolderOf(input.kind);
  const limitsSource = input.source ?? defaultSource(input);
  const catalog: readonly GrantSubjectSpec[] =
    input.kind === "agent" ? AGENT_GRANT_CATALOG : GRANT_SUBJECT_CATALOG;
  const summaryOpts = { kindNames: input.kindNames };

  // ── the ceiling, as parts (a gate and its place) ────────────────────────
  let ceilingParts: AccessPart[];
  let lines: readonly HolderLine[];
  let limitsLayer: AccessLayer;
  let draft: GrantDraft | null;
  let accessEnded = false;
  if (limits.source === "capabilities") {
    const d = agentCapabilitiesToDraft(limits.capabilities);
    ceilingParts = [
      {
        can: (req) =>
          (AGENT_ALWAYS_ALLOWED as readonly string[]).includes(req.action) ||
          permissionsMatch(d.permissions, req),
        full: isFullAccess(d),
        // A capability list names no space: the AI acts wherever its person can.
        place: UNBOUNDED_PLACE,
      },
    ];
    lines = [
      {
        label: null,
        summary: summarizeGrant(d, {
          ...summaryOpts,
          catalog: AGENT_GRANT_CATALOG,
          alwaysAllowed: AGENT_ALWAYS_ALLOWED,
          expiresAt: input.expiresAt ?? null,
        }),
        source: limitsSource,
      },
    ];
    limitsLayer = {
      source: limitsSource,
      scopes: [{ permissions: d.permissions }],
      alwaysAllowed: AGENT_ALWAYS_ALLOWED,
    };
    draft = d;
  } else {
    // A never-granted holder touches nothing (P5); it is not "ended" — it
    // never started — so it reads as `nothing`, in the ungranted wording.
    const described = describeKeyAccess(limits, summaryOpts);
    accessEnded = limits.access === "ended";
    const grants = limits.access === "granted" ? limits.grants : [];
    ceilingParts = grants.map((g) => ({
      can: (req) => permissionsMatch(g.permissions, req),
      full: isFullAccess(g),
      place: parsePlace(g, holder),
    }));
    lines = described.lines.map((l) => ({ ...l, source: limitsSource }));
    limitsLayer = { source: limitsSource, scopes: grants };
    if (grants.length === 1) {
      const { expiresAt: _expiresAt, ...one } = grants[0];
      draft = one;
    } else draft = null;
  }

  // ── an agent's live keys narrow it ──────────────────────────────────────
  // A key that may touch nothing (ended, or never granted) cannot act, so it
  // narrows nothing. Each (ceiling part, key grant) pair holds where both do.
  const liveKeys = (input.keys ?? []).filter(
    (k) => !k.revokedAt && !isPast(k.expiresAt, now) && k.access === "granted"
  );
  const keyGrants = liveKeys.flatMap((k) => k.grants);
  const parts: AccessPart[] =
    liveKeys.length === 0
      ? ceilingParts
      : ceilingParts.flatMap((c) =>
          keyGrants.flatMap((g) => {
            const place = meetPlaces(c.place, parsePlace(g, holder));
            if (place === null) return [];
            return [
              {
                can: (req: GrantRequest) =>
                  c.can(req) && permissionsMatch(g.permissions, req),
                full: c.full && isFullAccess(g),
                place,
              },
            ];
          })
        );
  // A computer's limit narrows what is left (a hosted agent never exceeds
  // its computer, MACHINE-IDENTITY-PLAN §2c).
  const ceilingGrants = input.ceiling?.grants ?? [];
  const bounded: AccessPart[] = !input.ceiling
    ? parts
    : parts.flatMap((p) =>
        ceilingGrants.flatMap((g) => {
          const place = meetPlaces(p.place, parsePlace(g, holder));
          if (place === null) return [];
          return [
            {
              can: (req: GrantRequest) =>
                p.can(req) && permissionsMatch(g.permissions, req),
              full: p.full && isFullAccess(g),
              place,
            },
          ];
        })
      );
  const keySource = (k: HolderKeyInput): AccessSource => ({
    kind: "key",
    id: k.id,
    name: k.name ?? input.name,
  });
  const keyLines: HolderLine[] = liveKeys.flatMap((k) =>
    describeKeyAccess(k, summaryOpts).lines.map((l) => ({
      ...l,
      source: keySource(k),
    }))
  );
  const layers: AccessLayer[] = [limitsLayer];
  if (liveKeys.length > 0)
    layers.push({
      source: keySource(liveKeys[0]!),
      scopes: liveKeys.flatMap((k) =>
        k.grants.map((g) => ({ ...g, source: keySource(k) }))
      ),
    });
  const can: Gate = (req) => bounded.some((p) => p.can(req));

  // ── ended ───────────────────────────────────────────────────────────────
  const expiresAt = toDate(input.expiresAt);
  const expired = isPast(input.expiresAt, now);
  const ended = Boolean(input.revokedAt) || expired || accessEnded;
  const lifetime = {
    when: expired
      ? resolveStatusLabel("expired")
      : summarizeGrant({ permissions: [] }, { expiresAt: expiresAt ?? null })
          .when,
    expired,
    expiresAt,
  };

  let posture: HolderAccess["posture"];
  if (input.posture) {
    const raw = input.posture.workspaceId;
    const ids = raw === null ? [] : typeof raw === "string" ? [raw] : raw;
    posture = {
      mode: input.posture.mode,
      where:
        ids.length === 0
          ? null
          : resolveSpacesLabel(ids, input.workspaceNames, input.locale),
    };
  } else
    posture = input.kind === "agent" || input.kind === "app" ? "unread" : null;

  if (ended)
    return {
      state: "ended",
      sentence: t("vocabulary.access.ended"),
      tiers: { read: HOLDER_NOTHING, change: null, approve: null },
      places: { read: [], change: [], approve: [] },
      danger: { full: false, approves: false, deletes: false },
      lines: [],
      areas: areaLevels({
        holder,
        layers: [{ source: limitsSource, scopes: [] }],
      }),
      where: { anywhere: false, spaces: [], projectIds: [] },
      lifetime,
      posture,
      other: [],
      draft: null,
    };

  // ── the model: per tier, what and where ─────────────────────────────────
  const summaries = [...lines, ...keyLines].map((l) =>
    input.locale
      ? relabeled(l.summary, input.locale, input.kindNames)
      : l.summary
  );
  const model = accessModelOfParts(bounded, { summaries, catalog });
  const candidates = candidateRows(summaries);
  // The tier VALUES ("Can read  Notes and people") read the whole holder.
  const whole = tierReachOf(can, model.state === "full", candidates, catalog);
  const full = model.state === "full";
  // "Everything" / "Nothing" in the reader's language when one is named.
  const everything = input.locale
    ? sentenceCaseLabel(t("vocabulary.access.everything"))
    : HOLDER_EVERYTHING;
  const nothingWord = input.locale
    ? sentenceCaseLabel(t("vocabulary.access.nothing"))
    : HOLDER_NOTHING;
  const value = (tier: readonly string[] | "all" | null) =>
    tier === "all" ? everything : tierValue(tier, input.locale);
  const read = value(whole.read) ?? nothingWord;
  const change = value(whole.change);
  const approve = value(whole.approve);
  const deletes = full || candidates.some((r) => can(rowRequest(r, "delete")));

  // ── where (every place a part reaches) ──────────────────────────────────
  const pendingNames: Record<string, string> = {};
  for (const r of input.pending?.requests ?? [])
    if (r.workspaceId && r.workspaceName)
      pendingNames[r.workspaceId] ??= r.workspaceName;
  const names = { ...pendingNames, ...input.workspaceNames };
  const anywhere =
    model.places.some((p) => p.kind === "unbounded") ||
    (model.places.length > 0 && model.places.every((p) => p.kind === "pod"));
  const spaceIds: string[] = [];
  if (!anywhere)
    for (const p of model.places)
      if (p.kind === "spaces")
        for (const id of p.ids) if (!spaceIds.includes(id)) spaceIds.push(id);
  const spaces = spaceIds.map((id) => ({
    id,
    name: names[id] ?? resolveObjectNoun("workspace"),
  }));
  const projects = new Set<string>();
  const allGrants: readonly GrantDraft[] = [
    ...(limits.source === "grants" && limits.access === "granted"
      ? limits.grants
      : []),
    ...keyGrants,
  ];
  for (const g of allGrants)
    for (const p of g.projectIds ?? []) projects.add(p);

  const other: string[] = [];
  for (const l of [...lines, ...keyLines])
    for (const p of l.summary.other) if (!other.includes(p)) other.push(p);

  const state: HolderAccess["state"] = model.state;

  // ── the sentence ────────────────────────────────────────────────────────
  const described = describeAccess(model, { names, locale: input.locale });
  const what =
    state === "nothing" &&
    limits.source === "grants" &&
    limits.access === "ungranted"
      ? t("vocabulary.access.ungranted")
      : described.sentence;
  const sentenceParts = [what];
  if (posture && posture !== "unread" && state !== "nothing") {
    const where = posture.where;
    sentenceParts.push(
      posture.mode === "ask"
        ? where === null
          ? t("vocabulary.access.asksFirst")
          : t("vocabulary.access.asksFirstIn", { where })
        : where === null
          ? t("vocabulary.access.acts")
          : t("vocabulary.access.actsIn", { where })
    );
  }

  const areas = areaLevels({
    holder,
    layers,
    ceiling: input.ceiling
      ? { source: input.ceiling.source, scopes: ceilingGrants }
      : null,
  });

  return {
    state,
    sentence: sentenceParts.join(" "),
    tiers: { read, change, approve },
    places: described.tiers,
    danger: { full, approves: approve !== null, deletes },
    lines,
    areas,
    where: { anywhere, spaces, projectIds: [...projects] },
    lifetime,
    posture,
    other,
    draft,
  };
}

/**
 * What approving connect requests attaches: one grant per place, exactly the
 * permissions asked there (deduplicated). The connect card reads the holder
 * through these, so it says what approving WILL enable.
 */
export function grantsOfRequests(
  requests: readonly AppConnectRequestLike[]
): KeyAccessGrant[] {
  // By the space each request names (none = one grant with no space, which
  // the holder reads for its kind: `parsePlace`). A blank id is no space:
  // `spacesPlace` refuses it rather than reading it as "no space". A write
  // at the pod place (`scope: "podPlace"`) is its own grant at
  // `[NO_SPACE_ID]`, never folded into the grant with no space.
  const byPlace = new Map<string, { place: Place | null; perms: string[] }>();
  for (const r of requests) {
    const place =
      r.workspaceId === null
        ? r.scope === "podPlace"
          ? NO_SPACE_PLACE
          : null
        : spacesPlace([r.workspaceId]);
    const k = place ? placeKey(place) : "none";
    const entry = byPlace.get(k) ?? { place, perms: [] };
    if (!entry.perms.includes(r.permission)) entry.perms.push(r.permission);
    byPlace.set(k, entry);
  }
  return [...byPlace.values()].map(({ place, perms }) => ({
    permissions: perms,
    workspaceIds:
      place?.kind === "spaces"
        ? [...place.ids]
        : place?.kind === "podPlace"
          ? [NO_SPACE_ID]
          : null,
    projectIds: null,
    entityIds: null,
    expiresAt: null,
  }));
}

/**
 * Connect requests narrowed to read only, for "Approve read-only":
 * `entity.note.*` / `entity.note` → `entity.note.read`, `*` → a read of every
 * catalog subject. A request whose pattern does not already cover the read it
 * would become (`entity.note.create`) is DROPPED — narrowing never adds a read
 * that was not asked for. Unparseable requests are dropped. Deduplicated per
 * space.
 */
export function narrowRequestsToRead<R extends AppConnectRequestLike>(
  requests: readonly R[]
): R[] {
  // Generic so a caller's narrower request type comes back unchanged (relay's
  // `ConnectRequest` has no "podPlace" scope; such a request is dropped here).
  const out: R[] = [];
  const push = (r: R, permission: string) => {
    if (
      !out.some(
        (o) => o.permission === permission && o.workspaceId === r.workspaceId
      )
    )
      out.push({ ...r, permission });
  };
  for (const r of requests) {
    // A pod-place request is a write and stays one: no read is held there.
    if (r.scope === "podPlace") continue;
    let segs: string[];
    try {
      segs = parsePermission(r.permission);
    } catch {
      continue;
    }
    if (segs[0] === "*") {
      for (const s of GRANT_SUBJECT_CATALOG)
        if (s.actions.includes("read")) push(r, `${s.subject}.read`);
      continue;
    }
    const kind = isQualifiedGrantSubject(segs[0]) ? (segs[1] ?? "*") : null;
    const req: GrantRequest = {
      subject: segs[0],
      qualifier: kind && kind !== "*" ? kind : null,
      action: "read",
    };
    if (!permissionsMatch([r.permission], req)) continue;
    push(
      r,
      kind === null || kind === "*"
        ? `${segs[0]}.read`
        : `${segs[0]}.${kind}.read`
    );
  }
  return out;
}
