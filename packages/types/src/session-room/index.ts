/**
 * THE SESSION ROOM MODEL — what every app draws when it shows a session's
 * room (plan efb315a5, contract of session 44c56edc): which questions the
 * session still owes the person, the cards the room shows from the session's
 * STATE (`roomCards`: a plan to approve, child work, a result to review, a
 * proposal; orchestration round, 15 Dec 2026), the ONE order of messages,
 * questions and cards, who works the session, and the delivery mark on a
 * person's message.
 *
 * A model, not a widget: the kit (shadcn, every generated app) and the
 * browser (spatial-ui) each render it, so no surface forks the rule. Pure:
 * no I/O, no clock (`now` is a parameter). It imports the runner live window
 * (the runner-state leaf), so the room and the pod read ONE number, the
 * pod's owed rule (`deliverableOwedBy`), and the one derivation of each thing
 * a card shows: the ask card (`askCardView`) and the session's outcomes
 * (`SessionOutcome`, from `projectSessionOutcomes`).
 */
import {
  askCardSlotOf,
  askCardView,
  type AskCardSlot,
  type AskCardSlotSource,
} from "../ask/card.js";
import type { ProposalReviewGraph } from "../proposals/index.js";
import { deliverableOwedBy } from "../units/deliverable.js";
import type { SessionOutcome } from "../units/outcome.js";
import { RUNNER_LIVE_WINDOW_SECONDS } from "../units/runner-state.js";
import { isProposalUndecided } from "../proposals/attention.js";

/** A slot as the pod ships it on focus_sessions.expectedOutputs (only the fields the room reads). */
export interface RoomSlot {
  key?: string;
  label: string;
  /** 'human' = the person owes it. */
  owner?: string | null;
  /** 'done' = met. */
  status?: string | null;
  /** Set (any value, `""` included) = retired. */
  retiredAt?: string | null;
  /** Only a real `true` makes it optional. */
  optional?: boolean | null;
  /** The slot's kind (`criterion` = a grade slot, never decided by an answer). */
  kind?: string | null;
  criterionKey?: string | null;
  /** The decision the person's answer filed. */
  decisionId?: string | null;
  why?: string | null;
  ask?:
    | ({
        mode?: string;
        prompt?: string;
        options?: Array<{
          label: string;
          value?: string;
          recommended?: boolean;
        }>;
      } & Record<string, unknown>)
    | null;
  /** ISO. */
  owedSince?: string | null;
  answer?:
    | ({
        value?: unknown;
        text?: string | null;
        answeredAt?: string | null;
        answeredBy?: string | null;
        messageId?: string | null;
        askSnapshot?: { mode?: string } | null;
      } & Record<string, unknown>)
    | null;
}

/** A room message, as the app already has it, plus what the pod stamps. */
export interface RoomMessageLike {
  id: string;
  /** ISO. */
  createdAt: string;
  /** The session owner / a person wrote it. */
  authorIsPerson: boolean;
  /** `metadata.roomPost`. */
  roomPost?: {
    kind?: string;
    slotLabel?: string | null;
    slotKey?: string | null;
  } | null;
  /** The pod stamps it on an owner message the agent consumed. */
  seenByAgentAt?: string | null;
}

const labelled = (slot: RoomSlot): boolean =>
  typeof slot.label === "string" && slot.label.trim() !== "";

/**
 * "This question is still open for the person": the pod's owed rule,
 * `deliverableOwedBy(slot) === "you"` (`../units/deliverable.ts`), on a slot
 * with a label.
 */
export function isOpenQuestion(slot: RoomSlot): boolean {
  return deliverableOwedBy(slot) === "you" && labelled(slot);
}

/** A slot the person answered (its answer stamp), not open any more. */
function isAnsweredQuestion(slot: RoomSlot): boolean {
  return (
    !isOpenQuestion(slot) &&
    slot.retiredAt == null &&
    slot.optional !== true &&
    labelled(slot) &&
    !!(slot.answer && slot.answer.answeredAt)
  );
}

/**
 * Questions to draw: open + answered (answered ones fold to a line), retired
 * and optional ones left out. In the slots' own order.
 */
export function roomQuestions(
  slots: readonly RoomSlot[]
): Array<{ slot: RoomSlot; state: "open" | "answered" }> {
  const out: Array<{ slot: RoomSlot; state: "open" | "answered" }> = [];
  for (const slot of slots) {
    if (!slot || typeof slot !== "object") continue;
    if (isOpenQuestion(slot)) out.push({ slot, state: "open" });
    else if (isAnsweredQuestion(slot)) out.push({ slot, state: "answered" });
  }
  return out;
}

