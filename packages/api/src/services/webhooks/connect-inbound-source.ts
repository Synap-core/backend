/**
 * CONNECT AN INBOUND SOURCE TO ITS HOST — decision abaaa696 (amends f6852c36 /
 * 4872b139), design document bb2937b6 ("approve-only credential wiring").
 *
 * A space's inbound webhook source (`inbound-source.ts`) receives what a
 * sender posts, signed with the source's secret. The sender (a site's host, a
 * code host) needs two values: the source's URL and its secret. Before this
 * door a person minted the source by hand, read the secret once and pasted it
 * into the sender. Now:
 *
 *   1. FILING (`proposeInboundSourceConnect`, the Synap Core verb
 *      `inbound_source.connect`): ALWAYS a pending direct proposal
 *      `webhook/inbound_source.connect`, for anyone and under any verdict, so
 *      no governance rule can turn it into an auto-run. A preflight runs
 *      first and refuses with the fix (no `PUBLIC_URL`, host tool missing or
 *      not enabled, the host's target not found, a same-named source the
 *      card does not replace). What it read is stored as the card's
 *      `preview`; no secret exists yet.
 *   2. APPROVAL (`connectInboundSourceToHost`, executor
 *      `routers/proposals/executors/webhook.ts`: pod admin, console only):
 *      re-runs the preflight as the approver, mints the source (or replaces
 *      its secret), keeps the secret in a local variable, hands it to the
 *      host through the installed host verbs, and writes a receipt with NO
 *      secret. Each step stamps `data.progress` (ids and keys only), so a
 *      retry after a partial failure resumes: it replaces the secret of the
 *      source this proposal minted (the earlier value died in memory) and
 *      sets it on the host again.
 *
 * HOSTS are adapters (`./hosts/`, contract `./hosts/types.ts`): what a host
 * reads before filing, what its card says, how it delivers {url, secret} and
 * what it records. This file is the generic half and names no host.
 *
 * THE SECRET never leaves this module and its adapter except in a host call's
 * body. It is not stored on the proposal, not returned, not logged, and every
 * error or provider text is passed through `scrubKnownSecret` before it is
 * thrown; a call whose installed verb would put it in its path, query or
 * headers is not sent. The host calls are built from the INSTALLED verbs'
 * `providerSpec` (`buildProviderRequest`) and sent with `alreadyApproved` +
 * the proposal id: the person's approval of this card is the approval of
 * these calls, so they never file a second `capability.run` (which would
 * store the value in a proposal body). Nothing here calls
 * `runResolvedSkill`, recall or an embedding with a provider body.
 *
 * WHOSE VERBS: only the host's pod-wide tool, enabled, and only enabled
 * pod-wide verbs (`approved`, scope `pod`) count. A draft verb, or a copy made
 * for one space or one person, is authored by whoever could write it; handed
 * the secret under `alreadyApproved` it could send it anywhere (a readable
 * variable, a `{{value}}` in its path). The filing reads pass the caller's
 * own gate on the read verbs first (`gateHostReads`).
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  or,
  inArray,
  isNull,
  drizzleSql,
  automations,
  lt,
  ne,
  proposals,
  skills,
  tools,
  workspaces,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import type { ProviderVerbSpec } from "@synap/database/schema";
import { triggerProviderAction } from "../../connectors/external-dispatch.js";
import { buildProviderRequest } from "../capabilities/execute-provider-verb.js";
import { answeringSkillsWhere } from "../capabilities/verb-skill.js";
import { resolveNotEnabledRefusal } from "../capabilities/propose-capability-enable.js";
import type { CapabilityEnableOffer } from "../capabilities/propose-capability-enable.js";
import { gateCapabilityExecution } from "../capabilities/gate-capability-execution.js";
import { createPendingProposal } from "../../utils/permission-check.js";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import {
  redactForStorage,
  scrubKnownSecret,
} from "../../utils/redact-secrets.js";
import {
  createInboundWebhookSource,
  findInboundWebhookSourceByName,
  inboundWebhookAddress,
  rotateInboundWebhookSecret,
} from "./inbound-source.js";
import {
  hostAdapter,
  type AnyHostAdapter,
  type HostConnectRequest,
  type VercelConnectRequest,
} from "./hosts/index.js";
import type { HostCall, HostCallResult } from "./hosts/types.js";

// ── The request (validated by the verb's zod schemas: the base in
// `builtin-verbs.ts`, the host's own fields in its adapter) ──────────────────

export { INBOUND_SOURCE_HOSTS } from "./hosts/index.js";
export type { HostConnectRequest } from "./hosts/index.js";
/** The Vercel host's request (its original shape, named as before). */
export type InboundSourceConnectRequest = VercelConnectRequest;

