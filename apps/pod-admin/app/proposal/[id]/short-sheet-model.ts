/**
 * The confirm window's SHORT view (founder decision b6c627c9, 2 Jan 2027):
 * for one message or email to send, and for the deletion of one record or
 * document, the few facts the person decides on, with one button.
 *
 * Pure. It answers the short view's facts, or that the whole request is to be
 * shown. The whole request is the answer for everything else: another kind of
 * request, a fact that is not known, a part this file does not read, a text
 * holding characters that do not show. The short view never leaves a fact
 * out in silence.
 */

import {
  readMailRecipients,
  type MailRecipient,
  type ProposalConfirm,
  type ProposalRemoval,
} from "@synap-core/types/proposals";
import { reviewOutbound } from "@synap-core/types/proposals/readings";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { proposalWhy } from "./proposal-why";
import { reviewStatus } from "./review-status";
import type { SheetParams, SheetTargetRead } from "./sheet-model";

/** What the model reads of a request, as `proposals.get` sends it. */
export interface ShortSheetRequest {
  id: string;
  status?: unknown;
  createdAt?: unknown;
  lifetimeHours?: unknown;
  proposalType?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  governanceReason?: string | null;
  viewerCanReview?: boolean | null;
  data?: unknown;
  review?: unknown;
  setup?: unknown;
  confirm?: ProposalConfirm | null;
}

interface Asked {
  /** The app that asked, by its name. */
  app: string;
  /** The revision these facts were read from: what an approval names. */
  revision: number;
}

export interface SendFacts extends Asked {
  kind: "email" | "message";
  /** Every recipient; a conversation's has no address when its tool has none. */
  to: { name: string | null; address: string | null }[];
  /** The tool a message goes through; null for an email. */
  service: string | null;
  /** The account it leaves from. */
  account: string;
  subject: string | null;
  text: string;
  /** How many of the recipients get a first message. */
  firstTo: number;
  /** The web addresses in the text, as written. */
  links: string[];
}

export interface DeleteFacts extends Asked {
  kind: "delete";
  name: string;
  /** What it is: the record's kind, or null for a document. */
  recordKind: string | null;
  /** What goes with it; `versions` for a document. */
  goes: {
    fields: number;
    links: number;
    document: boolean;
    roles: string[];
    versions: boolean;
  };
  /** `days` null: no date ends it. Null: it cannot be taken back. */
  restore: { days: number | null } | null;
}

export type ShortSheetFacts = SendFacts | DeleteFacts;

/** `wait`: everything is there but the app's own read, still out. */
export type ShortSheetAnswer =
  | { view: "short"; facts: ShortSheetFacts }
  | { view: "long" }
  | { view: "wait" };

const LONG: ShortSheetAnswer = { view: "long" };

type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** An emoji made of several is one sign: its joiner is not a hidden one. */
const EMOJI_JOINER =
  /(?<=\p{Extended_Pictographic}|\u{FE0F}|\p{Emoji_Modifier})\u200D(?=\p{Extended_Pictographic})/gu;
/** Characters that do not show, beside a line break and a tab. */
const UNSEEN =
  /[\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]|[^\P{Cc}\n\r\t]/u;

/** Does every character of a text show as it reads? */
export function showsWhole(text: string): boolean {
  return !UNSEEN.test(text.replace(EMOJI_JOINER, ""));
}

/** A one-line value that shows whole, or null. */
function line(v: unknown): string | null {
  return typeof v === "string" &&
    v.trim() &&
    showsWhole(v) &&
    !/[\n\r\t]/.test(v)
    ? v.trim()
    : null;
}

const LINK =
  /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|(?<![@\w.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"«»]*/gi;

/** The web addresses a text holds, each once, as written. */
export function linksIn(text: string): string[] {
  const found = [...text.matchAll(LINK)].map((m) =>
    m[0].replace(/(?<![.,;:!?)\]}'’])[.,;:!?)\]}'’]+$/, "")
  );
  return [...new Set(found)];
}

/** What the pod itself writes on a request, beside what it asks. */
const FILED = [
  "workspaceId",
  "summary",
  "reasoning",
  "sessionSource",
  "intentRequest",
  "_governanceDecision",
];
const RUN_KEYS = new Set([
  ...FILED,
  "skillId",
  "verbId",
  "parameters",
  "connectionSelector",
  "reviewedKeys",
  "idempotencyKey",
]);
const MESSAGE_KEYS = new Set([
  ...FILED,
  "threadId",
  "body",
  "platform",
  "channelId",
  "entityId",
  "provider",
  "accountId",
  "draftedBy",
  "capabilityKind",
  "capabilityId",
  "agentUserId",
  "sessionId",
  "playbookId",
]);

/** The request's own data, when this file reads every part of it. */
function dataOf(p: ShortSheetRequest, known: ReadonlySet<string>): Bag | null {
  if (!isBag(p.data)) return null;
  return Object.keys(p.data).every((key) => known.has(key)) ? p.data : null;
}

/** Recipients are all on screen beside the button; more than this, the long view. */
const RECIPIENTS_MAX = 3;

/** A text to send, whole: kept as written, null when it does not all show. */
function textOf(v: unknown): string | null {
  return typeof v === "string" && v.trim() && showsWhole(v) ? v : null;
}