export type RoomItem<M extends RoomMessageLike> =
  | { kind: "message"; at: string; message: M }
  | {
      kind: "question";
      at: string;
      slot: RoomSlot;
      state: "open" | "answered";
      anchorMessageId: string | null;
    }
  | RoomCardItem;

/**
 * Is this message the room question filed on `slot`? By key when the message
 * and the slot both have one, else by label.
 */
function asksAbout(message: RoomMessageLike, slot: RoomSlot): boolean {
  const post = message.roomPost;
  if (post?.kind !== "question") return false;
  if (post.slotKey && slot.key) return post.slotKey === slot.key;
  return typeof post.slotLabel === "string" && post.slotLabel === slot.label;
}

/**
 * Messages and questions in ONE order.
 *  - A question whose room question message exists (roomPost.kind ===
 *    'question', `asksAbout`: slotKey, else slotLabel) is drawn AT that
 *    message: the message item is replaced by the question item
 *    (anchorMessageId = its id, at = its createdAt). When the agent asked
 *    the same slot more than once, the NEWEST such message anchors it (the
 *    ask that stands); the older ones stay messages.
 *  - Otherwise at slot.owedSince; with no owedSince (or one that is not a
 *    time), after every message (`at` = the last message's time, or '' in an
 *    empty room).
 *  - Cards (`roomCards(...).items`) at their own `at`; a card with no time
 *    (`at` "") after every message, like an untimed question.
 *  - Sort by `at` ascending; equal `at`: a question, then a message, then a
 *    card; otherwise input order (stable).
 */
export function roomTimeline<M extends RoomMessageLike>(
  messages: readonly M[],
  slots: readonly RoomSlot[],
  cards: readonly RoomCardItem[] = []
): RoomItem<M>[] {
  type Keyed = { item: RoomItem<M>; t: number; order: number };
  const keyed: Keyed[] = [];
  const anchored = new Map<string, Keyed["item"]>();
  let order = 0;

  const questions = roomQuestions(slots);
  for (const q of questions) {
    let anchor: M | null = null;
    for (const m of messages) {
      if (asksAbout(m, q.slot)) anchor = m;
    }
    if (anchor && !anchored.has(anchor.id)) {
      anchored.set(anchor.id, {
        kind: "question",
        at: anchor.createdAt,
        slot: q.slot,
        state: q.state,
        anchorMessageId: anchor.id,
      });
    }
  }

  let lastAt = "";
  let lastT = Number.NEGATIVE_INFINITY;
  for (const m of messages) {
    const t = Date.parse(m.createdAt);
    if (Number.isFinite(t) && t >= lastT) {
      lastT = t;
      lastAt = m.createdAt;
    }
    const replaced = anchored.get(m.id);
    keyed.push({
      item: replaced ?? { kind: "message", at: m.createdAt, message: m },
      t: Number.isFinite(t) ? t : Number.POSITIVE_INFINITY,
      order: order++,
    });
  }

  const placed = new Set<RoomSlot>(
    [...anchored.values()].flatMap((i) =>
      i.kind === "question" ? [i.slot] : []
    )
  );
  for (const q of questions) {
    if (placed.has(q.slot)) continue;
    const owed = q.slot.owedSince ? Date.parse(q.slot.owedSince) : NaN;
    const timed = Number.isFinite(owed);
    keyed.push({
      item: {
        kind: "question",
        at: timed ? q.slot.owedSince! : lastAt,
        slot: q.slot,
        state: q.state,
        anchorMessageId: null,
      },
      t: timed ? owed : Number.POSITIVE_INFINITY,
      order: order++,
    });
  }

  for (const card of cards) {
    const t = card.at ? Date.parse(card.at) : NaN;
    const timed = Number.isFinite(t);
    keyed.push({
      item: timed ? card : { ...card, at: lastAt },
      t: timed ? t : Number.POSITIVE_INFINITY,
      order: order++,
    });
  }

  const rank = (item: RoomItem<M>): number =>
    item.kind === "question" ? 0 : item.kind === "message" ? 1 : 2;
  keyed.sort((a, b) => {
    if (a.t !== b.t) return a.t < b.t ? -1 : 1;
    const ra = rank(a.item);
    const rb = rank(b.item);
    if (ra !== rb) return ra - rb;
    return a.order - b.order;
  });
  return keyed.map((k) => k.item);
}

