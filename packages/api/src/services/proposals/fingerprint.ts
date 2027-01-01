/**
 * Proposal fingerprint + cluster collapse — the PURE core behind
 * `proposals.groups`.
 *
 * ONE fingerprint per proposal = proposalType × targetType × a normalized
 * target-signature. Identical-shape PENDING proposals collapse to a single
 * cluster card (count + sample + sources), so the redesigned inbox can show
 * "12 proposals want to set `industry`" as one reviewable group instead of 12
 * rows.
 *
 * v1 groups STRUCTURALLY — the same change on the same target. The deeper
 * "shared cause" (e.g. all these updates set the SAME missing property) is a
 * later axis; see FINGERPRINT_CAUSE_EXTENSION below. The AI names that cause
 * later — not this code.
 *
 * PURE + DB-free by construction: the router resolves provenance labels (agent
 * display name / automationId) then hands rows here. Everything in this file is
 * unit-testable without a database.
 *
 * NOTE: this is intentional review-GROUPING, not a duplicate detector — the
 * strict, preventive de-dup mechanism is `dedup_hash` + the 0208 partial
 * unique index (`WHERE status='pending' AND agent_user_id IS NOT NULL`), which
 * runs at write time and is unaffected by anything in this file.
 */

import type { NeedsYouProposalClass } from "@synap-core/types/needs-you/rule";
import { decodeHtmlEntities } from "@synap-core/types/text";
import { heldWritesPackName } from "@synap-core/types/proposals/deferred-writes";
import { describeDevDeployProposal } from "@synap-core/types/proposals/dev-deploy";
import { describeVerbRunProposal } from "@synap-core/types/proposals/capability-run";
import { describeAppConnectProposal } from "@synap-core/types/proposals/intent";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import {
  buildRequestFromProposal,
  gateNameSays,
  type Proposal,
} from "@synap-core/types/proposals";
import type { PROPOSE_REASON } from "@synap/governance-policy";
import {
  capabilityRunVerbId,
  proposalClassFields,
  type ProposalClass,
} from "./proposal-class.js";
import {
  reviewPackageOfRow,
  type ReviewPackage,
} from "./review-package-of-row.js";
import { reviewPackageRank } from "@synap-core/types/proposals/review-package";

/**
 * The minimum a proposal row must expose to be fingerprinted. Mirrors the
 * `proposals` columns (proposalType / targetType / targetId / data) — no DB
 * dependency, so callers can pass a real row or a synthetic test row.
 */
export interface ProposalFingerprintInput {
  proposalType: string;
  targetType: string;
  targetId: string;
  /** The raw `proposals.data` JSONB payload (request envelope or flat entity). */
  data: unknown;
}

/** The three change classes that decide HOW the target-signature is derived. */
type ChangeClass = "create" | "delete" | "mutate";

/**
 * Classify a proposalType into a change class. Deliberately the same vocabulary
 * `runs`' `deriveChangeKind` reads (create/update/delete family + `.create` /
 * `.delete` suffixes), collapsed to a 3-way: anything that is not a create or a
 * delete (update / edit / merge / …) is a `mutate` of an existing target.
 */
function classifyChange(proposalType: string): ChangeClass {
  const t = proposalType.toLowerCase();
  if (t === "delete" || t.startsWith("delete") || t.endsWith(".delete")) {
    return "delete";
  }
  if (
    t === "create" ||
    t === "create_composite" ||
    // Structured graph imports create entities (import-orchestrator stamps
    // "import.graph"), so they cluster with the create signature.
    t === "import.graph" ||
    t === "capture.graph" || // unified import-door with source="import"
    t.startsWith("create") ||
    t.endsWith(".create")
  ) {
    return "create";
  }
  return "mutate";
}

/**
 * Normalize a free-text signature token: trim, lowercase, collapse internal
 * whitespace. So "Acme Corp", "acme corp", and " Acme  Corp " share a
 * fingerprint (repeated "create company Acme Corp" attempts cluster).
 */
