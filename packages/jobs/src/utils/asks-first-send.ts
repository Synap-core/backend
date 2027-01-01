/**
 * The SEND half of an asks-first send (`proposeAsksFirstSend` in
 * `automation-governance.ts` files the plan): run by the api's
 * `automation.send` approve executor once the automation's owner said yes.
 * It sends exactly what the plan holds:
 *
 *   - a request (`webhook`, a writing `fetch`): the SSRF check runs AGAIN on
 *     the planned URL (an address can move between filing and approval), then
 *     the `vault://` references the author wrote are resolved, under the
 *     automation owner, only toward the origin the author wrote
 *     (`resolveAuthoredVaultRefs`), then the request goes out through the
 *     pinned door (`safePublicFetch`);
 *   - a channel post: an explicit channel's scope and an entity room's record
 *     are checked again, the room is opened, and the message is inserted with
 *     an id derived from the proposal, so a second call never posts twice.
 *
 * The outcome says whether anything left: `delivered: false` is a definite
 * "nothing was sent" (the caller releases its claim, so approving again
 * retries); a THROW is ambiguous (the request may have reached the far side),
 * and the caller keeps its claim so it never sends twice.
 */
import {
  db,
  eq,
  automations,
  proposals,
  insertChannelMessage,
} from "@synap/database";
import { validateExternalUrl, safePublicFetch } from "@synap/shared-utils";
import { resolveAuthoredVaultRefs } from "./authored-vault-refs.js";
import {
  assertChannelInRunScope,
  entityInRunScope,
  openChannelDestination,
  type ChannelDestination,
} from "./channel-destination.js";
import type {
  AsksFirstHttpPlan,
  AsksFirstChannelPlan,
  AsksFirstSendPayload,
} from "./automation-governance.js";
import { deterministicUuidV5 } from "./deterministic-uuid.js";

export type ApprovedSendOutcome =
  | { delivered: true; result: Record<string, unknown> }
  | { delivered: false; reason: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const isStringMap = (v: unknown): v is Record<string, string> =>
  isObj(v) && Object.values(v).every((x) => typeof x === "string");

/** A planned request writes: an HTTP method token, never a read (GET, HEAD). */
const writesMethod = (m: string) =>
  /^[A-Z]{1,16}$/.test(m) && m !== "GET" && m !== "HEAD";

/**
 * Read a stored payload strictly: the pod wrote it, but an approval that
 * sends with the owner's secrets acts on nothing it cannot read exactly.
 * Null when it is not a plan this door filed.
 */
export function readAsksFirstSendPayload(
  raw: unknown
): AsksFirstSendPayload | null {
  if (!isObj(raw) || typeof raw.automationId !== "string") return null;
  const runWorkspaceId =
    typeof raw.runWorkspaceId === "string" ? raw.runWorkspaceId : null;
  const base = { automationId: raw.automationId, runWorkspaceId };
  if (raw.kind === "http") {
    const method = typeof raw.method === "string" ? raw.method : "";
    if (
      (raw.step !== "webhook" && raw.step !== "fetch") ||
      !writesMethod(method) ||
      typeof raw.url !== "string" ||
      !raw.url ||
      !isStringMap(raw.headers) ||
      !isObj(raw.authoredHeaders) ||
      (raw.body != null && typeof raw.body !== "string") ||
      (raw.authoredUrl != null && typeof raw.authoredUrl !== "string")
    ) {
      return null;
    }
    return {
      ...base,
      kind: "http",
      step: raw.step as "webhook" | "fetch",
      method,
      url: raw.url as string,
      authoredUrl: (raw.authoredUrl ?? null) as string | null,
      headers: raw.headers as Record<string, string>,
      authoredHeaders: raw.authoredHeaders as Obj,
      body: (raw.body ?? null) as string | null,
    };
  }
  if (raw.kind === "channel_post") {
    const destination = readDestination(raw.destination);
    if (
      !destination ||
      typeof raw.content !== "string" ||
      !raw.content ||
      !isObj(raw.metadata)
    ) {
      return null;
    }
    return {
      ...base,
      kind: "channel_post",
      destination,
      content: raw.content as string,
      metadata: raw.metadata as Obj,
    };
  }
  return null;
}

function readDestination(v: unknown): ChannelDestination | null {
  if (!isObj(v)) return null;
  switch (v.kind) {
    case "channel":
      return typeof v.channelId === "string" && v.channelId
        ? { kind: "channel", channelId: v.channelId }
        : null;
    case "entity_room":
      return typeof v.entityId === "string" && v.entityId
        ? { kind: "entity_room", entityId: v.entityId }
        : null;
    case "personal_thread":
    case "proactive":
    case "run_channel":
      return { kind: v.kind };
    default:
      return null;
  }
}

/** What the approval checks before it sends, read fresh from the rows. */
export interface ApprovedSendFacts {
  /** The proposal's status now, its expiry and the person it was filed for. */
  status: string | null;
  expiresAt: Date | null;
  subjectUserId: string | null;
  /** The automation's owner (`createdBy`), or null when the automation is gone. */
  automationOwnerId: string | null;
}

export async function readApprovedSendFacts(
  proposalId: string,
  automationId: string
): Promise<ApprovedSendFacts> {
  const [[row], [automation]] = await Promise.all([
    db
      .select({
        status: proposals.status,
        expiresAt: proposals.expiresAt,
        subjectUserId: proposals.subjectUserId,
      })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1),
    db
      .select({ createdBy: automations.createdBy })
      .from(automations)
      .where(eq(automations.id, automationId))
      .limit(1),
  ]);
  return {
    status: row?.status ?? null,
    expiresAt: row?.expiresAt ?? null,
    subjectUserId: row?.subjectUserId ?? null,
    automationOwnerId: automation?.createdBy ?? null,
  };
}