/** Who works the session, from GET /focus-sessions/:id `holder` (SessionHolder) and `runners`. */
export type AgentLine =
  /** A live runner busy / a pod agent mid-turn. */
  | {
      state: "working";
      name: string;
      computer: string | null;
      since: string | null;
    }
  /** Live, idle: it will get messages. */
  | {
      state: "reachable";
      name: string;
      computer: string | null;
      lastSeenAt: string | null;
    }
  /** A known agent, not live (e.g. Claude Code closed). */
  | {
      state: "unreachable";
      name: string;
      computer: string | null;
      lastSeenAt: string | null;
    }
  /** Nothing runs it: messages wait. */
  | { state: "nobody"; name: null; computer: null }
  /** The read did not say (never folded into 'nobody'). */
  | { state: "unknown" };

/** A runner counts live within this long of its `lastSeenAt`: THE window, in ms. */
export const ROOM_RUNNER_LIVE_MS = RUNNER_LIVE_WINDOW_SECONDS * 1000;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v : null;

/** The SessionHolder itself, from a bare holder or its `{status:'ok', holder}` section. */
function holderOf(holder: unknown): Obj | null {
  const h = obj(holder);
  if (!h) return null;
  if (typeof h.status === "string") {
    return h.status === "ok" ? obj(h.holder) : null;
  }
  return typeof h.kind === "string" ? h : null;
}

/** The runner items, from a bare list or an `{status:'ok', items}` section; `null` = unread. */
function runnerItems(runners: unknown): Obj[] | null {
  const objs = (list: unknown[]): Obj[] =>
    list.map(obj).filter((o): o is Obj => o !== null);
  if (Array.isArray(runners)) return objs(runners);
  const r = obj(runners);
  if (r && r.status === "ok" && Array.isArray(r.items)) return objs(r.items);
  return null;
}

function runnerLive(runner: Obj, now: Date): boolean {
  if (runner.state === "ended") return false;
  const seen = str(runner.lastSeenAt);
  if (!seen) return false;
  const t = Date.parse(seen);
  return Number.isFinite(t) && now.getTime() - t <= ROOM_RUNNER_LIVE_MS;
}

const newest = (a: string | null, b: string | null): string | null => {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
};

/**
 * Who works the session. Reads the SessionHolder / session_runners fields
 * defensively (unknown in, typed out):
 *  - no readable holder → 'unknown';
 *  - the holder says nobody, or names no agent → 'nobody';
 *  - the holder's word is `agent_work`, or a live runner of its agent is
 *    `busy` → 'working';
 *  - a live runner of its agent (within ROOM_RUNNER_LIVE_MS) → 'reachable';
 *  - a pod-run or dispatched agent something serves (the pod wakes it on a
 *    message) → 'reachable';
 *  - else (an agent on a computer nothing runs now) → 'unreachable'.
 */
export function agentLineOf(
  holder: unknown,
  runners: unknown,
  now: Date
): AgentLine {
  const h = holderOf(holder);
  if (!h) return { state: "unknown" };
  const agent = obj(h.agent);
  if (h.kind === "nobody" || !agent) {
    return { state: "nobody", name: null, computer: null };
  }
  const agentUserId = str(agent.agentUserId);
  const name =
    str(agent.name) ??
    str(agent.displayName) ??
    str(agent.agentType) ??
    "Agent";
  const computer = str(obj(agent.computer)?.name);

  const own = (runnerItems(runners) ?? []).filter(
    (r) => !agentUserId || !str(r.agentUserId) || r.agentUserId === agentUserId
  );
  const holderRunner = obj(h.runner);
  const candidates = holderRunner ? [holderRunner, ...own] : own;
  const live = candidates
    .filter((r) => runnerLive(r, now))
    .sort(
      (a, b) =>
        Date.parse(str(b.lastSeenAt) ?? "") -
        Date.parse(str(a.lastSeenAt) ?? "")
    );
  const busy = live.find((r) => r.state === "busy");

  if (h.waitKind === "agent_work" || busy) {
    return {
      state: "working",
      name,
      computer,
      since: str(busy?.stateSince) ?? str(h.since),
    };
  }
  if (live[0]) {
    return {
      state: "reachable",
      name,
      computer,
      lastSeenAt: str(live[0].lastSeenAt),
    };
  }
  const servedAt = str(agent.servedAt);
  if (
    agent.nobodyRuns !== true &&
    (agent.reach === "pod" || agent.reach === "dispatch")
  ) {
    return { state: "reachable", name, computer, lastSeenAt: servedAt };
  }
  let lastSeenAt: string | null = servedAt;
  for (const r of candidates)
    lastSeenAt = newest(lastSeenAt, str(r.lastSeenAt));
  return { state: "unreachable", name, computer, lastSeenAt };
}