export function normalizeSignatureToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The proposal `data` payload is either a request envelope `{ ..., data: {...} }`
 * or a flat entity record. Return the inner record to read title/name from —
 * the same unwrap `buildRequestFromProposal` performs.
 */
function extractPayload(data: unknown): Record<string, unknown> | undefined {
  if (!data || typeof data !== "object") return undefined;
  const raw = data as Record<string, unknown>;
  const nested = raw.data;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    return nested as Record<string, unknown>;
  }
  return raw;
}

function stringField(
  record: Record<string, unknown> | undefined,
  key: string
): string | undefined {
  const v = record?.[key];
  return typeof v === "string" && v.trim() ? v : undefined;
}

/**
 * EVERY key of a proposal's `data` that {@link extractProposalName} reads, so a
 * list read can project these instead of the whole payload (rule
 * read-performance, `proposal-data-whole`; the SQL projection is
 * `proposalNameDataSql`, `proposal-name-sql.ts`, built from these lists). A key
 * the name starts reading goes here, or the projection loses it.
 *
 *  - `envelope`: read off `data` itself: `targetName`, and the held-writes
 *    pack's own fields (`heldWritesPackName`: agent, day, the writes it holds).
 *  - `payload`: read off the payload (`extractPayload`: `data.data` when it is
 *    an object, else `data`), in priority order.
 */
export const PROPOSAL_NAME_DATA_KEYS = {
  envelope: [
    "targetName",
    "day",
    "agentUserId",
    "agentName",
    "deferredWrites",
  ] as const,
  payload: ["title", "name", "displayName", "label"] as const,
};

/**
 * Best-effort human name for a proposal's target, from its data payload. Same
 * priority `resolveTargetName` / `displayLabelFromRecord` use: an explicit
 * envelope `targetName`, then title / name / displayName / label on the payload.
 * Returns undefined when nothing usable is present. Reads only
 * {@link PROPOSAL_NAME_DATA_KEYS}.
 */
export function extractProposalName(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  // An agent's held-writes pack names itself from its own data (agent, day,
  // the writes it holds now): F6, the title door then leads it with "Writes
  // held for review:" instead of "Held writes Agent".
  const heldPack = heldWritesPackName(data);
  if (heldPack) return heldPack;
  const envelope = data as Record<string, unknown>;
  const payload = extractPayload(data);
  const named = gateNameSays(envelope, stringField(envelope, "targetName"));
  if (named) return named;
  for (const key of PROPOSAL_NAME_DATA_KEYS.payload) {
    const value = stringField(payload, key);
    if (value) return value;
  }
  return undefined;
}

// NUL separator: can never appear in a proposalType / targetType / normalized
// name, so distinct triples can never collide into one fingerprint.
const SEP = "\x00";

/**
 * The proposal's structural fingerprint: proposalType × targetType × a
 * normalized target-signature.
 *
 *  - create   → signature is the normalized proposed NAME (a create has no
 *               stable target entity yet — `targetId` is a fresh placeholder,
 *               unique per attempt — so id-grouping would never cluster
 *               "create company X" repeats). Falls back to the id when the
 *               payload carries no name.
 *  - mutate / delete / merge → signature is the target ENTITY id (the sharpest
 *               "same thing" key). Falls back to a normalized name only when no
 *               usable id is stamped.
 *
 * FINGERPRINT_CAUSE_EXTENSION (v2, NOT this task): to make clusters reflect a
 * SHARED CAUSE — e.g. "all these updates set the SAME missing property
 * `industry`" — extend the signature with a 4th axis derived from the change
 * payload (the sorted set of `data.properties` keys, or an AI-named cause
 * label) here, keyed into the string below. `collapseProposalsToClusters`
 * needs NO change — it groups on whatever this returns. Kept out of v1
 * deliberately: structural grouping is safe and needs no semantic model.
 */
/**
 * The proposal's ONE human sentence, read off the stored payload.
 *
 * It lives at `data.summary` — the top level of the request-shaped envelope
 * `createProposal` stores — NOT in a `proposals.summary` column (there is none).
 *
 * Read here rather than threaded in as a new `ClusterInputRow` field so the pack
 * row and the detail surface cannot drift: both take the same string off the
 * same key, and a caller cannot forget to select it.
 *
 * DELIBERATELY NOT used by {@link computeProposalFingerprint}: the fingerprint
 * keys on STRUCTURE, and folding a sentence into it would split a cluster the
 * moment its wording changed.
 */
