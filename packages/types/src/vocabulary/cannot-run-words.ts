/**
 * WHY an agent's run cannot start (or cannot get what it needs): ONE
 * vocabulary. Before it, the reasons lived in two lists that drifted: the
 * pod's `GithubPassRefusalCode` and the CLI's `PERSON_LIFTS` / `CP_LIFTS`.
 * Each entry says what the code is, whether it HOLDS until something changes
 * or is TRANSIENT, the sentence a person reads (English and French) and the
 * DOOR that clears it (a stable key a surface maps to its own route, never a
 * URL).
 *
 * - `held`: a person or an operator lifts it; the run stays blocked until that
 *   thing changes, and the pod may store it as a blocking state.
 * - `transient`: the network, a rate limit, a 5xx with no code, a run that
 *   ended meanwhile. It is asked again; it is NEVER stored as a blocking state.
 *
 * GITHUB_MINT_REFUSED is transient on its own; when it carries a `cpCode`, the
 * cpCode's entry decides held vs transient (read the cpCode first).
 *
 * The GitHub codes keep their names: they say what GitHub's adapter refused,
 * and runs and installed workers hold them.
 *
 * DEPENDENCY-FREE LEAF, on purpose: the pod, the CLI and pod admin read it.
 */

/** Where a code is raised. */
export type CannotRunSource = "pod" | "control-plane" | "cli";

export type CannotRunKind = "held" | "transient";

/** The doors that clear a held reason (keys, not URLs). */
export const CANNOT_RUN_DOORS = [
  "pod-admin:settings/review#github-push",
  "pod-admin:code-host/connect",
  "pod-admin:settings/control-plane",
  "pod-admin:settings/updates",
  "cp:mint-enabled",
  "session:hand-off",
] as const;

export type CannotRunDoor = (typeof CANNOT_RUN_DOORS)[number];

interface CannotRunDefinition {
  readonly source: CannotRunSource;
  readonly kind: CannotRunKind;
  /** The door that clears it; null for a transient reason (nothing to do but wait). */
  readonly door: CannotRunDoor | null;
  readonly en: string;
  readonly fr: string;
}