/** A person's message's delivery mark. null = not a person's message. */
export type Delivery = "sent" | "seen" | "waiting";

export function deliveryOf(
  message: RoomMessageLike,
  agent: AgentLine
): Delivery | null {
  if (!message.authorIsPerson) return null;
  if (message.seenByAgentAt) return "seen";
  if (agent.state === "unreachable" || agent.state === "nobody") {
    return "waiting";
  }
  return "sent";
}

/* ─────────────────────────────────────────────────────────────────────────
 * ROOM CARDS: what the room shows from the session's STATE, beside its
 * messages (orchestration round, 15 Dec 2026; channel map f0ef4938, lane L0).
 * Cards come from state, never from a message kind: a plan still waiting on
 * the person, the child sessions this one handed out, the results it made,
 * and the other proposals filed on it. The question card is the `question`
 * item above (`roomQuestions`): this section adds none.
 *
 * Inputs are the session read shapes (continuation packet sections, the
 * SessionHolder, the session's outcomes, a proposal's review graph), read
 * defensively: unknown in, typed out. A section that failed to read is
 * reported in `unavailable`, never folded into "no cards".
 * ───────────────────────────────────────────────────────────────────────── */

/**
 * A section as a session read ships it: a bare list, an `{status:'ok', items}`
 * section, or `{status:'unavailable', reason}`. Absent (`undefined`) = the
 * read did not carry it: no cards, and not a failure.
 */
export type RoomSection<T> =
  | readonly T[]
  | { status: "ok"; items: readonly T[]; total?: number }
  | { status: "unavailable"; reason: string };

/** A role (a personality slug) an agent wears on a session (`metadata.handedRole`). */
export interface RoomRole {
  slug: string;
  /** The role's name, when the read resolved it; `null` = only the slug is known. */
  label: string | null;
}

/** A proposal filed on the session (`PacketProposalItem`, plus its review graph when read). */
export interface RoomProposalFacts {
  id: string;
  /** Imperative: what approving it will do. */
  title?: string | null;
  proposalType?: string | null;
  /** ISO. */
  createdAt?: string | null;
  /** Absent = pending (the packet lists pending ones only). */
  status?: string | null;
  /** ISO: when it was decided, withdrawn or expired. */
  decidedAt?: string | null;
  /** Its review graph: a plan's sessions and the links between them. */
  graph?: ProposalReviewGraph | null;
}

/** A child session (`PacketChildItem`, plus what the room read adds per child). */
export interface RoomChildFacts {
  id: string;
  title?: string | null;
  status?: string | null;
  statusLabel?: string | null;
  /** ISO: when it was spawned; orders the card. */
  createdAt?: string | null;
  /** SessionHolder (bare or its section): who works it. */
  holder?: unknown;
  /** Its session_runners (bare list or section): live state and run count. */
  runners?: unknown;
  /** Its `metadata.handedRole` (`{[agentUserId]: slug}`, lane L1). */
  handedRole?: unknown;
  /** Its room's newest message. */
  lastMessage?: {
    text?: string | null;
    at?: string | null;
    author?: string | null;
  } | null;
  /** Its declared outputs (`expected_outputs`): its open question comes from them. */
  slots?: RoomSection<RoomSlot> | null;
}

/** A recorded work unit (`PacketWorkUnitItem`): a PR or branch outcome. */
export interface RoomWorkUnitFacts {
  key?: string | null;
  label?: string | null;
  url?: string | null;
  state?: string | null;
  /**
   * The state the pod recorded for the change (`{status: 'ok', label}`; the
   * packet carries it as `prState`, the frame read passes it on here).
   */
  changeState?: unknown;
}

/** Everything `roomCards` reads about ONE session. */
export interface RoomFacts {
  /** This session: a plan's steps name it as their parent. */
  sessionId: string;
  /** Pending proposals filed on it (`userMustDecide.proposals`), each with its graph when read. */
  proposals?: RoomSection<RoomProposalFacts>;
  /** Its children (`children`), each with holder, runners, last line, slots. */
  children?: RoomSection<RoomChildFacts>;
  /** Its outcomes, as `projectSessionOutcomes` made them (`outcomes.outcomes`). */
  outcomes?: RoomSection<SessionOutcome>;
  /** Its recorded work units (`workUnits`). */
  workUnits?: RoomSection<RoomWorkUnitFacts>;
}