export function extractProposalSummary(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const raw = (data as Record<string, unknown>).summary;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * An app's ask for one more thing (`app/connect` with `mode: "add"`, plan
 * 647ebfd4 option C): its card reads "Content Studio asks to read notes in
 * Content OS" (`describeAppConnectProposal`), or null for any other proposal.
 */
function appAddAskTitle(p: ProposalFingerprintInput): string | null {
  const ask = describeAppConnectProposal(p);
  return ask?.mode === "add" ? ask.title : null;
}

export function computeProposalFingerprint(
  p: ProposalFingerprintInput
): string {
  const cls = classifyChange(p.proposalType);

  // An app's asks share the app as their target, so two asks (Content OS,
  // then Brand) would fold into one row titled after the first. Each is its
  // own decision: its heading (the pairs it asks) is part of the signature.
  const addAsk = appAddAskTitle(p);
  if (addAsk) {
    return `${p.proposalType}${SEP}${p.targetType}${SEP}id:${p.targetId?.trim() ?? ""} ${normalizeSignatureToken(addAsk)}`;
  }

  // A deploy approval's target is its SESSION, so two asks of one session (a
  // push, then the deploy of the same commit; or two commits) would share the
  // session's id and fold into one row titled after whichever came first.
  // Each is its own decision: its heading (step, commit, branch, repo) is
  // part of the signature.
  const deploy = describeDevDeployProposal(p);
  if (deploy) {
    return `${p.proposalType}${SEP}${p.targetType}${SEP}id:${p.targetId?.trim() ?? ""} ${normalizeSignatureToken(deploy.title)}`;
  }
  // A ship verb's runs share the verb's skill as their target, so two merges
  // (two PRs, or one PR at two heads) would fold into one row titled after
  // the first. Its heading names the act, so it is part of the signature.
  const verbRun = describeVerbRunProposal(p);
  if (verbRun) {
    return `${p.proposalType}${SEP}${p.targetType}${SEP}id:${p.targetId?.trim() ?? ""} ${normalizeSignatureToken(verbRun.title)}`;
  }

  let signature: string;
  if (cls === "create") {
    const name = extractProposalName(p.data);
    signature = name
      ? `name:${normalizeSignatureToken(name)}`
      : `id:${p.targetId}`;
  } else {
    const id = p.targetId?.trim();
    if (id) {
      signature = `id:${id}`;
    } else {
      const name = extractProposalName(p.data);
      signature = name ? `name:${normalizeSignatureToken(name)}` : "id:";
    }
  }

  return `${p.proposalType}${SEP}${p.targetType}${SEP}${signature}`;
}

// ── Cluster collapse (pure) ──────────────────────────────────────────────────

/**
 * A row fed to the collapse. Extends the fingerprint input with the display /
 * provenance fields the router has already resolved (agent display name from
 * `users`, automationId from the step-run chain) so this stays DB-free.
 */
