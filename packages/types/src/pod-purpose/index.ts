/**
 * What a pod is FOR (R4, founder 17 Dec 2026: "AI onboarding by pod purpose",
 * pod document 41726945): `personal` (the person's hub for everything) or
 * `team` (the pod of one company or project, used only for its work). A
 * managed client pod is a `team` pod that also carries `managedBy`, never a
 * third kind.
 *
 * `podScopeText` is the ONE source of the words every connected AI reads
 * about it. Nothing copies them by hand:
 *  - `line` leads the MCP `instructions` (it replaces the reflexes' first
 *    sentence, `routers/mcp/index.ts` `composeInstructions`), so it sits in
 *    the first characters every client keeps (OpenAI: "the first 512");
 *  - `block` is orient's `startHere.pod` and the hub read `GET /pod/purpose`
 *    (the IS and the CLI read it there).
 *
 * The text only steers. The boundary that matters on a team pod (no
 * personal facts land unreviewed) is a server rule as well: a team pod's
 * `user_observation` never auto-applies (`services/pod-purpose`).
 */

export const POD_PURPOSE_KINDS = ["personal", "team"] as const;
export type PodPurposeKind = (typeof POD_PURPOSE_KINDS)[number];

/** Where the purpose was set: pod admin's Settings, or the onboarding start. */
export const POD_PURPOSE_SOURCES = ["admin", "onboarding"] as const;
export type PodPurposeSource = (typeof POD_PURPOSE_SOURCES)[number];

/** The stored setting, `pod_settings.settings.purpose`. */
export interface PodPurpose {
  kind: PodPurposeKind;
  /**
   * Who the pod serves. Team: the company or project (required to say what
   * work belongs here). Personal: the person's name, optional.
   */
  subject?: { name: string };
  /** User id of the pod admin who set it. */
  setBy: string;
  /** ISO time it was set. */
  setAt: string;
  source: PodPurposeSource;
}

/** The longest subject name kept; a longer one is cut at a word. */
export const POD_PURPOSE_SUBJECT_MAX = 80;

/**
 * The ceiling of `line`, in bytes. It leads the instructions with the
 * "Tool names below are stems" sentence after it; both must sit well inside
 * the first 512 characters (R4 addendum).
 */
export const POD_SCOPE_LINE_MAX_BYTES = 320;

/**
 * The first sentence of the reflexes (`skills/synap/reflexes.md`) and the
 * line of a pod whose purpose is not set: today's words, so an unset pod and
 * every static copy (the Control Plane's, the manifest's) read as before.
 */
export const POD_SCOPE_UNSET_LINE = "The user's Synap pod: source of truth.";

/**
 * A subject name as it may appear in an AI's instructions: one line, no
 * markdown code marks, at most {@link POD_PURPOSE_SUBJECT_MAX} characters.
 * `null` when nothing is left.
 */
export function cleanPodSubjectName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const flat = raw
    .replace(/[`*_<>[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return null;
  if (flat.length <= POD_PURPOSE_SUBJECT_MAX) return flat;
  const cut = flat.slice(0, POD_PURPOSE_SUBJECT_MAX);
  const space = cut.lastIndexOf(" ");
  return (space > 20 ? cut.slice(0, space) : cut).trim();
}

/** A stored value read defensively: anything malformed reads as unset. */
export function readPodPurpose(raw: unknown): PodPurpose | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (!POD_PURPOSE_KINDS.includes(p.kind as PodPurposeKind)) return null;
  const name = cleanPodSubjectName(
    (p.subject as { name?: unknown } | undefined)?.name
  );
  return {
    kind: p.kind as PodPurposeKind,
    ...(name ? { subject: { name } } : {}),
    setBy: typeof p.setBy === "string" ? p.setBy : "",
    setAt: typeof p.setAt === "string" ? p.setAt : "",
    source: POD_PURPOSE_SOURCES.includes(p.source as PodPurposeSource)
      ? (p.source as PodPurposeSource)
      : "admin",
  };
}

export interface PodScopeText {
  kind: PodPurposeKind | "unset";
  /** Who it serves, cleaned; null when not named. */
  subject: string | null;
  /** The first line of the MCP instructions. */
  line: string;
  /** What goes here, what stays out, memory, skills, sessions: one rule each. */
  block: string[];
}

/** The words every door gives a connected AI about this pod. Pure. */
export function podScopeText(
  purpose: Pick<PodPurpose, "kind" | "subject"> | null | undefined
): PodScopeText {
  const subject = cleanPodSubjectName(purpose?.subject?.name);
  if (purpose?.kind === "team") {
    const who = subject ?? "this team";
    return {
      kind: "team",
      subject,
      line: `This is the ${who} team pod: use it only for this team's work, and keep everything else out of it.`,
      block: [
        `What goes here: work on ${who} and its projects only.`,
        "What stays out: the person's private life, other clients and other companies.",
        "Memory: only work-relevant observations about a member (how they like reviews), never their private life; each one is filed for review. The person's own facts belong in their personal pod, else nowhere.",
        "Skills and tools: filed for the team; installing a space pack keeps its approval.",
        "Sessions: work on this team opens its sessions here. Never copy content in from another pod or out to one unless the person asks; link instead.",
      ],
    };
  }
  if (purpose?.kind === "personal") {
    const whose = subject ? `${subject}'s` : "the person's";
    return {
      kind: "personal",
      subject,
      line: `This is ${whose} personal Synap pod: their hub for everything you do with them (store, recall, skills, tools).`,
      block: [
        "What goes here: everything of the person's: notes, decisions, skills, playbooks, tools and sessions.",
        "What stays out: nothing. Work done for a company that has its own team pod stays there; keep a link to it here, never a copy.",
        "Memory: remember what the person tells you about themselves (`remember_fact`).",
        "Skills and tools: author and install them here.",
      ],
    };
  }
  return {
    kind: "unset",
    subject: null,
    line: POD_SCOPE_UNSET_LINE,
    block: [
      "This pod's purpose is not set yet (personal, or a team pod for one company): use it as the person's pod, as before.",
      "A pod admin sets it in pod admin, Settings. If you work with a pod admin, you may ask them once which it is; never ask again.",
    ],
  };
}

/**
 * The purpose an admin is OFFERED when none is set, from facts the pod
 * holds: a pod handed over by an operator (`managedBy`) serves a client, a
 * team; any other pod is offered as personal. Shown as a suggestion, never
 * applied on its own.
 */
export function suggestPodPurposeKind(facts: {
  managed: boolean;
}): PodPurposeKind {
  return facts.managed ? "team" : "personal";
}