/**
 * One step of a plan: a child session the plan will create. The agent and
 * role it is handed to come with lane L6 (the plan op names them); until the
 * review graph carries them, the card shows none.
 */
export interface RoomPlanStep {
  /** The step's handle inside the plan: a key, never shown. */
  ref: string;
  /** `displayTitle`, computed by the pod (`resolveSessionTitle`). */
  title: string;
  goal: string;
  /** Refs of the plan steps it waits on. */
  after: string[];
  /** Run order: 1 starts first; steps with the same number run side by side. */
  order: number;
}

/**
 * Where a proposal card's proposal stands. `pending` = nobody has decided it
 * (`isProposalUndecided`: a failed approval included).
 */
export type RoomProposalState =
  "pending" | "approved" | "rejected" | "withdrawn" | "expired";

/**
 * What every card of a proposal carries, plan or not. Optional so a reader
 * built before decided cards existed still compiles: an absent `state` is
 * pending (the read always sends it; older reads listed pending ones only).
 */
export interface RoomProposalStanding {
  state?: RoomProposalState;
  /** ISO: when it was decided; `null` (or absent) while pending, or unread. */
  decidedAt?: string | null;
}

/** A plan: a proposal that creates child sessions. */
export interface RoomPlanCard extends RoomProposalStanding {
  proposalId: string;
  title: string | null;
  /** In run order, then plan order. */
  steps: RoomPlanStep[];
}

/** A child session: who works it, as what, where it stands, what it asks. */
export interface RoomChildCard {
  sessionId: string;
  title: string | null;
  status: string | null;
  statusLabel: string | null;
  /** Who works it and whether it is live (`agentLineOf`). */
  agent: AgentLine;
  /**
   * The user id of the agent that holds it (the holder's agent), so an act
   * on its run (Stop, `stop-session`) names the agent the person was shown;
   * `null` = no agent holds it, or the read did not name one.
   */
  agentUserId: string | null;
  role: RoomRole | null;
  /** Its agent's computer; `null` = none known. */
  computer: string | null;
  lastLine: { text: string; at: string | null; author: string | null } | null;
  /**
   * Its first open question for the person (`isOpenQuestion`): the slot, for
   * the ask card, and its heading, from `askCardView` (never re-derived).
   * `null` = none open, or its slots unread (see `openQuestions`).
   */
  question: { slot: AskCardSlot; heading: string } | null;
  /**
   * How many questions it has open for the person; `null` = its slots were
   * not read or failed to read (unknown, never "none").
   */
  openQuestions: number | null;
  /** "Run n of m" when it ran more than once; `null` = one run or unread. */
  run: { n: number; of: number } | null;
  /** The run now took over from an earlier one (`HolderRunner.tookOver`). */
  tookOverFrom: { computer: string | null; lastSeenAt: string } | null;
}

/** A result the session made: an outcome met, or claimed and waiting on its check. */
export interface RoomResultCard {
  /** The outcome's key (`deriveSlotKeys`). */
  key: string;
  label: string;
  kind: string;
  owner: "agent" | "human";
  /** `met` = delivered or proven; `claimed` = the agent says so, not checked yet. */
  state: "met" | "claimed";
  /** Which door met it; `null` while claimed. */
  metBy: SessionOutcome["metBy"];
  /** The recorded work unit of the same key (a PR), when there is one. */
  workUnit: {
    url: string | null;
    label: string | null;
    /** The recorded change state's word (`changeState.label`), when read. */
    changeLabel: string | null;
  } | null;
  /**
   * The input of its review bundle read (tRPC `focusSessions.reviewBundle`,
   * Hub `GET /focus-sessions/:id/review?outputKey=`): the bundle is read when
   * the card opens, never carried here.
   */
  review: { sessionId: string; outputKey: string };
}

/** Any other proposal filed on the session. */
export interface RoomProposalCard extends RoomProposalStanding {
  proposalId: string;
  title: string | null;
  proposalType: string | null;
}