function emailFacts(
  p: ShortSheetRequest,
  asked: Asked,
  confirm: ProposalConfirm
): SendFacts | null {
  const send = confirm.send;
  const data = dataOf(p, RUN_KEYS);
  if (send?.via !== "tool" || !data || !isBag(data.parameters)) return null;
  const { fields } = send;
  const names = new Set([fields.to, fields.subject, fields.text]);
  const given = Object.keys(data.parameters);
  if (given.length !== names.size || !given.every((key) => names.has(key)))
    return null;
  const to = readMailRecipients(data.parameters[fields.to]);
  const subject = line(data.parameters[fields.subject]);
  const text = textOf(data.parameters[fields.text]);
  const account = line(send.account);
  if (!to?.length || to.length > RECIPIENTS_MAX) return null;
  if (!to.every((r) => !r.name || showsWhole(r.name))) return null;
  if (!subject || !text || !account) return null;
  const only = to.length === 1 ? to[0]! : null;
  const named = (r: MailRecipient) =>
    r === only ? (line(send.recipientName) ?? r.name) : r.name;
  const addresses = new Set(to.map((r) => r.address.toLowerCase()));
  return {
    ...asked,
    kind: "email",
    to: to.map((r) => ({ name: named(r), address: r.address })),
    service: null,
    account,
    subject,
    text,
    firstTo: send.firstTo.filter((address) => addresses.has(address)).length,
    links: linksIn(`${subject}\n${text}`),
  };
}

function messageFacts(
  p: ShortSheetRequest,
  asked: Asked,
  confirm: ProposalConfirm
): SendFacts | null {
  const send = confirm.send;
  const data = dataOf(p, MESSAGE_KEYS);
  const out = reviewOutbound(p.review);
  if (send?.via !== "conversation" || !data || !out?.serviceId) return null;
  const ref = out.recipient?.ref;
  const name = line(out.recipient?.name);
  const account = line(out.account?.label);
  const text = textOf(data.body);
  if (
    ref?.kind !== "entity" ||
    ref.id !== send.recipientId ||
    !name ||
    !account ||
    !text
  )
    return null;
  return {
    ...asked,
    kind: "message",
    to: [{ name, address: send.phone }],
    service: resolveServiceName(out.serviceId),
    account,
    subject: null,
    text,
    firstTo: send.first ? 1 : 0,
    links: linksIn(text),
  };
}

function deleteFacts(
  p: ShortSheetRequest,
  asked: Asked,
  confirm: ProposalConfirm
): DeleteFacts | null {
  const review = isBag(p.review) ? p.review : {};
  const removal = review.removal as ProposalRemoval | undefined;
  const name = line(removal?.name);
  if (!removal || !name) return null;
  if (Array.isArray(review.changes) && review.changes.length > 0) return null;
  if (removal.recoverable && !confirm.restore) return null;
  const restore = removal.recoverable ? confirm.restore! : null;
  if (p.targetType === "document")
    return {
      ...asked,
      kind: "delete",
      name,
      recordKind: null,
      goes: {
        fields: 0,
        links: 0,
        document: false,
        roles: [],
        versions: true,
      },
      restore,
    };
  // Each count is absent when the pod did not measure it: never read as none.
  if (
    removal.entityId !== p.targetId ||
    removal.propertyCount === undefined ||
    removal.relationCount === undefined ||
    removal.hasDocument === undefined ||
    removal.roles === undefined
  )
    return null;
  return {
    ...asked,
    kind: "delete",
    name,
    recordKind: removal.kind,
    goes: {
      fields: removal.propertyCount,
      links: removal.relationCount,
      document: removal.hasDocument,
      roles: removal.roles,
      versions: false,
    },
    restore,
  };
}

function factsOf(
  p: ShortSheetRequest,
  asked: Asked,
  confirm: ProposalConfirm
): ShortSheetFacts | null {
  switch (p.proposalType) {
    case "capability.run":
      return emailFacts(p, asked, confirm);
    case "messaging.external.send":
      return messageFacts(p, asked, confirm);
    case "delete":
      return p.targetType === "entity" || p.targetType === "document"
        ? deleteFacts(p, asked, confirm)
        : null;
    default:
      return null;
  }
}

export function shortSheet(input: {
  request: ShortSheetRequest;
  /** The revision the page read (`renderedRevision`). */
  revision: number | undefined;
  sheet: SheetParams;
  /** `proposals.sheetTarget`'s answer; undefined while it is read. */
  target: SheetTargetRead;
  targetFailed: boolean;
  /** The page is drawn inside another page's frame. */
  framed: boolean;
  now?: number;
}): ShortSheetAnswer {
  const { request: p, sheet, revision } = input;
  const confirm = p.confirm;
  const app = line(confirm?.app?.name);
  if (
    input.framed ||
    input.targetFailed ||
    input.target?.trusted === false ||
    !confirm ||
    !app ||
    // The window speaks for the app that opened it: the one that asked.
    !sheet.clientId ||
    confirm.app?.clientId !== sheet.clientId ||
    revision === undefined ||
    p.viewerCanReview !== true ||
    reviewStatus(p, input.now) !== "pending" ||
    p.setup
  )
    return LONG;
  // The asker's own reason is read on the whole request.
  const review = isBag(p.review) ? p.review : {};
  if (
    proposalWhy({
      governanceReason: p.governanceReason,
      reasoning: review.reasoning,
    }).proposer
  )
    return LONG;
  const facts = factsOf(p, { app, revision }, confirm);
  if (!facts) return LONG;
  return input.target === undefined
    ? { view: "wait" }
    : { view: "short", facts };
}

/** The last day a deletion made now can be taken back. */
export function restoreUntil(
  days: number,
  locale: string,
  now: number = Date.now()
): string {
  const end = new Date(now + days * 24 * 60 * 60_000);
  const sameYear = end.getFullYear() === new Date(now).getFullYear();
  const text = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(end);
  return locale.startsWith("fr") ? text.replace(/^1 /, "1er ") : text;
}