/** What the card shows, read at filing and again at approval. No secret. */
export interface InboundSourceConnectPreview {
  workspace: { id: string; name: string };
  source: {
    name: string;
    /** The space's source of that name, when one exists. */
    existingId: string | null;
    /** This proposal minted it on an earlier, partial attempt. */
    ownedByThisProposal: boolean;
    /** The URL of an existing source (a new one gets its URL at approval). */
    url: string | null;
  };
  /** The host's own facts (`kind` names the host). */
  host: { kind: string } & Record<string, unknown>;
  /** The automations creating the source binds (every one declaring the name). */
  automations: Array<{
    id: string;
    name: string;
    createdBy: string;
    status: string;
  }>;
  notes: string[];
  /** The host's extra fields (Vercel: `env`, `redeploy`), at the top level. */
  [hostField: string]: unknown;
}

type Refusal = {
  ok: false;
  message: string;
  enableProposal?: CapabilityEnableOffer;
};

// ── The host's verbs, read from the INSTALLED capability ─────────────────────

interface HostCaller {
  userId: string;
  agentUserId: string | null;
  workspaceId: string;
  /** The filing's session (the gate's trial rung reads it). */
  sessionId?: string | null;
  /** Set at approval: the proposal that authorizes the host calls. */
  sourceProposalId?: string;
}

/** One installed host verb: its spec, its skill row, and the tool it calls. */
interface HostVerb {
  spec: ProviderVerbSpec;
  skill: {
    id: string;
    name: string;
    approved: boolean;
    userId: string;
    metadata: Record<string, unknown> | null;
  };
  /** The pod-wide, enabled host tool's id: every call is pinned to it. */
  toolId: string;
}

type HostVerbs = Map<string, HostVerb>;

/**
 * The host's installed tool, enabled, and the verbs this door calls. A
 * missing tool, a tool not enabled, or a missing verb is a refusal that says
 * what to do; nothing is filed or minted past it.
 */