/** A card in the room, with the time it is drawn at (`""` = no time: drawn last). */
export type RoomCardItem =
  | { kind: "plan"; at: string; plan: RoomPlanCard }
  | { kind: "child"; at: string; child: RoomChildCard }
  | { kind: "result"; at: string; result: RoomResultCard }
  | { kind: "proposal"; at: string; proposal: RoomProposalCard };

export interface RoomCards {
  /** In card order: plans, children, results, proposals (each in read order). */
  items: RoomCardItem[];
  /** Sections that failed to read: their cards are unknown, not absent. */
  unavailable: Array<{
    section: keyof Omit<RoomFacts, "sessionId">;
    reason: string;
  }>;
}

type Read<T> = { items: T[] } | { unavailable: string } | null;

/** A section's items, its failure, or `null` when the read did not carry it. */
function readSection<T>(section: unknown): Read<T> {
  if (section === undefined) return null;
  if (Array.isArray(section)) return { items: section as T[] };
  const s = obj(section);
  if (s && s.status === "ok" && Array.isArray(s.items)) {
    return { items: s.items as T[] };
  }
  if (s && s.status === "unavailable") {
    return { unavailable: str(s.reason) ?? "unavailable" };
  }
  return { unavailable: "unreadable" };
}

const timeOr = (v: unknown): string =>
  typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : "";

/** A role as a read ships it: a bare slug, or `{slug, label|name}`. */
function roleOf(v: unknown): RoomRole | null {
  const slug = str(v);
  if (slug) return { slug, label: null };
  const o = obj(v);
  const s = o ? str(o.slug) : null;
  if (!o || !s) return null;
  return { slug: s, label: str(o.label) ?? str(o.name) };
}

/**
 * The role `handedRole` (`focus_sessions.metadata.handedRole`, lane L1) gives
 * an agent: `{[agentUserId]: slug}` (a `{slug, label}` value, as the roster
 * ships it, reads too). `null` = no role handed, or no agent to look up.
 */
export function handedRoleOf(
  handedRole: unknown,
  agentUserId: string | null
): RoomRole | null {
  const map = obj(handedRole);
  if (!map || !agentUserId) return null;
  return roleOf(map[agentUserId]);
}

/**
 * A proposal's card state, or `null` = it draws no card (an `auto_approved`
 * receipt was never asked of anyone; a `reverted` or unknown word has no
 * state here).
 */
function proposalStanding(p: RoomProposalFacts): RoomProposalStanding | null {
  if (p.status == null || isProposalUndecided(p.status)) {
    return { state: "pending", decidedAt: null };
  }
  switch (p.status) {
    case "approved":
    case "rejected":
    case "withdrawn":
    case "expired":
      return { state: p.status, decidedAt: timeOr(p.decidedAt) || null };
    default:
      return null;
  }
}

/**
 * The plan in a proposal's review graph: its sessions that will be children
 * of `sessionId` (a `spawned_from` link to it, directly or through another
 * step of the plan). `null` = the proposal creates no child of this session.
 */
function planOf(
  proposal: RoomProposalFacts,
  sessionId: string
): Pick<RoomPlanCard, "proposalId" | "title" | "steps"> | null {
  const graph: ProposalReviewGraph | null = obj(proposal.graph)
    ? proposal.graph!
    : null;
  if (!graph || !Array.isArray(graph.sessions)) return null;
  const sessions = graph.sessions.filter(
    (s) => !!s && typeof s.ref === "string" && s.ref !== ""
  );
  if (sessions.length === 0) return null;
  const refs = new Set(sessions.map((s) => s.ref));
  const links = (Array.isArray(graph.links) ? graph.links : []).filter(
    (l) => !!l && typeof l === "object"
  );

  const parentRef = new Map<string, string>();
  const childOfThis = new Set<string>();
  const after = new Map<string, string[]>();
  for (const l of links) {
    const from = l.fromRef;
    if (!from || !refs.has(from)) continue;
    const toRef = l.toRef;
    if (l.type === "spawned_from") {
      if (toRef && refs.has(toRef) && toRef !== from) {
        if (!parentRef.has(from)) parentRef.set(from, toRef);
      } else if (l.toSessionId === sessionId) {
        childOfThis.add(from);
      }
    } else if (
      l.type === "blocked_by" &&
      toRef &&
      refs.has(toRef) &&
      toRef !== from
    ) {
      const list = after.get(from) ?? [];
      if (!list.includes(toRef)) list.push(toRef);
      after.set(from, list);
    }
  }

  const reaches = (ref: string): boolean => {
    const seen = new Set<string>();
    for (
      let r: string | undefined = ref;
      r && !seen.has(r);
      r = parentRef.get(r)
    ) {
      if (childOfThis.has(r)) return true;
      seen.add(r);
    }
    return false;
  };
  const inPlan = sessions.filter((s) => reaches(s.ref));
  if (inPlan.length === 0) return null;
  const planRefs = new Set(inPlan.map((s) => s.ref));

  // Run order: 1 + the latest step it waits on; a wait cycle stops counting.
  const orderOf = new Map<string, number>();
  const visiting = new Set<string>();
  const order = (ref: string): number => {
    const known = orderOf.get(ref);
    if (known !== undefined) return known;
    if (visiting.has(ref)) return 1;
    visiting.add(ref);
    let n = 1;
    for (const dep of after.get(ref) ?? []) {
      if (planRefs.has(dep)) n = Math.max(n, order(dep) + 1);
    }
    visiting.delete(ref);
    orderOf.set(ref, n);
    return n;
  };

  const steps = inPlan.map((s, index) => ({
    index,
    step: {
      ref: s.ref,
      title: s.displayTitle,
      goal: s.goal,
      after: (after.get(s.ref) ?? []).filter((r) => planRefs.has(r)),
      order: order(s.ref),
    } satisfies RoomPlanStep,
  }));
  steps.sort((a, b) => a.step.order - b.step.order || a.index - b.index);
  return {
    proposalId: proposal.id,
    title: str(proposal.title),
    steps: steps.map((s) => s.step),
  };
}

