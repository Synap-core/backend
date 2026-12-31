/**
 * An access request as the console draws it — the pure half (Access in pod
 * admin P3, design 8a6437cb §5 variant 5A, and 2A's "Refused lately").
 *
 * Every rule is the pod's or the shared model's (`@synap-core/types/grants`:
 * `requestLines` and each line's level, `accessLevelMark`,
 * `describeAccessChange` read into `preview.described`); this file only
 * words it from the catalog, decides which words and verbs the request's
 * status allows, and names each door.
 *
 *  - Status drives every word: open → the decision bar; allowed → its
 *    receipt, no bar; open but nothing missing → "Already allowed", no bar;
 *    its key ended → no Allow; set aside → its chip, no bar.
 *  - Allow sends `raiseComputer` exactly when the preview says the
 *    computer's limit rises (the page said it first: nothing saved unseen).
 *  - The holder and the key are doors; the change shows 5 lines, then a
 *    "Show all N" door that opens the rest in place.
 *  - The title says each level truthfully ("asks to see …, and to change
 *    …"), one clause per level the lines need, never the highest alone.
 */

import {
  accessLevelMark,
  areaLevelLabel,
  grantSubjectNoun,
  isKindQualifiedGrantSubject,
  levelAbove,
  requestLines,
  type AccessAreaId,
  type AccessChangeLine,
  type AccessLevelMark,
  type AccessSource,
  type AreaLevel,
  type RequestLine,
} from "@synap-core/types/grants";
import type { Locale } from "@synap-core/types/i18n";
import {
  formatAbsoluteDate,
  formatRelative,
} from "@synap-core/types/value-format";
import {
  nounInSentence,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { consolePath } from "@synap-core/types/console";
import { agentHref, computerHref } from "../../../lib/console-nav";
import type { StatusKind } from "../../(admin)/components/status-pill";
import { andList, areaWord, sourceHref, type AccessT } from "./access-view";

/** A relative time inside a sentence: its first letter in lower case. */
function midSentence(when: string): string {
  return when.charAt(0).toLowerCase() + when.slice(1);
}

/** How many lines the change shows before its "Show all N" door. */
export const REQUEST_LINES_SHOWN = 5;
/** How many things a title names before "and N more". */
const TITLE_THINGS_SHOWN = 3;

/** Where a name sits in a sentence (a door): a character no word holds. */
export const DOOR_MARK = "\u0001";

/** A sentence around one door: the words before and after it. */
export interface DoorSentence {
  readonly text: string;
  readonly before: string;
  readonly after: string;
}

function doorSentence(withMark: string, name: string): DoorSentence {
  const at = withMark.indexOf(DOOR_MARK);
  if (at < 0) return { text: withMark, before: withMark, after: "" };
  const before = withMark.slice(0, at);
  const after = withMark.slice(at + DOOR_MARK.length);
  return { text: `${before}${name}${after}`, before, after };
}

/** An access request as `access.requests.get` returns it (structural). */
export interface AccessRequestLike {
  readonly id: string;
  readonly status: "open" | "allowed" | "dismissed";
  readonly filedBy: "refusal" | "agent";
  readonly reason: string | null;
  readonly createdAt: string;
  readonly key: {
    readonly id: string;
    readonly name: string;
    readonly ended: boolean;
  };
  readonly holder: {
    readonly kind: "agent" | "computer" | "member";
    readonly id: string;
    readonly name: string;
  };
  readonly lines: readonly RequestLine[];
  readonly missing: readonly string[];
  readonly refusals: {
    readonly count: number;
    readonly firstSeenAt: string;
    readonly lastSeenAt: string;
  } | null;
  readonly preview: {
    readonly described: readonly AccessChangeLine[];
    readonly ceilingRaise: {
      readonly computer: AccessSource;
      /** Exactly what it gains, permission by permission. */
      readonly permissions: readonly string[];
    } | null;
    readonly levels: Readonly<Record<AccessAreaId, AreaLevel>>;
  } | null;
}

/**
 * What this page showed, sent with Allow: the pod refuses it (CONFLICT) when
 * the request, or what its computer would gain, is no longer that.
 */
export function shownOf(r: Pick<AccessRequestLike, "lines" | "preview">): {
  permissions: string[];
  computer: string[];
} {
  return {
    permissions: r.lines.map((l) => l.permission),
    computer: [...(r.preview?.ceilingRaise?.permissions ?? [])],
  };
}

/** The request's page path (`/access/requests/<id>`), the console's one spelling. */
export function accessRequestHref(id: string): string {
  return consolePath({ page: "accessRequest", id }) ?? "/review";
}

// ─── Nouns ────────────────────────────────────────────────────────────────

/**
 * What one requested permission is about, as a plural noun from the
 * vocabulary ("Agents", "Notes"): its kind on a kind-qualified subject, else
 * its subject's noun (a tool's intent or an activity family is not a kind).
 */
export function lineNoun(line: RequestLine, locale?: Locale): string {
  const kind =
    isKindQualifiedGrantSubject(line.subject) && line.kind && line.kind !== "*"
      ? line.kind
      : null;
  return kind
    ? resolveObjectNounPlural(kind, locale ?? "en")
    : resolveObjectNounPlural(grantSubjectNoun(line.subject), locale ?? "en");
}

/** The lines' nouns, mid-sentence, each once ("agents", "tools"). */
function things(lines: readonly RequestLine[], locale?: Locale): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const n = nounInSentence(lineNoun(l, locale));
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** "agents and tools"; past the cap, "agents, tools, notes and 2 more". */
function thingsText(t: AccessT, nouns: readonly string[]): string {
  if (nouns.length <= TITLE_THINGS_SHOWN) return andList(t, nouns);
  return `${nouns.slice(0, TITLE_THINGS_SHOWN).join(t("list.comma"))} ${t(
    "access.request.more",
    { n: nouns.length - TITLE_THINGS_SHOWN }
  )}`;
}

// ─── The title ────────────────────────────────────────────────────────────

/** The levels a request can need, in the order its title says them. */
const TITLE_LEVELS: readonly Exclude<AreaLevel, "none">[] = [
  "see",
  "change",
  "full",
];

/** One clause per level: "to see …", "to change …", "for full access to …". */
function titleClause(
  t: AccessT,
  level: Exclude<AreaLevel, "none">,
  things: string
): string {
  switch (level) {
    case "see":
      return t("access.request.title.see", { things });
    case "change":
      return t("access.request.title.change", { things });
    case "full":
      return t("access.request.title.full", { things });
  }
}

/**
 * What the request asks, each level said for the things that need it: "to
 * see preferences, artifacts, notes and 3 more, and to change skills". A
 * request that is mostly reads never reads as "to change" all of it.
 */
export function titleClauses(
  t: AccessT,
  lines: readonly RequestLine[],
  locale?: Locale
): string {
  const clauses: string[] = [];
  for (const level of TITLE_LEVELS) {
    const at = lines.filter((l) => l.level === level);
    if (at.length === 0) continue;
    clauses.push(titleClause(t, level, thingsText(t, things(at, locale))));
  }
  if (clauses.length <= 1) return clauses[0] ?? "";
  return `${clauses.slice(0, -1).join(t("list.comma"))}${t(
    "access.request.title.and"
  )}${clauses[clauses.length - 1]}`;
}

// ─── The computer's limit, permission by permission ──────────────────────

type CeilingRaise = NonNullable<
  NonNullable<AccessRequestLike["preview"]>["ceilingRaise"]
>;

/** One sentence per level: "Mac and its agents go up to See in …". */
function exactRaiseSentences(
  t: AccessT,
  computer: AccessSource,
  lines: readonly RequestLine[],
  locale?: Locale
): string[] {
  return TITLE_LEVELS.flatMap((level) => {
    const at = lines.filter((l) => l.level === level);
    return at.length === 0
      ? []
      : [
          t("access.editor.change.ceiling", {
            computer: computer.name,
            level: areaLevelLabel(level, locale),
            things: thingsText(t, things(at, locale)),
          }),
        ];
  });
}

/** Does an area rising to its level already say this permission's rise? */
const saidByArea = (
  line: RequestLine,
  raise: Readonly<Partial<Record<AccessAreaId, AreaLevel>>>
): boolean =>
  !!line.area && !levelAbove(line.level, raise[line.area] ?? "none");

/**
 * "Allow less…": what the computer's keys must gain for the levels chosen,
 * beyond the areas the dialog already says rise (one it partly holds). Empty
 * = nothing more to say or to consent to.
 */
export function lessRaiseSentences(
  t: AccessT,
  raise: CeilingRaise | null,
  changed: Readonly<Partial<Record<AccessAreaId, AreaLevel>>>,
  areasRaised: Readonly<Partial<Record<AccessAreaId, AreaLevel>>>,
  locale?: Locale
): string[] {
  if (!raise) return [];
  return exactRaiseSentences(
    t,
    raise.computer,
    requestLines(raise.permissions).filter(
      (l) => saidByArea(l, changed) && !saidByArea(l, areasRaised)
    ),
    locale
  );
}

// ─── The Review page (5A) ─────────────────────────────────────────────────

export type RequestStatus =
  "open" | "allowed" | "already" | "ended" | "dismissed";

/**
 * One line of the change: an AREA at a level ("+ See Agents and tools"),
 * never one line per permission (one area is never split in two, and no
 * permission id is shown). `detail` names the things asked, only when they
 * say more than the area's own word ("Records · notes"). A permission no
 * area names keeps its own line, by its noun.
 */
export interface RequestLineView {
  /** The line's key: the area and level, or the lone permission. */
  readonly key: string;
  readonly level: Exclude<AreaLevel, "none">;
  readonly mark: AccessLevelMark;
  readonly levelWord: string;
  readonly noun: string;
  readonly detail: string | null;
}

/** The change's lines, one per area and level, in the request's order. */
export function requestLineViews(
  t: AccessT,
  lines: readonly RequestLine[],
  locale?: Locale
): RequestLineView[] {
  const groups = new Map<string, RequestLine[]>();
  for (const l of lines) {
    const key = l.area ? `${l.area}:${l.level}` : l.permission;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  return [...groups].map(([key, at]) => {
    const first = at[0]!;
    const base = {
      key,
      level: first.level,
      mark: accessLevelMark(first.level),
      levelWord: areaLevelLabel(first.level, locale),
    };
    if (!first.area)
      return { ...base, noun: lineNoun(first, locale), detail: null };
    const noun = areaWord(t, first.area);
    const said = thingsText(t, things(at, locale));
    return {
      ...base,
      noun,
      detail: said.toLowerCase() === noun.toLowerCase() ? null : said,
    };
  });
}

export interface RequestView {
  /** The title, the holder's name its door ("Mac asks to see …"). */
  readonly title: DoorSentence;
  readonly holder: { readonly name: string; readonly href: string | null };
  /** "On its key [Mac worker] · filed from its refusals", the key a door. */
  readonly onKey: DoorSentence;
  readonly key: { readonly name: string; readonly href: string | null };
  /** "Filed 2 h ago" (the line above the card). */
  readonly filed: string;
  readonly status: RequestStatus;
  readonly chip: { readonly kind: StatusKind; readonly label: string };
  /** The change: every line; the page shows the first `shown` of them. */
  readonly lines: readonly RequestLineView[];
  readonly shown: number;
  /** The door to the rest ("Show all 8"); null when every line shows. */
  readonly showAll: string | null;
  /** Why: its refusals, or that its agent asked. */
  readonly why: readonly string[];
  /** Its agent's own reason, said as a quote; null when it gave none. */
  readonly quote: { readonly by: string; readonly text: string } | null;
  /**
   * What Allow does beyond the list: the same key, and a computer's limit
   * that rises with it. Empty when nothing can be allowed.
   */
  readonly effect: readonly string[];
  /** The one sentence a decided or blocked request says instead of the bar. */
  readonly outcome: string | null;
  /** The verbs present (an inapplicable verb is absent, never disabled). */
  readonly actions: {
    readonly allow: boolean;
    readonly allowLess: boolean;
    readonly notNow: boolean;
  };
  /** Allow raises the computer's limit too (the page said so above). */
  readonly raiseComputer: boolean;
}

function holderHref(holder: AccessRequestLike["holder"]): string | null {
  if (!holder.id) return null;
  if (holder.kind === "computer") return computerHref(holder.id);
  if (holder.kind === "agent") return agentHref(holder.id);
  return null;
}

/** The request's status, as the page decides what it may say and offer. */
export function requestStatus(
  r: Pick<AccessRequestLike, "status" | "missing" | "key">
): RequestStatus {
  if (r.status === "allowed") return "allowed";
  if (r.status === "dismissed") return "dismissed";
  if (r.key.ended) return "ended";
  if (r.missing.length === 0) return "already";
  return "open";
}

function statusChip(
  t: AccessT,
  status: RequestStatus,
  locale?: Locale
): RequestView["chip"] {
  switch (status) {
    case "open":
      return { kind: "stale", label: resolveStatusLabel("waiting", locale) };
    case "allowed":
      return { kind: "healthy", label: t("access.request.allowed") };
    case "already":
      return { kind: "healthy", label: t("access.request.alreadyAllowed") };
    case "ended":
      return { kind: "unknown", label: t("access.state.ended") };
    case "dismissed":
      return { kind: "unknown", label: t("access.request.dismissed") };
  }
}

/**
 * The Review page's words and verbs for one request. `now` is the clock the
 * relative times read against (a test passes its own).
 */
export function requestView(
  t: AccessT,
  r: AccessRequestLike,
  locale?: Locale,
  now: number = Date.now()
): RequestView {
  const holderName = r.holder.name.trim() || r.key.name;
  const title = doorSentence(
    t("access.request.title", {
      holder: DOOR_MARK,
      clauses: titleClauses(t, r.lines, locale),
    }),
    holderName
  );
  const onKey = doorSentence(
    r.filedBy === "agent"
      ? t("access.request.onKeyAsked", { key: DOOR_MARK })
      : t("access.request.onKey", { key: DOOR_MARK }),
    r.key.name
  );
  const status = requestStatus(r);
  const fmt = { locale: locale ?? "en" } as const;

  const why: string[] = [];
  if (r.refusals && r.refusals.count > 0)
    why.push(
      t("access.request.why.refused", {
        n: r.refusals.count,
        since: formatAbsoluteDate(r.refusals.firstSeenAt, now, fmt),
        when: formatRelative(r.refusals.lastSeenAt, now, fmt),
      })
    );
  const reason = r.reason?.trim();
  const quote = reason
    ? {
        by: t("access.request.why.askedBy"),
        text: t("access.request.why.quote", { reason }),
      }
    : null;
  if (!quote && why.length === 0) why.push(t("access.request.why.filed"));

  const open = status === "open" && r.preview !== null;
  const effect: string[] = [];
  if (open) {
    effect.push(t("access.request.effect.sameKey"));
    if (r.holder.kind === "computer")
      effect.push(t("access.request.effect.agents", { computer: holderName }));
    // What its computer gains, permission by permission: Allow raises
    // exactly these, never an area, so no area is named. "Same key" is said
    // above in the request's own words.
    const raise = r.preview!.ceilingRaise;
    if (raise)
      effect.push(
        ...exactRaiseSentences(
          t,
          raise.computer,
          requestLines(raise.permissions),
          locale
        )
      );
  }

  const outcome =
    status === "allowed"
      ? t("access.request.allowedBody", { key: r.key.name })
      : status === "already"
        ? t("access.request.alreadyBody")
        : status === "ended"
          ? t("access.request.keyEnded")
          : status === "dismissed"
            ? t("access.request.dismissedBody")
            : null;

  const lines = requestLineViews(t, r.lines, locale);
  const shown = Math.min(lines.length, REQUEST_LINES_SHOWN);
  return {
    title,
    holder: { name: holderName, href: holderHref(r.holder) },
    onKey,
    key: {
      name: r.key.name,
      href: sourceHref({ kind: "key", id: r.key.id, name: r.key.name }),
    },
    // Mid-sentence: "Filed yesterday", never "Filed Yesterday" (a date
    // starts with its digit, so only a relative word changes).
    filed: t("access.request.filed", {
      when: midSentence(formatRelative(r.createdAt, now, fmt)),
    }),
    status,
    chip: statusChip(t, status, locale),
    lines,
    shown,
    showAll:
      lines.length > shown
        ? t("access.panel.showAll", { n: lines.length })
        : null,
    why,
    quote,
    effect,
    outcome,
    actions: {
      allow: open,
      allowLess: open,
      // "Not now" closes an open request, even one whose key ended; one
      // already allowed is resolved and has no bar.
      notNow: r.status === "open" && status !== "already",
    },
    raiseComputer: open && r.preview!.ceilingRaise !== null,
  };
}

// ─── What Allow answered ─────────────────────────────────────────────────

/**
 * "partly": the key has it now, and its agent's limit waits for an approval
 * (never "nothing has changed" when the key's grant already widened).
 */
export type AllowAnswer = "allowed" | "already" | "proposed" | "partly";

/** The pod's answer to Allow, as the person reads it. */
export function allowAnswerOf(result: {
  readonly status: "applied" | "already" | "proposed";
  readonly keyChanged?: boolean;
}): AllowAnswer {
  return result.status === "applied"
    ? "allowed"
    : result.status === "already"
      ? "already"
      : result.keyChanged
        ? "partly"
        : "proposed";
}

/** The approval an Allow's answer waits on, the door the person follows. */
export function allowPendingProposalId(result: {
  readonly pendingProposalId?: string | null;
  readonly change?: { readonly proposalId?: string | null } | null;
}): string | null {
  return result.pendingProposalId ?? result.change?.proposalId ?? null;
}

/**
 * A refused Allow from a row: PRECONDITION_FAILED means the page must say
 * something first (the computer's limit rises, or the key ended), CONFLICT
 * that the request is no longer what the row showed; both send the person to
 * the Review page. Anything else failed, nothing changed.
 */
export function allowRefusal(
  err: { data?: { code?: string | null } | null } | null | undefined
): "review" | "failed" {
  const code = err?.data?.code;
  return code === "PRECONDITION_FAILED" || code === "CONFLICT"
    ? "review"
    : "failed";
}

// ─── "Refused lately" (2A) ───────────────────────────────────────────────

/** One refusal as `access.refused` returns it (structural). */
export interface RefusedLatelyLike {
  readonly id: string;
  readonly lines: readonly RequestLine[];
  readonly missing: readonly string[];
  readonly count: number;
  readonly lastSeenAt: string;
  readonly requestId: string | null;
  /** What that request asks; null = none open. */
  readonly requestPermissions: readonly string[] | null;
}

export interface RefusedRowView {
  readonly key: string;
  /** "Tried to see agents and tools". */
  readonly sentence: string;
  /** "12 times, last 2 h ago". */
  readonly meta: string;
  readonly level: Exclude<AreaLevel, "none">;
  /** The key's open request: the row's Allow and its door; null = none. */
  readonly requestId: string | null;
  readonly href: string | null;
  /**
   * Allow is present only when this row's sentence names what would be granted
   * (a "see" row) and that is all the open request asks (absent, never
   * disabled); else the row links to the request's page.
   */
  readonly canAllow: boolean;
  /** The permissions this row's sentence names: what its Allow sends. */
  readonly shown: readonly string[];
}

const REFUSED_LEVELS: readonly Exclude<AreaLevel, "none">[] = [
  "see",
  "change",
  "full",
];

/** "Tried to see …", "Tried to change …", "Tried to approve …" (Full). */
function triedSentence(
  t: AccessT,
  level: Exclude<AreaLevel, "none">,
  things: string
): string {
  switch (level) {
    case "see":
      return t("access.panel.refused.see", { things });
    case "change":
      return t("access.panel.refused.change", { things });
    case "full":
      return t("access.panel.refused.approve", { things });
  }
}

/**
 * "Refused lately": one row per level a refusal tried ("Tried to see …",
 * "Tried to change …", "Tried to approve …"), naming only what its key still
 * lacks. No refusal → no rows (the panel omits the section).
 */
export function refusedRowsView(
  t: AccessT,
  rows: readonly RefusedLatelyLike[],
  locale?: Locale,
  now: number = Date.now()
): RefusedRowView[] {
  const fmt = { locale: locale ?? "en" } as const;
  const out: RefusedRowView[] = [];
  for (const r of rows) {
    const lacking = r.lines.filter((l) => r.missing.includes(l.permission));
    const lines = lacking.length > 0 ? lacking : r.lines;
    const meta = t("access.panel.refused.meta", {
      n: r.count,
      when: formatRelative(r.lastSeenAt, now, fmt),
    });
    for (const level of REFUSED_LEVELS) {
      const at = lines.filter((l) => l.level === level);
      if (at.length === 0) continue;
      const nouns = things(at, locale);
      const shown = at.map((l) => l.permission);
      const asked = r.requestPermissions;
      out.push({
        key: `${r.id}:${level}`,
        sentence: triedSentence(t, level, thingsText(t, nouns)),
        meta,
        level,
        requestId: r.requestId,
        href: r.requestId ? accessRequestHref(r.requestId) : null,
        shown,
        // Only a "see" sentence names what is granted: "change" reads the same
        // for create and update, and "approve" also stands for delete.
        canAllow:
          level === "see" &&
          r.requestId !== null &&
          !!asked &&
          nouns.length <= TITLE_THINGS_SHOWN &&
          asked.length === shown.length &&
          asked.every((p) => shown.includes(p)),
      });
    }
  }
  return out;
}