export interface ClusterInputRow extends ProposalFingerprintInput {
  id: string;
  createdAt: Date;
  workspaceId: string | null;
  /** Resolved agent display name (proposals.agentUserId → users). */
  agentLabel?: string | null;
  /** Raw proposals.agentUserId — carried alongside agentLabel so a source can
   *  deep-link to the agent dossier without a second lookup. */
  agentUserId?: string | null;
  sessionId?: string | null;
  /** Resolved automationId (proposals.stepRunId → step_run → run). */
  automationId?: string | null;
  /**
   * `proposals.governance_reason` — the PROPOSE_REASON the pure engine stamped.
   * Carried because it is NOT type-determined: rungs 2 (ADMIN), 2.5
   * (DESTRUCTIVE), 2.55 (UNTRUSTED_ORIGIN) and SCOPE_IDENTITY_CHANGE escalate
   * on the WRITE's circumstances, not on its `proposalType`/`targetType`. So a
   * floor-escalated proposal fingerprints IDENTICALLY to a routine one, and
   * without this the cluster card cannot tell a reviewer that one of its 411
   * members only reached review because its instruction came from an untrusted
   * channel.
   */
  governanceReason?: string | null;
  /**
   * In Review later (`reviewLaterProposalWhere`, selected by the groups
   * query): untouched durable work out of the headline count. Members SPLIT on
   * it, so a cluster is wholly fresh or wholly Review later and its count is
   * one or the other, never a mix.
   */
  reviewLater?: boolean;
  /**
   * THE needs-you rule's class for this pending member
   * (`classifyPendingProposal`, decision E), when the groups read classified
   * it. Members SPLIT on it like `reviewLater`, so a cluster has one class.
   */
  needsYouClass?: NeedsYouProposalClass | null;
  /**
   * The pod's review projection the title reader reads (`proposalHeading`): a
   * capture's `graph` (`proposalTitleReview`), resolved by the router like
   * `agentLabel`. Title only: the fingerprint never reads it, so grouping
   * cannot move with it. Absent ⇒ the readings the payload alone carries.
   */
  review?: unknown;
  /**
   * The target's name and own kind as the pod resolved them for the viewer
   * (`readClusterTargets`): an update, a run or a skill edit stores no name in
   * its payload, so without these the row read "Update" / "Run Process" /
   * "Update Tool". Title only: the fingerprint never reads them.
   */
  resolvedTarget?: {
    name: string | null;
    kind: string | null;
    /** The pod's label per property key (`propertyDefs`), for a property-only update. */
    propertyLabels?: Record<string, string>;
  } | null;
}

/** What the title reader takes beyond the fingerprint's own columns. */
type TitleReadingRow = ProposalFingerprintInput &
  Partial<Pick<ClusterInputRow, "agentLabel" | "review" | "resolvedTarget">>;

/**
 * Reasons whose entire purpose is to force a HUMAN to look at that specific
 * write. A member carrying one of these must never be summarised away inside a
 * group — the floors exist to buy per-item attention, and folding them into a
 * count is the one operation that spends it.
 *
 * `DAILY_WRITE_CEILING` is deliberately NOT here: it means "this agent is
 * noisy", which is precisely what grouping is for. It is a volume signal, not a
 * danger signal.
 */
const ATTENTION_FLOOR_KEYS = [
  "ADMIN",
  "DESTRUCTIVE_HARD_FLOOR",
  // A send outside, a payment, a publish or a delete for good (act types).
  "IRREVERSIBLE_ACT",
  "AGENT_OWNED_DESTRUCTIVE",
  "SCOPE_IDENTITY_CHANGE",
  // Filing a record into a space: exposes it to that space's members.
  "HOME_SPACE_CHANGE",
  // Filing records into a project: exposes them to its members.
  "PROJECT_FILING",
  // A person's automation an AI's change set off: each one is looked at.
  "AGENT_SET_OFF_AUTOMATION",
  // An agent withdrawing a step that waits on the person.
  "WITHDRAWS_PERSONS_ASK",
  // A write in a session that asks first: each one is looked at.
  "SESSION_ASKS_FIRST",
  // An agent releasing a blocker it did not set (a person's or a PR's wait).
  "RELEASES_BLOCKER_NOT_ITS_OWN",
  // An agent rewriting a document's whole body.
  "WHOLE_REWRITE",
  // An agent changing the scripts or event handlers of an HTML page.
  "PAGE_CODE_CHANGE",
  // An agent changing what an approved skill or rule says, runs or reaches.
  "APPROVED_SKILL_EDIT",
  // An agent rewriting the criteria its own work is graded against.
  "CRITERIA_CHANGE",
  // A possible twin of a record or a pending proposal: a person decides.
  "POSSIBLE_DUPLICATE",
  "UNTRUSTED_ORIGIN",
  "POD_ADMIN_SCHEMA_CHANGE",
  // D6: an agent defining a kind/role — the whole point is that a person looks.
  "AGENT_SCHEMA_DEFINITION",
  // D1/D2: an agent creating a workspace, cell, playbook or automation.
  "AGENT_STRUCTURE_WRITE",
  // `satisfies` ties this list to the engine's own key set: renaming or
  // removing a PROPOSE_REASON key is a compile error here, not a silent
  // floor that stops matching. The Set stays string-typed because the
  // stored `governance_reason` column is a plain string.
] as const satisfies readonly (keyof typeof PROPOSE_REASON)[];

