/**
 * An action on the OUTSIDE WORLD, read as what happens (founder, 29 Nov 2026,
 * plan 3.7; design §4): who sends, what leaves, where it lands (the service,
 * the account it acts as, the recipient), what comes back, and whether it can
 * be taken back. One reader per type of request:
 *
 *   - a message sent outside (`messaging.external.send`),
 *   - a tool run (`capability.run`),
 *   - a webhook a host is wired to (`webhook/inbound_source.connect`: the pod
 *     hands the host an address and a secret),
 *   - a deploy (`focus_session/dev.deploy_approval`),
 *   - a send an automation that asks first planned (`automation.send`: a
 *     request a `webhook` or a writing `fetch` makes, or a channel post).
 *
 * SOURCES. What only the pod can join comes from its projection
 * (`review.outbound`, {@link ProposalOutbound}: the account's label, the
 * recipient's name, the destination resolved from the tool's spec); a tool
 * run's call from `review.toolRun`. A message or a tool run with no
 * projection (a row arriving by socket) is no outbound reading: the generic
 * one stands, never a guessed destination. A webhook connect and a deploy
 * read the payload the pod stored at filing (the connect's `preview`, the
 * deploy's repo and commit), like the duty reader. Pure.
 *
 * SECRETS. Nothing here carries one: the projection holds labels and names
 * only, a tool run's secret arguments carry no value (`describeToolRun`), and
 * a webhook's secret is named, never shown.
 */

import {
  resolveServiceIdFor,
  resolveServiceName,
} from "../../service-marks/index.js";
import {
  reviewToolRun,
  type ProposalToolRunParameter,
} from "../capability-run.js";
import {
  DEV_DEPLOY_APPROVAL_TYPE,
  describeDevDeployProposal,
} from "../dev-deploy.js";
import { proposalsT } from "../copy.js";

/** The types read as a flow. */
export const OUTBOUND_TYPES = [
  "message",
  "toolRun",
  "webhook",
  "deploy",
  "automationSend",
] as const;
export type OutboundType = (typeof OUTBOUND_TYPES)[number];

/** A pod object a flow names, to open. */
export interface OutboundRef {
  kind: "entity" | "channel";
  id: string;
}

/**
 * The pod's projection of where a message or a tool run goes
 * (`review.outbound`, built by the pod's request read): the joins a client
 * cannot make. Within the viewer's read floor: an account that is not theirs
 * and a recipient they cannot read are `null`. Never a secret, a token or an
 * external id.
 */
export interface ProposalOutbound {
  /** The service it lands on (`resolveServiceIdFor`), or null when none is known. */
  serviceId: string | null;
  /** The destination's own name when no known service names it (a tool's name). */
  name: string | null;
  /** The web address it calls, when the tool declares one. */
  host: string | null;
  /**
   * The account it acts as: `{label}` (a messaging account's name), `{label:
   * null}` (the viewer's own connection, which carries no name), or null (no
   * account, or not one the viewer holds).
   */
  account: { label: string | null } | null;
  /** Who receives it, when the viewer can read them. */
  recipient: { name: string; ref: OutboundRef | null } | null;
}