/**
 * Send an approved plan. `ownerId` is the automation's owner, read by the
 * caller from the automation itself: whose secrets and whose name.
 */
export async function executeApprovedAsksFirstSend(opts: {
  proposalId: string;
  payload: AsksFirstSendPayload;
  ownerId: string;
}): Promise<ApprovedSendOutcome> {
  return opts.payload.kind === "http"
    ? sendRequest(opts.payload, opts.ownerId)
    : postMessage(opts.payload, opts.ownerId, opts.proposalId);
}

async function sendRequest(
  plan: AsksFirstHttpPlan & AsksFirstSendPayload,
  ownerId: string
): Promise<ApprovedSendOutcome> {
  const where = plan.step === "webhook" ? "webhook output" : "fetch node";
  // The SSRF check again, at the moment of sending: checked BEFORE any secret
  // is read; `safePublicFetch` then pins the address it vetted.
  const check = validateExternalUrl(plan.url, { allowedPorts: "any" });
  if (!check.valid) {
    return {
      delivered: false,
      reason: `the address it would call is refused (${check.reason}). Nothing was sent`,
    };
  }
  let headers: Record<string, string>;
  try {
    headers = await resolveAuthoredVaultRefs(
      plan.authoredHeaders,
      plan.headers,
      ownerId,
      where,
      { authoredUrl: plan.authoredUrl, resolvedUrl: plan.url }
    );
  } catch (err) {
    // A refused reference, or a secret the owner no longer holds: nothing left.
    return {
      delivered: false,
      reason: `${err instanceof Error ? err.message : "a secret it uses could not be read"}. Nothing was sent`,
    };
  }
  if (plan.step === "fetch" && plan.body !== null) {
    // The fetch node's own rule: a JSON body says so when no type is set.
    if (!headers["Content-Type"] && !headers["content-type"]) {
      try {
        JSON.parse(plan.body);
        headers = { ...headers, "Content-Type": "application/json" };
      } catch {
        // Not JSON: leave Content-Type unset.
      }
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  let response: Response;
  try {
    // A throw here is ambiguous (the request may have reached the far side):
    // it propagates, and the caller keeps its claim.
    response = await safePublicFetch(
      plan.url,
      {
        method: plan.method,
        headers,
        body: plan.body ?? undefined,
        signal: controller.signal,
      },
      0,
      { allowedPorts: "any" }
    );
  } finally {
    clearTimeout(timer);
  }
  // Only the status is read: release the connection.
  await response.body?.cancel().catch(() => undefined);
  const host = hostOf(plan.url);
  if (!response.ok) {
    return {
      delivered: false,
      reason: `${host} answered ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`,
    };
  }
  return {
    delivered: true,
    result: {
      statusCode: response.status,
      host,
      sentAt: new Date().toISOString(),
    },
  };
}

async function postMessage(
  plan: AsksFirstChannelPlan & AsksFirstSendPayload,
  ownerId: string,
  proposalId: string
): Promise<ApprovedSendOutcome> {
  const workspaceId = plan.runWorkspaceId;
  const dest = plan.destination;
  if (dest.kind === "channel") {
    try {
      await assertChannelInRunScope(dest.channelId, workspaceId, ownerId);
    } catch {
      return {
        delivered: false,
        reason:
          "its channel is no longer one this automation can reach. Nothing was posted",
      };
    }
  }
  if (
    dest.kind === "entity_room" &&
    !(await entityInRunScope(dest.entityId, workspaceId, ownerId))
  ) {
    return {
      delivered: false,
      reason: "the record whose room it was for is gone. Nothing was posted",
    };
  }
  const channelId = await openChannelDestination(dest, {
    workspaceId,
    ownerId,
    automationId: plan.automationId,
  });
  // One id per proposal: a second call conflicts on the primary key and
  // posts (and mirrors) nothing.
  const messageId = deterministicUuidV5(`asks_first_send_post:${proposalId}`);
  await insertChannelMessage({
    id: messageId,
    channelId,
    content: plan.content,
    metadata: plan.metadata,
  });
  return {
    delivered: true,
    result: { messageId, channelId, sentAt: new Date().toISOString() },
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