export const ATTENTION_FLOOR_REASONS: ReadonlySet<string> = new Set(
  ATTENTION_FLOOR_KEYS
);

/** One distinct origin behind a cluster's proposals. */
export interface ProposalClusterSource {
  agentLabel?: string;
  /** Stable agent id, carried alongside agentLabel for deep-linking (e.g. the
   *  agent dossier) — optional so existing callers that never populated it on
   *  `ClusterInputRow` keep compiling unchanged. */
  agentUserId?: string;
  sessionId?: string;
  automationId?: string;
}

/** The one agent behind a whole cluster (`ProposalCluster.agent`). */
export interface ProposalClusterAgent {
  /** `proposals.agentUserId` — the agent's page door. */
  id: string;
  /** Its display name (`actorDisplayName`); null when the router resolved none. */
  label: string | null;
}

/** One collapsed cluster card. */
export interface ProposalCluster {
  fingerprint: string;
  proposalType: string;
  targetType: string;
  /** Human label for the shared target (name, else `<type> · <shortId>`). */
  targetLabel: string;
  /** The target's own kind when the pod resolved it (a profile slug, "rule"): the title's noun. */
  targetKind?: string;
  /**
   * `targetLabel` IS the whole heading (a deploy approval's, a ship verb's):
   * the row shows it as its title, with no action or kind around it.
   */
  labelIsHeading?: true;
  /**
   * Decision CLASS of the cluster — derived from the fingerprint's own
   * (proposalType, targetType), which every member shares BY CONSTRUCTION:
   * both columns are fingerprint inputs, so a cluster can never mix classes.
   */
  class: ProposalClass;
  /** Hours this class stays answerable; `null` when it never expires. */
  lifetimeHours: number | null;
  /**
   * Every member is in Review later (see `ClusterInputRow.reviewLater`): the
   * cluster is out of the needs-you headline and drawn in its own fold.
   */
  reviewLater: boolean;
  /** Every member's needs-you class (see `ClusterInputRow.needsYouClass`). */
  needsYouClass?: NeedsYouProposalClass;
  count: number;
  /** Up to `sampleCap` member proposal ids (newest-first as fed). */
  sampleProposalIds: string[];
  /** Distinct origins that produced the cluster's proposals. */
  sources: ProposalClusterSource[];
  latestAt: Date;
  /** Distinct workspaces the cluster's proposals span. */
  workspaceIds: string[];
  /**
   * The ONE session every member was filed under — `null` when any member was
   * filed under none, or members span several. A needs-you page folds a
   * one-session cluster into that session's row (`signalFromCluster`); a
   * cluster spanning sessions stays its own row. Unlike `sources` (deduped
   * provenance tuples, where a member with no provenance leaves no trace),
   * this is decided over EVERY member.
   */
  sessionId: string | null;
  /**
   * The ONE agent that filed EVERY member — `null` when any member was filed
   * by no agent (a person, a system write) or members came from several.
   * Decided over every member, like `sessionId` — never read off `sources`,
   * where a member with no provenance leaves no trace. A needs-you row's
   * "from X" (`signalFromCluster`).
   */
  agent: ProposalClusterAgent | null;
  /**
   * The REVIEW PACKAGE the cluster files under — the decision it asks
   * (`reviewPackageOfRow`, founder B-1). Decided over EVERY member and the
   * highest-stakes one wins: members share proposalType × targetType, but a
   * create's kind, a held-writes pack's writes or a person author can lift one
   * member into a higher package, and the cluster is never filed below it.
   */
  package: ReviewPackage;
  /**
   * Member count per `governance_reason`, so a card can render its composition
   * ("152 routine · 2 destructive · 1 untrusted origin") instead of a bare
   * total. Terraform's plan rollup is the precedent: never "N changes", always
   * N-to-add / N-to-change / N-to-destroy BEFORE the verb.
   */
  reasonCounts: Record<string, number>;
  /**
   * How many members carry an {@link ATTENTION_FLOOR_REASONS} reason. NON-ZERO
   * MEANS THE GROUP IS NOT SAFE TO APPROVE AS A UNIT — those members were
   * escalated precisely so a human would look at each one. Callers must carve
   * them out, never sweep them in.
   */
  attentionFloorCount: number;
}