export interface OutboundFlow {
  type: OutboundType;
  /** Who sends: the AI that asked, the person, or the pod itself (a webhook's secret). */
  from: { kind: "agent" | "person" | "pod"; name: string | null };
  /** What leaves, as it will leave. */
  sends: {
    label: string;
    /** A message's body, whole. */
    text: string | null;
    /** A message's subject line, when it has one. */
    subject: string | null;
    /** A tool run's arguments (a secret one carries no value). */
    parameters: ProposalToolRunParameter[] | null;
    /** Short facts (a commit, a branch). */
    lines: string[];
  };
  /** Where it lands. */
  to: {
    serviceId: string | null;
    /** The service's or the destination's name, never a raw id. */
    name: string;
    /** The place within the service (a project, an organization, a deploy target). */
    place: string | null;
    host: string | null;
    account: { label: string | null } | null;
    recipient: { name: string; ref: OutboundRef | null } | null;
  };
  /** What will happen, in one plain sentence. */
  sentence: string;
  /** What comes back: before deciding, what to expect; after, what came. */
  returns: {
    expect: string | null;
    got: {
      status: "sent" | "held" | "done";
      at: string | null;
      ref: OutboundRef | null;
    } | null;
  };
  /** False: it cannot be taken back once it ran. Null: not known. */
  reversible: boolean | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** The pod's `review.outbound`, or null when the row carries none readable. */
export function reviewOutbound(review: unknown): ProposalOutbound | null {
  const raw = isObj(review) ? review.outbound : undefined;
  if (!isObj(raw)) return null;
  const account = isObj(raw.account) ? { label: str(raw.account.label) } : null;
  const recipientName = isObj(raw.recipient) ? str(raw.recipient.name) : null;
  const refRaw = isObj(raw.recipient) ? raw.recipient.ref : null;
  const ref: OutboundRef | null =
    isObj(refRaw) &&
    (refRaw.kind === "entity" || refRaw.kind === "channel") &&
    str(refRaw.id)
      ? { kind: refRaw.kind, id: str(refRaw.id)! }
      : null;
  return {
    serviceId: str(raw.serviceId),
    name: str(raw.name),
    host: str(raw.host),
    account,
    recipient: recipientName ? { name: recipientName, ref } : null,
  };
}

/** Where it lands, named: the service's name, else the destination's own. */
function destinationName(serviceId: string | null, own: string | null): string {
  return serviceId ? resolveServiceName(serviceId) : (own ?? "");
}

function fromOf(row: OutboundRow): OutboundFlow["from"] {
  const agent = str(row.agentActorName);
  return agent
    ? { kind: "agent", name: agent }
    : { kind: "person", name: null };
}

/** The row fields the readers read (a `ProposalReadingRow` fits). */
export interface OutboundRow {
  proposalType?: string | null;
  agentActorName?: string | null;
  data?: unknown;
  review?: unknown;
}

// ── A message sent outside ──────────────────────────────────────────────────

function messageFlow(row: OutboundRow, payload: unknown): OutboundFlow | null {
  const out = reviewOutbound(row.review);
  const data = isObj(payload) ? payload : {};
  const text = str(data.body);
  if (!out || !text) return null;
  const t = proposalsT();
  const serviceId =
    out.serviceId ??
    resolveServiceIdFor({ provider: str(data.provider) ?? str(data.platform) });
  const service = destinationName(serviceId, out.name);
  const sent = isObj(data.sentResult) ? data.sentResult : null;
  const channelId = sent ? str(sent.channelId) : null;
  return {
    type: "message",
    from: fromOf(row),
    sends: {
      label: t("proposals.reading.outbound.message.sends"),
      text,
      subject: str(data.subject),
      parameters: null,
      lines: [],
    },
    to: {
      serviceId,
      name: service,
      place: null,
      host: null,
      account: out.account,
      recipient: out.recipient,
    },
    sentence: out.recipient
      ? t("proposals.reading.outbound.message.sentenceTo", {
          who: out.recipient.name,
          service,
        })
      : t("proposals.reading.outbound.message.sentence", { service }),
    returns: {
      expect: t("proposals.reading.outbound.message.returns"),
      got: sent
        ? {
            status: "sent",
            at: str(sent.sentAt),
            ref: channelId ? { kind: "channel", id: channelId } : null,
          }
        : isObj(data.held)
          ? { status: "held", at: null, ref: null }
          : null,
    },
    reversible: false,
  };
}

// ── A tool run ──────────────────────────────────────────────────────────────

function toolRunFlow(row: OutboundRow, payload: unknown): OutboundFlow | null {
  const out = reviewOutbound(row.review);
  const run = reviewToolRun(row.review);
  if (!out || !run) return null;
  const t = proposalsT();
  const service = destinationName(out.serviceId, out.name ?? run.tool ?? null);
  if (!service) return null;
  const data = isObj(payload) ? payload : {};
  return {
    type: "toolRun",
    from: fromOf(row),
    sends: {
      label: t("proposals.reading.outbound.toolRun.sends"),
      text: null,
      subject: null,
      parameters: run.parameters,
      lines: [],
    },
    to: {
      serviceId: out.serviceId,
      name: service,
      place: null,
      host: out.host,
      account: out.account,
      recipient: null,
    },
    sentence: t("proposals.reading.outbound.toolRun.sentence", {
      action: run.action,
      service,
    }),
    returns: {
      expect: t("proposals.reading.outbound.toolRun.returns", { service }),
      got:
        data.runResult !== undefined && data.runResult !== null
          ? { status: "done", at: null, ref: null }
          : null,
    },
    reversible: null,
  };
}

// ── A webhook a host is wired to ────────────────────────────────────────────

function webhookFlow(_row: OutboundRow, payload: unknown): OutboundFlow | null {
  const data = isObj(payload) ? payload : {};
  const preview = isObj(data.preview) ? data.preview : null;
  const host = preview && isObj(preview.host) ? preview.host : null;
  const kind = host ? str(host.kind) : null;
  const source =
    preview && isObj(preview.source) ? str(preview.source.name) : null;
  if (!kind || !source) return null;
  const t = proposalsT();
  const serviceId = resolveServiceIdFor({ provider: kind });
  const service = destinationName(serviceId, kind);
  return {
    type: "webhook",
    // The pod mints the secret and hands it over itself: no one else sees it.
    from: { kind: "pod", name: null },
    sends: {
      label: t("proposals.reading.outbound.webhook.sends"),
      text: null,
      subject: null,
      parameters: null,
      lines: [],
    },
    to: {
      serviceId,
      name: service,
      place: str(host!.projectName) ?? str(host!.org),
      host: null,
      account: null,
      recipient: null,
    },
    sentence: t("proposals.reading.outbound.webhook.sentence", {
      service,
      source,
    }),
    returns: {
      expect: t("proposals.reading.outbound.webhook.returns", {
        service,
        source,
      }),
      got: null,
    },
    reversible: null,
  };
}

// ── A deploy ────────────────────────────────────────────────────────────────

function deployFlow(row: OutboundRow, payload: unknown): OutboundFlow | null {
  const deploy = describeDevDeployProposal({
    proposalType: row.proposalType ?? DEV_DEPLOY_APPROVAL_TYPE,
    data: payload,
  });
  if (!deploy) return null;
  const t = proposalsT();
  const data = isObj(payload) ? payload : {};
  const targetHost = str(data.targetHost);
  const serviceId = resolveServiceIdFor({ host: targetHost });
  const place = deploy.target ?? deploy.branch;
  return {
    type: "deploy",
    from: fromOf(row),
    sends: {
      label: t("proposals.reading.outbound.deploy.sends"),
      text: null,
      subject: null,
      parameters: null,
      lines: [deploy.repo, deploy.branch, deploy.commit],
    },
    to: {
      serviceId,
      name: destinationName(serviceId, place),
      place: serviceId ? place : null,
      host: null,
      account: null,
      recipient: null,
    },
    sentence: t("proposals.reading.outbound.deploy.sentence", {
      what: deploy.title,
    }),
    returns: { expect: null, got: null },
    reversible: null,
  };
}

// ── A send an automation that asks first planned ────────────────────────────

/** The proposal type of a send an automation that asks first planned. */
export const AUTOMATION_SEND_PROPOSAL_TYPE = "automation.send";

/** How much of a request's body the card shows. */
const BODY_SUMMARY_MAX = 280;

function urlParts(raw: string | null): { host: string; path: string } | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    // Never the query or the fragment: a key may ride there.
    return { host: u.host, path: u.pathname === "/" ? "" : u.pathname };
  } catch {
    return null;
  }
}