/** Run n of m: the current run's place among the session's runs, by first call. */
function runCount(
  runners: unknown,
  now: Date
): { n: number; of: number } | null {
  const items = runnerItems(runners);
  if (!items || items.length < 2) return null;
  const firstSeen = (r: Obj): number => {
    const t = Date.parse(str(r.firstSeenAt) ?? str(r.lastSeenAt) ?? "");
    return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
  };
  const ordered = items
    .map((r, i) => ({ r, i }))
    .sort((a, b) => firstSeen(a.r) - firstSeen(b.r) || a.i - b.i)
    .map((x) => x.r);
  let current = ordered.length - 1;
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (runnerLive(ordered[i]!, now)) {
      current = i;
      break;
    }
  }
  return { n: current + 1, of: ordered.length };
}

function childCard(child: RoomChildFacts, now: Date): RoomChildCard {
  const agent = agentLineOf(child.holder, child.runners, now);
  const h = holderOf(child.holder);
  const agentUserId = h ? str(obj(h.agent)?.agentUserId) : null;
  const tookOver = obj(obj(h?.runner)?.tookOver);
  const from = obj(tookOver?.from);
  const fromSeen = from ? str(from.lastSeenAt) : null;

  const slots = readSection<RoomSlot>(child.slots ?? undefined);
  const slotItems = slots && "items" in slots ? slots.items : null;
  const questions = slotItems
    ? roomQuestions(slotItems).filter((q) => q.state === "open")
    : [];
  const first = questions[0]?.slot ?? null;
  const askSlot = first ? askCardSlotOf(first as AskCardSlotSource) : null;

  const last = child.lastMessage ?? null;
  const lastText = last ? str(last.text) : null;

  return {
    sessionId: child.id,
    title: str(child.title),
    status: str(child.status),
    statusLabel: str(child.statusLabel),
    agent,
    agentUserId,
    role: handedRoleOf(child.handedRole, agentUserId),
    computer: "computer" in agent ? agent.computer : null,
    lastLine: lastText
      ? { text: lastText, at: str(last!.at), author: str(last!.author) }
      : null,
    question: askSlot
      ? { slot: askSlot, heading: askCardView(askSlot, { now }).heading }
      : null,
    openQuestions: slotItems ? questions.length : null,
    run: runCount(child.runners, now),
    tookOverFrom: fromSeen
      ? { computer: str(from!.computer), lastSeenAt: fromSeen }
      : null,
  };
}

/**
 * A result: an outcome of a declared slot (not a criterion's own outcome)
 * that is met, or claimed and waiting on its check (`needs_review`), read
 * from `projectSessionOutcomes`: never re-derived from raw slots. Not a
 * result: retired ones, one met by the person's answer (the `question` item
 * draws it, answered), one still owed or whose check failed.
 */