const DEFAULT_SAMPLE_CAP = 20;

/**
 * The target label for a cluster: proposed name, else the proposal's own
 * SUMMARY, else none (`""` — the title's head already names the kind).
 *
 * The last arm is a machine token beside eight hex characters of a UUID — and
 * for a payload with no id at all, that UUID is one `createProposal` MINTED
 * (`permission-check.ts`, `data.documentId || data.entityId || data.id ||
 * randomUUID()`), so the pack row showed a reviewer a random number that
 * identifies nothing. `profile/renderer.set` read `Set Profile "profile ·
 * 26f94b78"` while the SAME proposal's detail read "Set Task" — two surfaces,
 * two names, one write.
 *
 * The summary sits BELOW the proposed name deliberately: for a create, the
 * object's own name ("Acme Corp") is the sharper label, and the summary is the
 * sentence that already contains it.
 */
export function resolveTargetLabel(
  row: TitleReadingRow,
  /** The card is ONE request (a grouped card must not name one request's properties). */
  sole = true
): string {
  const heading = headingOf(row, sole);
  if (heading) return heading;
  // Decoded here, not in `extractProposalName`/`extractProposalSummary`:
  // those two also feed `computeProposalFingerprint`'s signature, and
  // decoding there would change fingerprint grouping for already-clustered
  // rows. This is presentation only — an agent's XML-escaped `&amp;` in a
  // stored title/summary must not reach the Needs-you row label raw.
  const name = extractProposalName(row.data);
  if (name) return decodeHtmlEntities(name);
  // The target as the pod resolved it: an update, a run or a skill edit stores
  // no name of its own. Only after the stored/payload name, so a rename request
  // shows the name it asks for, never the old one.
  if (row.resolvedTarget?.name) return row.resolvedTarget.name;
  const summary = extractProposalSummary(row.data);
  if (summary) return decodeHtmlEntities(summary);
  // No name and no summary: NO label. The row title already names the kind
  // (`buildObjectActionTitle` → "Run Template"); a `<type> · <shortId>` label
  // put a random id in quotes as if it were a name — `Run Template "playbook
  // · 368aae92"` (dogfood-2 #10). An empty label omits the quotes.
  return "";
}

/**
 * A proposal whose heading is its whole title: the request's title as the ONE
 * title reader says it (`proposalHeading`, `@synap-core/types/proposals/
 * readings`), whenever its type has a reading of its own — a deploy approval
 * ("Push a524c103 to main in …"), a ship verb ("Merge app-bases#12 into main
 * at a524c103"), an app's ask, an agent's held writes, a capture ("Save 3
 * decisions", from the router's `review`). The SAME call the pod's display
 * door makes (`proposalDisplaySummary`), so the needs-you row, the request's
 * page and the MCP reply say one thing. `signalFromCluster` shows it as the
 * row's title, as is; a type with no reading (null) keeps the generic
 * verb + kind + label.
 *
 * Display only: `computeProposalFingerprint` never calls it.
 */