/** Where a planned channel post lands, in words. */
function postWhere(destination: unknown): string {
  const t = proposalsT();
  const kind = isObj(destination) ? str(destination.kind) : null;
  switch (kind) {
    case "channel":
      return t("proposals.reading.outbound.automationSend.where.channel");
    case "entity_room":
      return t("proposals.reading.outbound.automationSend.where.entityRoom");
    case "personal_thread":
      return t("proposals.reading.outbound.automationSend.where.personal");
    case "proactive":
      return t("proposals.reading.outbound.automationSend.where.feed");
    default:
      return t("proposals.reading.outbound.automationSend.where.run");
  }
}

/**
 * The plan, from the request's payload, or from the stored envelope when a
 * reader hands that instead (the plan sits under its `data`).
 */
function planOf(payload: unknown): Obj {
  if (!isObj(payload)) return {};
  if (payload.kind === undefined && isObj(payload.data)) return payload.data;
  return payload;
}

/** A request's body, cut for the card. */
function bodySummary(body: string | null): string | null {
  if (!body) return null;
  return body.length > BODY_SUMMARY_MAX
    ? `${body.slice(0, BODY_SUMMARY_MAX)}…`
    : body;
}

/**
 * The heading of a planned send ("Send a POST request to hooks.example.com",
 * "Post a message in your feed"), or null when the row is not one.
 */
export function describeAutomationSendProposal(p: {
  proposalType?: string | null;
  data?: unknown;
}): { title: string } | null {
  if (p.proposalType !== AUTOMATION_SEND_PROPOSAL_TYPE) return null;
  const data = planOf(p.data);
  const t = proposalsT();
  if (data.kind === "http") {
    const url = urlParts(str(data.url));
    const method = str(data.method);
    if (!url || !method) return null;
    return {
      title: t("proposals.reading.automationSend.requestHeading", {
        method,
        host: url.host,
      }),
    };
  }
  if (data.kind === "channel_post") {
    return {
      title: t("proposals.reading.automationSend.postHeading", {
        where: postWhere(data.destination),
      }),
    };
  }
  return null;
}

