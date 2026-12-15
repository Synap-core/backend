/**
 * THE FINDING LOOP'S POLICY, in ONE place (founder decision a74280cf,
 * "Auto-close and refuse twins", 15 Dec 2026): which kinds close themselves
 * when a merged PR names them on a `Fixes-finding:` line
 * (`fixes-finding.ts`), and which kinds refuse an agent's near-twin
 * at capture (`near-twin.ts`).
 *
 * Today one kind, `finding`. A kind-declared config (the kind's own profile
 * says it) is the follow-up: it replaces this map, so every reader reads it
 * from here and no kind slug or threshold is written anywhere else.
 */

/**
 * The `evidence` property's cap on the finding kind (catalog
 * `workspace-templates/src/builder.yaml`, `finding.evidence` maxLength): an
 * appended line never takes it past this.
 */
export const EVIDENCE_MAX_CHARS = 2000;

export interface FixesLinePolicy {
  /** The lifecycle values a merge moves the thing out of. */
  from: readonly string[];
  /** The value a merge into the default branch moves it to. */
  to: string;
}

export interface NearTwinPolicy {
  /**
   * Cosine similarity (1 - pgvector `<=>` distance) of the new item's text to
   * an existing one's stored embedding at or above which the new item IS a
   * twin: an agent's capture onto an OPEN one is linked, not filed.
   * Calibrated 15 Dec 2026 on the findings sweep's ledger (162 confirmed twin
   * pairs, 155 same-area distinct pairs, the pod's own vectors): 0.75 caught
   * 71% of the twins with no false positive; 0.88 caught 9%.
   */
  refuseAt: number;
  /**
   * At or above this (and under `refuseAt`) it is only POSSIBLY the same:
   * said to the caller, never refused, never sent to review (0.70: 87% of
   * twins, 2 false positives in 155).
   */
  adviseAt: number;
  /** Scores from here up are logged, so the thresholds can be recalibrated. */
  logFrom: number;
  /**
   * Lifecycle categories of an existing item a twin is REFUSED onto. A twin
   * in any other category (done, lost) is only advice: a new finding like a
   * fixed one may be a regression.
   */
  refuseOntoCategories: readonly string[];
  /** How many characters of the item's body join its title in the embedded text. */
  bodyChars: number;
}

export interface FindingLoopKindPolicy {
  fixesLine: FixesLinePolicy;
  nearTwin: NearTwinPolicy;
}

export const FINDING_LOOP_POLICY: Readonly<
  Record<string, FindingLoopKindPolicy>
> = {
  finding: {
    fixesLine: { from: ["open", "fixing"], to: "fixed" },
    nearTwin: {
      refuseAt: 0.75,
      adviseAt: 0.7,
      logFrom: 0.65,
      refuseOntoCategories: ["open", "active"],
      bodyChars: 500,
    },
  },
};

/** The kinds a `Fixes-finding:` line may name. */
export const FIXES_LINE_KINDS: readonly string[] = Object.keys(
  FINDING_LOOP_POLICY
);

/** The near-twin policy of a kind, or null when it has none. */
export function nearTwinPolicyFor(
  kind: string | null | undefined
): NearTwinPolicy | null {
  if (!kind) return null;
  return Object.prototype.hasOwnProperty.call(FINDING_LOOP_POLICY, kind)
    ? FINDING_LOOP_POLICY[kind]!.nearTwin
    : null;
}