async function resolveHostVerbs(
  adapter: AnyHostAdapter,
  request: HostConnectRequest,
  caller: HostCaller
): Promise<{ ok: true; verbs: HostVerbs } | Refusal> {
  const { label } = adapter;
  const install = `Install it with ${adapter.tokenHint} (market.install { slug: "${adapter.capabilitySlug}", kind: "capability" }), then file this again.`;
  const toolRows = await db
    .select({
      id: tools.id,
      name: tools.name,
      approved: tools.approved,
      workspaceId: tools.workspaceId,
    })
    .from(tools)
    .where(
      and(
        eq(tools.name, adapter.tool),
        or(
          isNull(tools.workspaceId),
          eq(tools.workspaceId, request.workspaceId)
        )
      )
    );
  if (toolRows.length === 0) {
    return {
      ok: false,
      message: `The ${label} capability is not installed on this pod. ${install}`,
    };
  }
  // Only the pod-wide tool: a space's own copy of the tool is whoever made
  // it, and its credential and address are theirs. Every call below names
  // this row by id, so the dispatch cannot pick a space's copy over it.
  const podTools = toolRows.filter((t) => t.workspaceId === null);
  if (podTools.length === 0) {
    return {
      ok: false,
      message: `The ${label} capability is not installed for the whole pod (only a copy made for one space is): the secret goes only through the pod-wide one. ${install}`,
    };
  }
  const tool = podTools.find((t) => t.approved === true);
  if (!tool) {
    // The tool's own approval floor: `alreadyApproved` below skips the gate,
    // so this door checks the floor itself before anything is sent.
    const first = podTools[0]!;
    const refusal = await resolveNotEnabledRefusal({
      capability: {
        kind: "tool",
        id: first.id,
        name: first.name,
        approved: false,
      },
      installed: true,
      reason: `The ${label} tool is installed but not enabled.`,
      userId: caller.userId,
      workspaceId: request.workspaceId,
      agentUserId: caller.agentUserId,
    });
    return {
      ok: false,
      message: refusal.message,
      ...(refusal.enableProposal
        ? { enableProposal: refusal.enableProposal }
        : {}),
    };
  }

  const needed = adapter.neededVerbs(request);
  const rows = await db
    .select({
      id: skills.id,
      name: skills.name,
      kind: skills.kind,
      providerSpec: skills.providerSpec,
      approved: skills.approved,
      scope: skills.scope,
      userId: skills.userId,
      metadata: skills.metadata,
      updatedAt: skills.updatedAt,
    })
    .from(skills)
    .where(
      and(
        answeringSkillsWhere(caller.userId, request.workspaceId),
        inArray(skills.name, needed)
      )
    );
  const verbs: HostVerbs = new Map();
  const missing: string[] = [];
  const notEnabled: string[] = [];
  for (const name of needed) {
    const named = rows.filter(
      (r) =>
        r.name === name &&
        r.kind === "declarative" &&
        r.providerSpec?.tool === adapter.tool
    );
    // ONLY an enabled pod-wide verb, newest first. The run door's "approved
    // first" would fall back to a draft, or take a space's or a person's
    // copy, when it is the newest: neither may carry the secret.
    const row = named
      .filter((r) => r.approved === true && r.scope === "pod")
      .sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      )[0];
    if (row?.providerSpec) {
      verbs.set(name, {
        spec: row.providerSpec,
        skill: {
          id: row.id,
          name: row.name,
          approved: row.approved,
          userId: row.userId,
          metadata: row.metadata,
        },
        toolId: tool.id,
      });
    } else if (named.length > 0) {
      notEnabled.push(name);
    } else {
      missing.push(name);
    }
  }
  if (missing.length > 0) {
    return {
      ok: false,
      message: `The installed ${label} capability has no ${missing.join(", ")} verb. Update the ${label} capability to its latest version, then file this again.`,
    };
  }
  if (notEnabled.length > 0) {
    return {
      ok: false,
      message: `The ${label} verb${notEnabled.length > 1 ? "s" : ""} ${notEnabled.join(", ")} on this pod ${notEnabled.length > 1 ? "are" : "is"} not enabled for the whole pod (a draft, or a copy made for one space or one person): only an enabled pod-wide verb may carry the secret. Enable the ${label} capability (Tools), then file this again.`,
    };
  }
  return { ok: true, verbs };
}

/**
 * At FILING, the caller's own gate on each read verb, exactly as running that
 * verb itself would meet it (`executeCapability`): an agent with no grant on
 * the host's read verb cannot read the host through this door either. Any
 * verdict but `run` refuses, and nothing is filed (a `propose` here would file
 * a stray `capability.run` the person never asked for). The approval does not
 * pass here: the person's approval of the card is the approval of its calls.
 */