/**
 * A planned send, read from the plan the pod stored: what leaves (a request's
 * method, host and path, a summary of its body, its header NAMES; a post's
 * whole text) and where. A header's value is never shown: a `vault://` one is
 * said to be one of the person's saved secrets, and the secret itself is not
 * in the plan at all (it is resolved only when the approval sends).
 */
function automationSendFlow(
  row: OutboundRow,
  payload: unknown
): OutboundFlow | null {
  const data = planOf(payload);
  const t = proposalsT();
  const sent = isObj(data.sentResult) ? data.sentResult : null;
  if (data.kind === "http") {
    const url = urlParts(str(data.url));
    const method = str(data.method);
    if (!url || !method) return null;
    const headers = isObj(data.headers) ? data.headers : {};
    const names = Object.keys(headers);
    const usesSecret = Object.values(headers).some(
      (v) => typeof v === "string" && v.trim().startsWith("vault://")
    );
    const serviceId = resolveServiceIdFor({ host: url.host });
    return {
      type: "automationSend",
      from: fromOf(row),
      sends: {
        label: t("proposals.reading.outbound.automationSend.request.sends"),
        text: bodySummary(str(data.body)),
        subject: null,
        parameters: null,
        lines: [
          `${method} ${url.host}${url.path}`,
          ...(names.length > 0
            ? [
                t("proposals.reading.outbound.automationSend.headers", {
                  names: names.join(", "),
                }),
              ]
            : []),
          ...(usesSecret
            ? [t("proposals.reading.outbound.automationSend.usesSecret")]
            : []),
        ],
      },
      to: {
        serviceId,
        name: destinationName(serviceId, url.host),
        place: null,
        host: url.host,
        account: null,
        recipient: null,
      },
      sentence: t(
        "proposals.reading.outbound.automationSend.request.sentence",
        {
          method,
          host: url.host,
        }
      ),
      returns: {
        expect: t("proposals.reading.outbound.automationSend.request.returns", {
          host: url.host,
        }),
        got: sent ? { status: "sent", at: str(sent.sentAt), ref: null } : null,
      },
      reversible: false,
    };
  }
  if (data.kind === "channel_post") {
    const text = str(data.content);
    if (!text) return null;
    const where = postWhere(data.destination);
    const channelId = isObj(data.destination)
      ? str(data.destination.channelId)
      : null;
    const sentChannel = sent ? str(sent.channelId) : null;
    return {
      type: "automationSend",
      from: fromOf(row),
      sends: {
        label: t("proposals.reading.outbound.message.sends"),
        text,
        subject: null,
        parameters: null,
        lines: [],
      },
      to: {
        serviceId: null,
        name: where,
        place: null,
        host: null,
        account: null,
        recipient: channelId
          ? { name: where, ref: { kind: "channel", id: channelId } }
          : null,
      },
      sentence: t("proposals.reading.outbound.automationSend.post.sentence", {
        where,
      }),
      returns: {
        expect: t("proposals.reading.outbound.automationSend.post.returns"),
        got: sent
          ? {
              status: "sent",
              at: str(sent.sentAt),
              ref: sentChannel ? { kind: "channel", id: sentChannel } : null,
            }
          : null,
      },
      reversible: false,
    };
  }
  return null;
}

const READERS: Record<
  OutboundType,
  (row: OutboundRow, payload: unknown) => OutboundFlow | null
> = {
  message: messageFlow,
  toolRun: toolRunFlow,
  webhook: webhookFlow,
  deploy: deployFlow,
  automationSend: automationSendFlow,
};

/** Which reader a request type takes, by its proposal type. */
export function outboundTypeOf(
  proposalType: string | null | undefined
): OutboundType | null {
  switch (proposalType) {
    case "messaging.external.send":
      return "message";
    case "capability.run":
      return "toolRun";
    case "inbound_source.connect":
      return "webhook";
    case DEV_DEPLOY_APPROVAL_TYPE:
      return "deploy";
    case AUTOMATION_SEND_PROPOSAL_TYPE:
      return "automationSend";
    default:
      return null;
  }
}

/**
 * The flow of an action on the outside world, or null when the row is not
 * one or does not carry what its reader reads (the generic reading stands).
 */
export function outboundFlowView(
  row: OutboundRow,
  payload: unknown
): OutboundFlow | null {
  const type = outboundTypeOf(row.proposalType);
  return type ? READERS[type](row, payload) : null;
}