function resultOf(
  outcome: SessionOutcome,
  sessionId: string,
  units: readonly RoomWorkUnitFacts[]
): RoomResultCard | null {
  if (!outcome || typeof outcome !== "object") return null;
  const key = str(outcome.key);
  if (!key || outcome.source === "criterion" || outcome.retired) return null;
  if (outcome.metBy === "answer") return null;
  const state = outcome.met
    ? "met"
    : outcome.state?.state === "needs_review"
      ? "claimed"
      : null;
  if (!state) return null;

  const unit = units.find((u) => str(u?.key) === key) ?? null;
  const change = obj(unit?.changeState);
  return {
    key,
    label: outcome.label,
    kind: outcome.kind,
    owner: outcome.owner,
    state,
    metBy: outcome.met ? outcome.metBy : null,
    workUnit: unit
      ? {
          url: str(unit.url),
          label: str(unit.label),
          changeLabel:
            change && change.status === "ok" ? str(change.label) : null,
        }
      : null,
    review: { sessionId, outputKey: key },
  };
}

/**
 * The room's cards, from the session's state. ONE derivation, pure:
 *  - plan: a proposal whose review graph creates children of this
 *    session; its steps in run order;
 *  - child: each child session, with who works it (`agentLineOf`), its role
 *    (`handedRoleOf`), its computer, its last line, its first open question
 *    (`isOpenQuestion`, headed by `askCardView`), its run n of m and the run
 *    it took over from;
 *  - result: each outcome met or claimed, with its PR and the pointer to its
 *    review bundle;
 *  - proposal: every other proposal filed on the session.
 * A decided proposal keeps its card, with its `state`, at the time it was
 * filed (`at`). A section that failed to read draws none
 * and is listed in `unavailable`. Cards a read gives no time are drawn last.
 */
export function roomCards(facts: RoomFacts, now: Date): RoomCards {
  const items: RoomCardItem[] = [];
  const unavailable: RoomCards["unavailable"] = [];
  const read = <T>(section: keyof Omit<RoomFacts, "sessionId">): T[] => {
    const r = readSection<T>(facts[section]);
    if (!r) return [];
    if ("unavailable" in r) {
      unavailable.push({ section, reason: r.unavailable });
      return [];
    }
    return r.items.filter((i) => !!i && typeof i === "object");
  };

  const proposals = read<RoomProposalFacts>("proposals").filter(
    (p) => !!str(p.id)
  );
  const children = read<RoomChildFacts>("children").filter((c) => !!str(c.id));
  const outcomes = read<SessionOutcome>("outcomes");
  const units = read<RoomWorkUnitFacts>("workUnits");

  const others: RoomCardItem[] = [];
  for (const p of proposals) {
    const standing = proposalStanding(p);
    if (!standing) continue;
    const at = timeOr(p.createdAt);
    const plan = planOf(p, facts.sessionId);
    if (plan) items.push({ kind: "plan", at, plan: { ...plan, ...standing } });
    else {
      others.push({
        kind: "proposal",
        at,
        proposal: {
          proposalId: p.id,
          title: str(p.title),
          proposalType: str(p.proposalType),
          ...standing,
        },
      });
    }
  }
  for (const c of children) {
    items.push({
      kind: "child",
      at: timeOr(c.createdAt),
      child: childCard(c, now),
    });
  }
  for (const o of outcomes) {
    const result = resultOf(o, facts.sessionId, units);
    // The time of the verdict that proved or checked it; else drawn last.
    if (result) {
      items.push({ kind: "result", at: timeOr(o.verdict?.at), result });
    }
  }
  items.push(...others);
  return { items, unavailable };
}

/**
 * What a session's room reads of its work (frame read `sessions.room`, tRPC
 * `focusSessions.room`, frame contract 49): the cards of the session the
 * room's channel belongs to, from {@link roomCards}. `sessionId: null` = the
 * channel is not a session's room (no cards, and not a failure). A section
 * that failed to read is in `cards.unavailable`, never folded into "no
 * cards". The room interleaves the cards with its messages through
 * {@link roomTimeline}.
 */
export interface SessionRoomAnswer {
  sessionId: string | null;
  cards: RoomCards;
}

/** The most children one `sessions.room` read draws as cards (the newest first). */
export const SESSION_ROOM_MAX_CHILDREN = 12;

/** The most pending proposals one `sessions.room` read draws (the oldest first). */
export const SESSION_ROOM_MAX_PENDING_PROPOSALS = 10;

/** The most decided proposals one `sessions.room` read draws (the last decided). */
export const SESSION_ROOM_MAX_DECIDED_PROPOSALS = 20;