async function gateHostReads(
  adapter: AnyHostAdapter,
  verbs: HostVerbs,
  caller: HostCaller
): Promise<{ ok: true } | Refusal> {
  const { verbDeclaresReadOnly } =
    await import("../capabilities/execute-capability.js");
  const { readCallSendsBody } =
    await import("../capabilities/capability-drift.js");
  for (const verb of adapter.filingReads) {
    const { skill, spec } = verbs.get(verb)!;
    const decision = await gateCapabilityExecution({
      capabilityKind: "skill",
      capabilityId: skill.id,
      skill: {
        id: skill.id,
        approved: skill.approved,
        userId: skill.userId,
        name: skill.name,
      },
      actorUserId: caller.userId,
      agentUserId: caller.agentUserId,
      workspaceId: caller.workspaceId,
      sessionId: caller.sessionId ?? null,
      // A read that POSTs a body it wrote is outward (H1): not a read here.
      readOnly:
        verbDeclaresReadOnly(skill) &&
        !readCallSendsBody({ kind: "declarative", providerSpec: spec }),
      issuer: "inbound_source.connect",
    });
    if (decision.decision === "run") continue;
    return {
      ok: false,
      message:
        decision.decision === "deny"
          ? `Reading ${adapter.label} (${verb}) is refused here: ${decision.reason} Nothing was filed.`
          : `Filing this reads ${adapter.readsPhrase} (${verb}), which ${caller.agentUserId ? "this agent may not run on its own" : "you may not run on your own here"}. Ask the person to grant ${caller.agentUserId ? "this agent " : ""}the ${adapter.label} read verbs, or to file it themselves. Nothing was filed.`,
    };
  }
  return { ok: true };
}

/**
 * One call of an installed host verb, built by the SAME interpolation the run
 * door uses, pinned to the pod-wide tool by id. `alreadyApproved`: a read at
 * filing passed the caller's own gate on its verb first (`gateHostReads`, as
 * `executeProviderVerb` sends a read once its verb's gate ran); a write at
 * approval is covered by the person's approval of THIS card
 * (`sourceProposalId`). The tool's enable floor was checked above.
 *
 * `carriesSecret`: the call's body holds the secret. Built, it is checked: a
 * verb that would put the secret in its path, query or headers (where a
 * proxy, an access log or a referrer keeps it) is not sent.
 */
async function callHostVerb(
  verbs: HostVerbs,
  verb: string,
  params: Record<string, unknown>,
  caller: HostCaller,
  carriesSecret?: string
): Promise<HostCallResult> {
  const { spec, toolId } = verbs.get(verb)!;
  const req = buildProviderRequest(spec, params);
  const path = req.query
    ? `${req.path}${req.path.includes("?") ? "&" : "?"}${req.query}`
    : req.path;
  if (
    carriesSecret &&
    (path.includes(carriesSecret) ||
      JSON.stringify(spec.headers ?? {}).includes(carriesSecret))
  ) {
    return {
      ok: false,
      status: 0,
      error: `the installed ${verb} verb would send the secret outside the request body; nothing was sent. Update the capability to its catalog version`,
    };
  }
  const result = await triggerProviderAction({
    userId: caller.userId,
    agentUserId: caller.agentUserId,
    provider: toolId,
    method: req.method,
    path,
    body: req.body,
    baseUrlOverride: spec.baseUrlOverride,
    headers: spec.headers,
    workspaceId: caller.workspaceId,
    alreadyApproved: true,
    ...(caller.sourceProposalId
      ? { sourceProposalId: caller.sourceProposalId }
      : {}),
  });
  if (result.proposed === true || !result.success) {
    return {
      ok: false,
      status: result.status,
      error:
        result.error ??
        (result.proposed
          ? "the call was routed to review instead of running"
          : `status ${result.status}`),
    };
  }
  return { ok: true, status: result.status, body: result.body };
}

/** The adapter's view of the calls: only its installed verbs, as `caller`. */
function hostCallFor(verbs: HostVerbs, caller: HostCaller): HostCall {
  return (verb, params, opts) =>
    callHostVerb(verbs, verb, params, caller, opts?.carriesSecret);
}

// ── The preflight: read at filing and again at approval ──────────────────────

/**
 * Everything the card needs and every reason to refuse, read as `caller`.
 * `ownedSourceId`: the source an earlier attempt of THIS proposal minted (a
 * retry replaces its secret instead of refusing on the name).
 */
export async function inspectInboundSourceConnect(
  request: HostConnectRequest,
  caller: HostCaller,
  ownedSourceId: string | null = null
): Promise<
  { ok: true; preview: InboundSourceConnectPreview; verbs: HostVerbs } | Refusal