function headingOf(row: TitleReadingRow, sole = true): string | null {
  // The request as the display door rebuilds it (payload, stored summary,
  // stored target name): the ONE unwrap, so both doors feed the reader alike.
  const request = buildRequestFromProposal(row as unknown as Proposal);
  const read = proposalHeading(
    {
      targetType: row.targetType,
      targetId: row.targetId,
      // The row's own name wins (a rename asks for the NEW one); the pod's
      // resolved name only when the row names nothing.
      targetName:
        request.targetName ??
        (extractProposalName(row.data) ? null : row.resolvedTarget?.name) ??
        null,
      targetProfileSlug: row.resolvedTarget?.kind ?? null,
      propertyLabels: sole ? row.resolvedTarget?.propertyLabels : undefined,
      proposalType: row.proposalType,
      agentActorName: row.agentLabel ?? null,
      review: row.review,
      data: row.data,
      request: { data: request.data, summary: request.summary ?? null },
    },
    request.data
  );
  // A card grouping several requests never names one request's fields.
  if (read.generic || (!sole && read.setsProperties)) return null;
  return read.heading;
}

interface ClusterAccumulator {
  fingerprint: string;
  proposalType: string;
  targetType: string;
  /** A capability run's verb — one per cluster (runs cluster on the verb's skill id). */
  runVerbId: string | null;
  reviewLater: boolean;
  needsYouClass: NeedsYouProposalClass | null;
  /** The first member: the label is read from it once the count is known. */
  firstRow: ClusterInputRow;
  count: number;
  sampleProposalIds: string[];
  sourceKeys: Set<string>;
  sources: ProposalClusterSource[];
  latestAt: Date;
  workspaceIds: Set<string>;
  /** Every member's session (`null` for none) — one entry ⇒ one session. */
  sessionIds: Set<string | null>;
  /** Every member's agent (`null` for none) — one entry ⇒ one agent. */
  agentIds: Set<string | null>;
  /** The display name of an agent seen on a member (only read when one agent). */
  agentLabel: string | null;
  reasonCounts: Record<string, number>;
  attentionFloorCount: number;
  /** The highest-stakes member's review package so far. */
  package: ReviewPackage;
}

/** The single agent every member of a cluster was filed by, or `null`. */
function oneAgentOf(acc: ClusterAccumulator): ProposalClusterAgent | null {
  if (acc.agentIds.size !== 1) return null;
  const [only] = acc.agentIds;
  return only ? { id: only, label: acc.agentLabel } : null;
}

/** The single session a cluster's members share, or `null`. */
function oneSessionOf(ids: ReadonlySet<string | null>): string | null {
  if (ids.size !== 1) return null;
  const [only] = ids;
  return only ?? null;
}

/**
 * Collapse proposal rows into fingerprint clusters. Pure: identical-shape rows
 * share a fingerprint and fold into one cluster; rows differing in proposalType,
 * targetType, or target-signature land in different clusters. Clusters are
 * returned newest-active first (max `createdAt`), mirroring `runs.groups`.
 */