/** Defined once; `satisfies` keeps the literal code keys for the types below. */
export const CANNOT_RUN_REASONS = {
  // ── The pod's GitHub pass (services/github/github-pass.ts) ──────────────
  GITHUB_PUSH_NOT_GRANTED: {
    source: "pod",
    kind: "held",
    door: "pod-admin:settings/review#github-push",
    en: "Allow agents to push to your GitHub repositories, in pod admin.",
    fr: "Autorisez les agents à pousser sur vos dépôts GitHub, dans l’administration du pod.",
  },
  GITHUB_REPOS_NOT_GRANTED: {
    source: "pod",
    kind: "held",
    door: "pod-admin:settings/review#github-push",
    en: "Name the repositories agents may push to, in pod admin.",
    fr: "Nommez les dépôts sur lesquels les agents peuvent pousser, dans l’administration du pod.",
  },
  GITHUB_REPOS_ONE_OWNER: {
    source: "pod",
    kind: "held",
    door: "pod-admin:settings/review#github-push",
    en: "Keep the repositories agents may push to under one GitHub owner, in pod admin.",
    fr: "Gardez les dépôts sur lesquels les agents peuvent pousser sous un seul propriétaire GitHub, dans l’administration du pod.",
  },
  GITHUB_PASS_RATE_LIMITED: {
    source: "pod",
    kind: "transient",
    door: null,
    en: "This run asked for too many GitHub passes; it will be asked again shortly.",
    fr: "Ce travail a demandé trop de passes GitHub ; il sera redemandé dans un instant.",
  },
  RUN_SUPERSEDED: {
    source: "pod",
    kind: "transient",
    door: null,
    en: "A newer run replaced this one.",
    fr: "Un travail plus récent a remplacé celui-ci.",
  },
  RUN_NOT_CLAIMED: {
    source: "pod",
    kind: "transient",
    door: null,
    en: "This run is not claimed yet.",
    fr: "Ce travail n’est pas encore pris en charge.",
  },
  RUN_NOT_LIVE: {
    source: "pod",
    kind: "transient",
    door: null,
    en: "This run is no longer live.",
    fr: "Ce travail n’est plus en cours.",
  },
  SESSION_NOT_YOURS: {
    source: "pod",
    kind: "transient",
    door: null,
    en: "This session belongs to another agent.",
    fr: "Cette session appartient à un autre agent.",
  },
  GITHUB_POD_NOT_ENROLLED: {
    source: "pod",
    kind: "held",
    door: "pod-admin:settings/control-plane",
    en: "Enrol this pod with its Control Plane, which mints the GitHub tokens.",
    fr: "Inscrivez ce pod auprès de son Control Plane, qui émet les jetons GitHub.",
  },
  GITHUB_NO_CONTROL_PLANE: {
    source: "pod",
    kind: "held",
    door: "pod-admin:settings/control-plane",
    en: "Connect this pod to a Control Plane, which mints the GitHub tokens.",
    fr: "Connectez ce pod à un Control Plane, qui émet les jetons GitHub.",
  },
  // A 5xx or an answer with no code of its own: asked again, never stored.
  GITHUB_MINT_REFUSED: {
    source: "pod",
    kind: "transient",
    door: null,
    en: "The Control Plane did not hand out a GitHub token; it will be asked again.",
    fr: "Le Control Plane n’a pas délivré de jeton GitHub ; il sera redemandé.",
  },
  GITHUB_MINT_FAILED: {
    source: "pod",
    kind: "transient",
    door: null,
    en: "The Control Plane could not be reached for a GitHub token; it will be asked again.",
    fr: "Le Control Plane est injoignable pour un jeton GitHub ; il sera redemandé.",
  },
  // ── The Control Plane's own codes (the `cpCode` of GITHUB_MINT_REFUSED) ──
  GITHUB_MINT_DISABLED: {
    source: "control-plane",
    kind: "held",
    door: "cp:mint-enabled",
    en: "Switch GitHub token minting on, on the Control Plane.",
    fr: "Activez l’émission des jetons GitHub, sur le Control Plane.",
  },
  CODE_HOST_NOT_CONNECTED: {
    source: "control-plane",
    kind: "held",
    door: "pod-admin:code-host/connect",
    en: "Connect your code host, so agents can push for you.",
    fr: "Connectez votre hébergeur de code, pour que les agents puissent pousser à votre place.",
  },
  // control-plane-api#104: the code host is connected, its ownership is not
  // proven yet (the person verifies it where they connect it).
  CODE_HOST_NOT_VERIFIED: {
    source: "control-plane",
    kind: "held",
    door: "pod-admin:code-host/connect",
    en: "Confirm that the code host you connected is yours, so agents can push for you.",
    fr: "Confirmez que l’hébergeur de code connecté est bien le vôtre, pour que les agents puissent pousser à votre place.",
  },
  // control-plane-api#104: the check of who owns the code host could not run
  // (the code host did not answer): asked again, never stored.
  CODE_HOST_VERIFY_UNAVAILABLE: {
    source: "control-plane",
    kind: "transient",
    door: null,
    en: "Your code host could not be checked just now; it will be asked again.",
    fr: "Votre hébergeur de code n’a pas pu être vérifié pour l’instant ; il sera redemandé.",
  },
  // ── The CLI's own code ───────────────────────────────────────────────────
  GITHUB_PASS_UNSUPPORTED: {
    source: "cli",
    kind: "held",
    door: "pod-admin:settings/updates",
    en: "Update the pod: it does not hand agents GitHub passes yet.",
    fr: "Mettez le pod à jour : il ne remet pas encore de passes GitHub aux agents.",
  },
  WORKER_PROTOCOL_NOT_TAKEN: {
    source: "cli",
    kind: "held",
    door: "session:hand-off",
    en: "This agent’s worker does not take this kind of work. Hand it to another agent.",
    fr: "Le programme de cet agent ne prend pas ce genre de travail. Confiez-le à un autre agent.",
  },
} as const satisfies Record<string, CannotRunDefinition>;