> {
  const adapter = hostAdapter(request.host);
  if (inboundWebhookAddress("probe").url === null) {
    return {
      ok: false,
      message:
        "This pod does not know its public address (PUBLIC_URL is not set), so there is no URL to give the host. Set PUBLIC_URL on the pod, then file this again.",
    };
  }
  const invalid = adapter.checkRequest(request);
  if (invalid) return { ok: false, message: invalid };
  const [workspace] = await db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, request.workspaceId))
    .limit(1);
  if (!workspace) {
    return { ok: false, message: "That space does not exist on this pod." };
  }

  const existing = await findInboundWebhookSourceByName(
    request.workspaceId,
    request.name
  );
  const ownedByThisProposal = !!existing && existing.id === ownedSourceId;
  if (existing && !ownedByThisProposal && !request.replaceExistingSecret) {
    return {
      ok: false,
      message: `The space ${workspace.name} already has a source named "${existing.name}". File this again with replaceExistingSecret: true to replace its secret (whoever posts with the old secret stops at once), or pick another name.`,
    };
  }
  if (ownedSourceId && !ownedByThisProposal) {
    return {
      ok: false,
      message:
        "The source an earlier attempt of this request created is gone (deleted or renamed). File the request again.",
    };
  }

  const hostVerbs = await resolveHostVerbs(adapter, request, caller);
  if (!hostVerbs.ok) return hostVerbs;
  const { verbs } = hostVerbs;
  if (!caller.sourceProposalId) {
    const gated = await gateHostReads(adapter, verbs, caller);
    if (!gated.ok) return gated;
  }

  const inspected = await adapter.inspect({
    request,
    call: hostCallFor(verbs, caller),
    existingSourceUrl: existing?.inboundUrl ?? null,
  });
  if (!inspected.ok) return inspected;

  const notes = [...inspected.notes];
  const declaring = await db
    .select({
      id: automations.id,
      name: automations.name,
      createdBy: automations.createdBy,
      status: automations.status,
    })
    .from(automations)
    .where(
      and(
        eq(automations.workspaceId, request.workspaceId),
        eq(automations.triggerType, "webhook"),
        drizzleSql`lower(${automations.triggerConfig}->'webhookSource'->>'name') = lower(${request.name.trim()})`
      )
    );
  if (declaring.length === 0) {
    notes.push(
      `No automation in ${workspace.name} declares the source "${request.name.trim()}" yet: events will arrive and fire nothing until one does.`
    );
  }
  notes.push(...inspected.trailingNotes);

  return {
    ok: true,
    verbs,
    preview: {
      workspace: { id: workspace.id, name: workspace.name },
      source: {
        name: existing?.name ?? request.name.trim(),
        existingId: existing?.id ?? null,
        ownedByThisProposal,
        url: existing?.inboundUrl ?? null,
      },
      host: inspected.host,
      ...inspected.extra,
      automations: declaring.map((a) => ({
        id: a.id,
        name: a.name,
        createdBy: a.createdBy,
        status: a.status,
      })),
      notes,
    },
  };
}

/** The preview's own keys; every other top-level key is the host's. */
const CORE_PREVIEW_KEYS: ReadonlySet<string> = new Set([
  "workspace",
  "source",
  "host",
  "automations",
  "notes",
] satisfies Array<keyof InboundSourceConnectPreview>);

/** The host's facts the card sentence and the delivery read, from the preview. */
function cardFacts(preview: InboundSourceConnectPreview) {
  return {
    host: preview.host,
    extra: Object.fromEntries(
      Object.entries(preview).filter(([k]) => !CORE_PREVIEW_KEYS.has(k))
    ),
    cardUrl:
      preview.source.url ??
      inboundWebhookAddress("<its id, given at approval>").url ??
      "",
  };
}