export function collapseProposalsToClusters(
  rows: ClusterInputRow[],
  opts?: {
    sampleCap?: number;
    /**
     * Cluster per (fingerprint, SESSION) instead of per fingerprint. The
     * needs-you page passes it: everything a session owes the person sits in
     * that session's block, so an identical-shape proposal filed in two
     * sessions is two asks — one in each session's block — never one
     * free-floating row beside two session cards that each leave it out
     * (the cross-session duplicate, lens grammar 2026-10-04). Every part then
     * carries its one `sessionId` (or `null` for the members filed under
     * none). The governance queue does not pass it: there, one decision over
     * every identical write is the point.
     */
    splitBySession?: boolean;
  }
): ProposalCluster[] {
  const sampleCap = opts?.sampleCap ?? DEFAULT_SAMPLE_CAP;
  const byFingerprint = new Map<string, ClusterAccumulator>();

  for (const row of rows) {
    const fingerprint = computeProposalFingerprint(row);
    const reviewLater = row.reviewLater === true;
    const needsYouClass = row.needsYouClass ?? null;
    const key =
      (opts?.splitBySession
        ? `${fingerprint}${SEP}${row.sessionId ?? ""}`
        : fingerprint) +
      (reviewLater ? `${SEP}review-later` : "") +
      (needsYouClass ? `${SEP}${needsYouClass}` : "");
    let acc = byFingerprint.get(key);
    if (!acc) {
      acc = {
        fingerprint,
        proposalType: row.proposalType,
        targetType: row.targetType,
        runVerbId: capabilityRunVerbId(row.data),
        reviewLater,
        needsYouClass,
        firstRow: row,
        count: 0,
        sampleProposalIds: [],
        sourceKeys: new Set<string>(),
        sources: [],
        latestAt: row.createdAt,
        workspaceIds: new Set<string>(),
        sessionIds: new Set<string | null>(),
        agentIds: new Set<string | null>(),
        agentLabel: null,
        reasonCounts: {},
        attentionFloorCount: 0,
        package: reviewPackageOfRow(row),
      };
      byFingerprint.set(key, acc);
    } else {
      const pkg = reviewPackageOfRow(row);
      if (reviewPackageRank(pkg) < reviewPackageRank(acc.package))
        acc.package = pkg;
    }

    acc.count += 1;
    if (acc.sampleProposalIds.length < sampleCap) {
      acc.sampleProposalIds.push(row.id);
    }
    if (row.createdAt.getTime() > acc.latestAt.getTime()) {
      acc.latestAt = row.createdAt;
    }
    if (row.workspaceId) acc.workspaceIds.add(row.workspaceId);
    acc.sessionIds.add(row.sessionId ?? null);
    acc.agentIds.add(row.agentUserId ?? null);
    if (row.agentUserId && row.agentLabel && !acc.agentLabel)
      acc.agentLabel = row.agentLabel;

    // Composition. An absent reason is counted under "unspecified" rather than
    // dropped — a member whose escalation cause is unknown must still show up
    // in the rollup, or the counts silently stop summing to `count`.
    const reason = row.governanceReason?.trim() || "unspecified";
    acc.reasonCounts[reason] = (acc.reasonCounts[reason] ?? 0) + 1;
    if (ATTENTION_FLOOR_REASONS.has(reason)) acc.attentionFloorCount += 1;

    // A source tuple only when at least one provenance dimension is present —
    // deduped across the cluster so N proposals from one session count once.
    const source: ProposalClusterSource = {};
    if (row.agentLabel) source.agentLabel = row.agentLabel;
    if (row.agentUserId) source.agentUserId = row.agentUserId;
    if (row.sessionId) source.sessionId = row.sessionId;
    if (row.automationId) source.automationId = row.automationId;
    if (source.agentLabel || source.sessionId || source.automationId) {
      // Keyed on agentUserId (not just the display label) so two distinct
      // agents that happen to share a display name never dedupe into one
      // source — mirrors the scorecard's rationale for keying on the stable id.
      const key = `${source.agentUserId ?? source.agentLabel ?? ""}${SEP}${
        source.sessionId ?? ""
      }${SEP}${source.automationId ?? ""}`;
      if (!acc.sourceKeys.has(key)) {
        acc.sourceKeys.add(key);
        acc.sources.push(source);
      }
    }
  }

  const clusters = [...byFingerprint.values()].map((acc) => ({
    fingerprint: acc.fingerprint,
    proposalType: acc.proposalType,
    targetType: acc.targetType,
    // `sole`: only a one-request card names that request's properties.
    targetLabel: resolveTargetLabel(acc.firstRow, acc.count === 1),
    ...(acc.firstRow.resolvedTarget?.kind
      ? { targetKind: acc.firstRow.resolvedTarget.kind }
      : {}),
    ...(headingOf(acc.firstRow, acc.count === 1) !== null
      ? { labelIsHeading: true as const }
      : {}),
    ...proposalClassFields(acc.proposalType, acc.targetType, acc.runVerbId),
    reviewLater: acc.reviewLater,
    ...(acc.needsYouClass ? { needsYouClass: acc.needsYouClass } : {}),
    count: acc.count,
    sampleProposalIds: acc.sampleProposalIds,
    sources: acc.sources,
    latestAt: acc.latestAt,
    workspaceIds: [...acc.workspaceIds],
    sessionId: oneSessionOf(acc.sessionIds),
    agent: oneAgentOf(acc),
    reasonCounts: acc.reasonCounts,
    attentionFloorCount: acc.attentionFloorCount,
    package: acc.package,
  }));
  clusters.sort((a, b) => b.latestAt.getTime() - a.latestAt.getTime());
  return clusters;
}
