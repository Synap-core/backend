/**
 * A DECISION'S CARD IN THE ROOM, as words (founder, 28 Dec 2026: when an AI
 * asks the person to decide, the room shows the whole decision and, once
 * decided, what they decided, as TEXT any AI reading the room gets). Pure.
 *
 * The room projector writes the card's text from these and stamps the same
 * facts as data (`RoomPostDecision`, `./room-post.ts`); the answer door says
 * the person's tap with {@link decisionTapRoomLine}. One wording, so the text
 * an agent reads and the card a person sees never disagree.
 */
import { ambientCatalogLocale } from "../i18n/ambient.js";
import { isLocale, type Locale } from "../i18n/locale.js";
import { askT } from "./copy.js";
import type { RoomPostDecision } from "./room-post.js";

/** The ask fields read here: structural, so a slot's stored ask fits. */
interface DecisionAskLike {
  mode: string;
  yes?: { label?: string; recommended?: boolean };
  no?: { label?: string; recommended?: boolean };
  options?: ReadonlyArray<{ label: string; recommended?: boolean }>;
}

/** The answer value fields read here: structural, as stored on a slot. */
interface DecisionAnswerLike {
  type: string;
  confirmed?: boolean;
  chip?: { label: string };
  then?: { label: string };
}

interface WordsOpts {
  locale?: Locale;
  timeZone?: string | null;
}

const localeOf = (locale?: Locale): Locale =>
  isLocale(locale) ? locale : ambientCatalogLocale();

/**
 * What the decision's ask offers, in the card's words: a choose's options, a
 * confirm's two answers (their own labels, else Yes / No). The recommended
 * one marked. Nothing for any other ask.
 */
export function decisionRoomOptions(
  ask: DecisionAskLike | null | undefined,
  locale?: Locale
): RoomPostDecision["options"] {
  if (!ask) return [];
  const mark = (label: string, recommended?: boolean) =>
    recommended === true ? { label, recommended: true as const } : { label };
  if (ask.mode === "choose") {
    return (ask.options ?? []).map((o) => mark(o.label, o.recommended));
  }
  if (ask.mode === "confirm") {
    const t = askT(localeOf(locale));
    return [
      mark(ask.yes?.label?.trim() || t("ask.yes"), ask.yes?.recommended),
      mark(ask.no?.label?.trim() || t("ask.no"), ask.no?.recommended),
    ];
  }
  return [];
}

/**
 * The choice an answer made, in the card's words: a confirm's button label
 * (Accept / Reject on a decision), a chip's label ("pick → follow-up"), else
 * the person's own words. `null` when nothing was chosen.
 */
export function decisionChoiceLabel(
  ask: DecisionAskLike | null | undefined,
  value: DecisionAnswerLike | null | undefined,
  text?: string | null,
  locale?: Locale
): string | null {
  if (value?.type === "confirm" && typeof value.confirmed === "boolean") {
    const [yes, no] = decisionRoomOptions(
      ask?.mode === "confirm" ? ask : { mode: "confirm" },
      locale
    );
    return (value.confirmed ? yes : no)!.label;
  }
  if (value?.type === "chip" && value.chip?.label) {
    return value.then?.label
      ? `${value.chip.label} → ${value.then.label}`
      : value.chip.label;
  }
  const words = typeof text === "string" ? text.trim() : "";
  return words || null;
}

function dateWords(at: string, opts: WordsOpts): string {
  const when = new Date(at);
  return Number.isFinite(when.getTime())
    ? when.toLocaleDateString(localeOf(opts.locale), {
        day: "numeric",
        month: "short",
        ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
      })
    : at;
}

/**
 * "Decided: <title> → <choice>, by <name>, <date>", or `null` while the
 * decision is undecided (no `chosen`). The room's line when it was settled
 * away from its card, and the first line of the decided card.
 */
export function decisionDecidedLine(
  d: RoomPostDecision,
  opts: WordsOpts = {}
): string | null {
  if (!d.chosen) return null;
  const t = askT(localeOf(opts.locale));
  const date = d.decidedAt ? dateWords(d.decidedAt, opts) : "";
  const name = d.decidedBy?.name?.trim();
  return name
    ? t("ask.decision.decidedBy", {
        title: d.title,
        choice: d.chosen,
        name,
        date,
      })
    : t("ask.decision.decided", { title: d.title, choice: d.chosen, date });
}

/**
 * The card's whole text: the question (or, once decided, the decided line),
 * what the decision says beyond its title, and the options with the
 * recommended one marked.
 */
export function decisionCardText(
  d: RoomPostDecision,
  opts: WordsOpts = {}
): string {
  const t = askT(localeOf(opts.locale));
  const head = decisionDecidedLine(d, opts) ?? d.title;
  const summary = d.summary?.trim();
  const options = d.options.length
    ? [
        t("ask.decision.options"),
        ...d.options.map(
          (o) =>
            `- ${o.recommended ? t("ask.decision.recommended", { label: o.label }) : o.label}`
        ),
      ].join("\n")
    : "";
  return [head, summary && summary !== d.title ? summary : "", options]
    .filter(Boolean)
    .join("\n\n");
}

/** The person's tap on a decision's card, said in the room as them. */
export function decisionTapRoomLine(
  p: { name: string | null; title: string; choice: string },
  locale?: Locale
): string {
  const t = askT(localeOf(locale));
  const name = p.name?.trim();
  return name
    ? t("ask.decision.tapRoom", { name, title: p.title, choice: p.choice })
    : t("ask.decision.tapRoomNoName", { title: p.title, choice: p.choice });
}