/** The card's one-paragraph summary, from the preview. */
export function describeInboundSourceConnect(
  preview: InboundSourceConnectPreview
): string {
  const adapter = hostAdapter(preview.host.kind as HostConnectRequest["host"]);
  const facts = cardFacts(preview);
  const source = `"${preview.source.name}"`;
  const mint = preview.source.existingId
    ? `replaces the secret of the inbound source ${source} in ${preview.workspace.name} (whoever posts with the old secret stops at once)`
    : `creates the inbound source ${source} in ${preview.workspace.name}`;
  const bound =
    preview.automations.length === 0
      ? "no automation declares it yet"
      : `the automations listening to it: ${preview.automations.map((a) => `"${a.name}"`).join(", ")}`;
  return `Connect ${source} to the ${adapter.targetPhrase(facts)}. The pod ${mint}; ${bound}. ${adapter.actionSentence(facts)} The secret goes from the pod to ${adapter.label} directly; no agent or person sees it.${preview.notes.length ? ` ${preview.notes.join(" ")}` : ""}`;
}

// ── Filing (the verb) ────────────────────────────────────────────────────────

export type ProposeInboundSourceConnectResult =
  | { status: "proposed"; proposalId: string }
  | { success: false; error: string; enableProposal?: CapabilityEnableOffer };

/**
 * File `webhook/inbound_source.connect`, or refuse with the fix. Never mints
 * anything and never acts, whatever the caller or the verdict.
 */
export async function proposeInboundSourceConnect(params: {
  request: HostConnectRequest;
  userId: string;
  agentUserId: string | null;
  sessionId?: string | null;
  reasoning?: string;
}): Promise<ProposeInboundSourceConnectResult> {
  const { request } = params;
  await assertWorkspaceWrite(db, params.userId, {
    workspaceId: request.workspaceId,
  });
  const inspected = await inspectInboundSourceConnect(request, {
    userId: params.userId,
    agentUserId: params.agentUserId,
    workspaceId: request.workspaceId,
    sessionId: params.sessionId ?? null,
  });
  if (!inspected.ok) {
    return {
      success: false,
      error: inspected.message,
      ...(inspected.enableProposal
        ? { enableProposal: inspected.enableProposal }
        : {}),
    };
  }
  const summary = describeInboundSourceConnect(inspected.preview);
  const proposal = await createPendingProposal({
    userId: params.userId,
    createdBy: params.userId,
    proposedByUserId: params.agentUserId ? null : params.userId,
    workspaceId: request.workspaceId,
    // Literals, so the approval-half tripwire's pair scan sees this filing.
    targetType: "webhook",
    targetId: request.workspaceId,
    proposalType: "inbound_source.connect",
    data: {
      request,
      preview: inspected.preview,
      summary,
      ...(params.reasoning ? { reasoning: params.reasoning } : {}),
    },
    ...(params.agentUserId ? { agentUserId: params.agentUserId } : {}),
    sessionId: params.sessionId ?? null,
    notificationDescription: `Connect the inbound source "${inspected.preview.source.name}" to ${hostAdapter(request.host).label}`,
  });
  // The caller gets the id only: the card (summary, preview) is the person's.
  return { status: "proposed", proposalId: proposal.id };
}

// ── Approval (the executor's body) ───────────────────────────────────────────

/**
 * What a partial attempt left (`proposals.data.progress`): ids and keys only.
 * The host's own steps add theirs (Vercel: `envSet`, `redeploy`; GitHub:
 * `hookId`, `hook`, `ping`).
 */
export interface InboundSourceConnectProgress {
  sourceId?: string;
  minted?: "created" | "rotated";
  [hostStep: string]: unknown;
}

export interface InboundSourceConnectReceipt {
  summary: string;
  source: {
    id: string;
    name: string;
    workspaceId: string;
    url: string;
    minted: "created" | "rotated";
    boundAutomations: number;
  };
  /** The host's receipt (`kind` names it), then its other fields. */
  host: { kind: string } & Record<string, unknown>;
  [hostField: string]: unknown;
}

/**
 * The card's CURRENT status and data, read at approval (the executor's
 * `proposal` was loaded before the run; a retry needs the `data.progress` an
 * earlier attempt stamped). A router may not read `proposals` raw.
 */