export type CannotRunCode = keyof typeof CANNOT_RUN_REASONS;

/** The codes the pod's GitHub pass raises itself: `GithubPassError.code` is typed from this. */
export type PodCannotRunCode = {
  [C in CannotRunCode]: (typeof CANNOT_RUN_REASONS)[C]["source"] extends "pod"
    ? C
    : never;
}[CannotRunCode];

export const CANNOT_RUN_CODES = Object.keys(
  CANNOT_RUN_REASONS
) as CannotRunCode[];

export function isCannotRunCode(code: unknown): code is CannotRunCode {
  return typeof code === "string" && Object.hasOwn(CANNOT_RUN_REASONS, code);
}

/** `held` holds until its door is used; `transient` is never stored as a blocking state. */
export function cannotRunKind(code: CannotRunCode): CannotRunKind {
  return CANNOT_RUN_REASONS[code].kind;
}

/** The door that clears the reason; null when it is transient. */
export function cannotRunDoor(code: CannotRunCode): CannotRunDoor | null {
  return CANNOT_RUN_REASONS[code].door;
}

/**
 * Every code a door clears: when the person uses that door, a stored reason
 * with one of these codes no longer holds. Derived from the entries, never a
 * second list.
 */
export function cannotRunCodesClearedBy(door: CannotRunDoor): CannotRunCode[] {
  return CANNOT_RUN_CODES.filter((code) => cannotRunDoor(code) === door);
}

/** The sentence a person reads. An unknown code reads as nothing here: the caller humanizes it. */
export function resolveCannotRunLine(params: {
  code: CannotRunCode;
  locale?: "en" | "fr";
}): string {
  const entry = CANNOT_RUN_REASONS[params.code];
  return params.locale === "fr" ? entry.fr : entry.en;
}

/**
 * The code that DECIDES a refusal: a `GITHUB_MINT_REFUSED` that carries a
 * known `cpCode` is that cpCode (the Control Plane said why); any other code
 * is itself. null = not a code of this vocabulary.
 */
export function effectiveCannotRunCode(
  code: unknown,
  cpCode?: unknown
): CannotRunCode | null {
  if (!isCannotRunCode(code)) return null;
  if (code === "GITHUB_MINT_REFUSED" && isCannotRunCode(cpCode)) return cpCode;
  return code;
}

/**
 * The code to STORE as why a run cannot start: the deciding code
 * ({@link effectiveCannotRunCode}) when it is `held`; null when it is
 * transient or unknown (a transient reason is never stored as blocking).
 */
export function heldCannotRunCode(
  code: unknown,
  cpCode?: unknown
): CannotRunCode | null {
  const decided = effectiveCannotRunCode(code, cpCode);
  return decided && cannotRunKind(decided) === "held" ? decided : null;
}

/** `CODE`, then optionally `, CPCODE` or ` (CPCODE)`, then `:` or the end. */
const REASON_CODE_RE =
  /^([A-Z][A-Z0-9_]{2,63})(?:\s*(?:,\s*|\(\s*)([A-Z][A-Z0-9_]{2,63})\s*\)?)?\s*(?::|$)/;

/**
 * The held code a run's own reason starts with (`X-Synap-Run-Reason:
 * "<CODE>: <message>"`, also `"GITHUB_MINT_REFUSED, <cpCode>: …"`), or null
 * when it names no code, an unknown one, or a transient one. Pure: the pod
 * reads a worker's end report through it.
 */
export function heldCannotRunCodeOfReason(
  reason: string | null | undefined
): CannotRunCode | null {
  if (typeof reason !== "string") return null;
  const m = REASON_CODE_RE.exec(reason.trim());
  return m ? heldCannotRunCode(m[1], m[2]) : null;
}