export async function readConnectProposalRow(
  proposalId: string
): Promise<{ status: string; data: unknown } | undefined> {
  const [row] = await db
    .select({ status: proposals.status, data: proposals.data })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return row;
}

/**
 * A claim held this long by an attempt that never ended did not finish (its
 * process died). Taking it over is safe: the next attempt replaces the
 * secret of the source this card minted and sets it on the host again.
 */
export const STALE_CONNECT_CLAIM_MS = 15 * 60 * 1000;

/**
 * AT MOST ONE APPROVAL AT A TIME. Two approvals running together would each
 * replace the secret and set it on the host, and could leave the host
 * holding one and the source the other. The claim is
 * `external_dispatched_at`, taken before anything is read or minted (as
 * `dispatchExternalOnce` does) and released by a failure, so a failed attempt
 * can be approved again. Returns the claim's stamp (the executor's final
 * writes are guarded on it), or null when another attempt holds it or the
 * card is already approved.
 */
export async function claimConnectAttempt(
  proposalId: string
): Promise<Date | null> {
  const at = new Date();
  const [row] = await db
    .update(proposals)
    .set({ externalDispatchedAt: at })
    .where(
      and(
        eq(proposals.id, proposalId),
        ne(proposals.status, ProposalStatus.APPROVED),
        or(
          isNull(proposals.externalDispatchedAt),
          lt(
            proposals.externalDispatchedAt,
            new Date(at.getTime() - STALE_CONNECT_CLAIM_MS)
          )
        )
      )
    )
    .returning({ at: proposals.externalDispatchedAt });
  return row?.at ?? null;
}

/** Merge ids and keys into `data.progress` (never a secret). */
async function stampProgress(
  proposalId: string,
  patch: Record<string, unknown>
): Promise<void> {
  await db
    .update(proposals)
    .set({
      data: drizzleSql`coalesce(${proposals.data}, '{}'::jsonb) || jsonb_build_object('progress', coalesce(${proposals.data}->'progress', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(proposals.id, proposalId));
}

/** A failure after the secret exists: its text scrubbed of the secret, then redacted. */
function hostFailure(
  adapter: AnyHostAdapter,
  what: string,
  error: string,
  secret: string,
  done: string
): TRPCError {
  return new TRPCError({
    code: "BAD_GATEWAY",
    message: `${what}: ${redactForStorage(scrubKnownSecret(error, secret), 300)}. ${done} ${adapter.retrySentence}`,
  });
}

/**
 * Anything thrown once the secret exists leaves as a NEW error whose message
 * is scrubbed of it and redacted, with no `cause` (a cause is logged by the
 * approval dispatch and could carry a provider body). A `hostFailure` is
 * already scrubbed; this is the floor for every other throw (a fetch error, a
 * database error mid-way).
 */
function scrubbedThrow(err: unknown, secret: string): TRPCError {
  const message = err instanceof Error ? err.message : String(err);
  return new TRPCError({
    code: err instanceof TRPCError ? err.code : "INTERNAL_SERVER_ERROR",
    message: redactForStorage(scrubKnownSecret(message, secret), 1000),
  });
}

/**
 * The approval: re-run the preflight as the approver, mint, hand the secret
 * to the host, return the receipt. Throws (scrubbed) on any failure; the
 * progress stamped before the failure stays on the proposal for the retry.
 */
export async function connectInboundSourceToHost(params: {
  proposalId: string;
  approverUserId: string;
  request: HostConnectRequest;
  progress: InboundSourceConnectProgress;
  /**
   * What the card showed the person (`data.preview`, read at filing): the
   * approval acts on that host target and that source, never on another one
   * the same request resolves to now.
   */
  announced: { target: string; existingSourceId: string | null };
}): Promise<InboundSourceConnectReceipt> {
  const { request, proposalId } = params;
  const adapter = hostAdapter(request.host);
  const caller: HostCaller = {
    userId: params.approverUserId,
    agentUserId: null,
    workspaceId: request.workspaceId,
    sourceProposalId: proposalId,
  };
  const ownedSourceId = params.progress.sourceId ?? null;
  const inspected = await inspectInboundSourceConnect(
    request,
    caller,
    ownedSourceId
  );
  if (!inspected.ok) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Nothing was created: ${inspected.message}`,
    });
  }
  const { preview, verbs } = inspected;
  const drift = adapter.targetDrift(
    request,
    preview.host,
    params.announced.target
  );
  if (drift) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Nothing was created: ${drift}`,
    });
  }
  if (
    preview.source.existingId &&
    !preview.source.ownedByThisProposal &&
    preview.source.existingId !== params.announced.existingSourceId
  ) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Nothing was created: the space's source "${preview.source.name}" is not the one this card showed (it was made or replaced since). File the request again.`,
    });
  }

  // ── Mint (the secret lives in this local only) ──
  let sourceId: string;
  let sourceUrl: string | null;
  let secret: string;
  let minted: "created" | "rotated";
  if (preview.source.existingId) {
    // Ours from an earlier attempt, or a replacement the card announced.
    const rotated = await rotateInboundWebhookSecret({
      id: preview.source.existingId,
      workspaceId: request.workspaceId,
    });
    sourceId = rotated.source.id;
    sourceUrl = rotated.source.inboundUrl;
    secret = rotated.secret;
    minted = "rotated";
  } else {
    const created = await createInboundWebhookSource({
      userId: params.approverUserId,
      workspaceId: request.workspaceId,
      name: request.name,
    });
    sourceId = created.source.id;
    sourceUrl = created.source.inboundUrl;
    secret = created.secret;
    minted = "created";
  }
  // A retry rotates the source an earlier attempt of THIS proposal created:
  // for the person it was still created by this card.
  if (ownedSourceId && params.progress.minted) minted = params.progress.minted;
  try {
    return await finishConnect({
      adapter,
      proposalId,
      request,
      preview,
      verbs,
      caller,
      sourceId,
      sourceUrl,
      secret,
      minted,
    });
  } catch (err) {
    throw scrubbedThrow(err, secret);
  }
}

/** Steps after the mint: the host's delivery, then the receipt. The secret is a parameter, never stored. */
async function finishConnect(args: {
  adapter: AnyHostAdapter;
  proposalId: string;
  request: HostConnectRequest;
  preview: InboundSourceConnectPreview;
  verbs: HostVerbs;
  caller: HostCaller;
  sourceId: string;
  sourceUrl: string | null;
  secret: string;
  minted: "created" | "rotated";
}): Promise<InboundSourceConnectReceipt> {
  const {
    adapter,
    proposalId,
    request,
    preview,
    verbs,
    caller,
    sourceId,
    secret,
    minted,
  } = args;
  const { sourceUrl } = args;
  await stampProgress(proposalId, {
    sourceId,
    minted,
    ...adapter.initialProgress,
  });
  if (!sourceUrl) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `The source exists but the pod lost its public address (PUBLIC_URL) meanwhile; nothing was sent to ${adapter.label}. Set PUBLIC_URL, then approve again.`,
    });
  }

  const { extra } = cardFacts(preview);
  const delivered = await adapter.deliver({
    request,
    host: preview.host,
    extra,
    source: { name: preview.source.name, url: sourceUrl },
    workspaceName: preview.workspace.name,
    secret,
    call: hostCallFor(verbs, caller),
    stamp: (patch) => stampProgress(proposalId, patch),
    fail: (what, error, done) =>
      hostFailure(adapter, what, error, secret, done),
  });

  const receipt: InboundSourceConnectReceipt = {
    summary: "",
    source: {
      id: sourceId,
      name: preview.source.name,
      workspaceId: request.workspaceId,
      url: sourceUrl,
      minted,
      boundAutomations: preview.automations.length,
    },
    ...(delivered.receipt as { host: InboundSourceConnectReceipt["host"] }),
  };
  receipt.summary = `Done. Source "${preview.source.name}" in ${preview.workspace.name} (${minted === "created" ? "created" : "secret replaced"}), URL ${sourceUrl}, automations listening: ${preview.automations.length}. ${delivered.summary}`;
  return receipt;
}
