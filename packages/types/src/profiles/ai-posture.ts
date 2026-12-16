// Declared HERE, once: `@synap/database` (`schema/profiles.ts`) imports it to
// type `profiles.ai_posture` and re-exports it. Pure.

/**
 * Per-kind behavioral emphases for AI teaching briefs (base layer). Workspace
 * overlay lives at `workspaces.settings.profileAiPosture[slug]` (jsonb,
 * already exists) — resolved together by `getEffectiveAiPosture()`.
 */
export interface AiPosture {
  explainWhy?: boolean;
  openAfterCreate?: boolean;
  attachOutputs?: boolean;
  directives?: string[];
  /**
   * An AI's new record that says what an existing one of this kind already
   * says, in other words, is a near-twin (founder decision a74280cf, "refuse
   * twins"). Absent: the kind has no near-twin check. Read through
   * {@link readNearTwinPosture}; the duplicate door
   * (`services/duplicates/near-twin.ts`) acts on it.
   */
  nearTwin?: NearTwinPosture;
}

/**
 * How a kind treats a near-twin. Similarity is the cosine (0-1) of the new
 * record's text (title + the start of its body) to an existing record's
 * stored embedding.
 */
export interface NearTwinPosture {
  /**
   * At or above: a TWIN. An agent's capture onto one in `refuseOntoCategories`
   * is linked onto it, not filed. (Findings, calibrated 15 Dec 2026 on 162
   * confirmed twin pairs and 155 distinct pairs: 0.75 caught 71% of twins,
   * no false positive.)
   */
  refuseAt: number;
  /** At or above (under `refuseAt`): POSSIBLY the same. Said, never refused. */
  adviseAt: number;
  /** Scores from here up are logged for recalibration. Default `adviseAt`. */
  logFrom?: number;
  /**
   * Lifecycle categories of the existing record a twin is refused onto.
   * Default open and active: a twin of a done or lost record is advice (a
   * possible regression).
   */
  refuseOntoCategories?: string[];
  /** Characters of the body that join the title in the compared text. Default 500. */
  bodyChars?: number;
  /**
   * The property the refused record's evidence is appended to on the twin,
   * and the most characters it may hold. Absent: nothing is appended (the
   * caller is told to add it by hand).
   */
  appendTo?: { property: string; maxChars: number };
}

/** A {@link NearTwinPosture} with its defaults filled in. */
export type ResolvedNearTwinPosture = Required<
  Omit<NearTwinPosture, "appendTo">
> &
  Pick<NearTwinPosture, "appendTo">;

const isScore = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1;

/**
 * The kind's near-twin posture, defaults filled, or null when it declares
 * none or declares one that cannot be read (a score outside 0-1, `adviseAt`
 * above `refuseAt`): a broken config never refuses a write.
 */
export function readNearTwinPosture(
  posture: AiPosture | null | undefined
): ResolvedNearTwinPosture | null {
  const n = posture?.nearTwin as Partial<NearTwinPosture> | undefined;
  if (!n || typeof n !== "object") return null;
  if (!isScore(n.refuseAt) || !isScore(n.adviseAt)) return null;
  if (n.adviseAt > n.refuseAt) return null;
  const logFrom = isScore(n.logFrom)
    ? Math.min(n.logFrom, n.adviseAt)
    : n.adviseAt;
  const categories =
    Array.isArray(n.refuseOntoCategories) &&
    n.refuseOntoCategories.every((c) => typeof c === "string")
      ? n.refuseOntoCategories
      : ["open", "active"];
  const bodyChars =
    typeof n.bodyChars === "number" &&
    Number.isInteger(n.bodyChars) &&
    n.bodyChars >= 0
      ? n.bodyChars
      : 500;
  const appendTo =
    n.appendTo &&
    typeof n.appendTo.property === "string" &&
    n.appendTo.property.length > 0 &&
    typeof n.appendTo.maxChars === "number" &&
    n.appendTo.maxChars > 0
      ? { property: n.appendTo.property, maxChars: n.appendTo.maxChars }
      : undefined;
  return {
    refuseAt: n.refuseAt,
    adviseAt: n.adviseAt,
    logFrom,
    refuseOntoCategories: categories,
    bodyChars,
    ...(appendTo ? { appendTo } : {}),
  };
}

/**
 * The posture with `nearTwin` set, or removed with null: the only key the
 * agent door (`synap_change_kind_scope`) writes. Every other key is kept.
 */
export function withNearTwin(
  current: AiPosture | null | undefined,
  nearTwin: NearTwinPosture | null
): AiPosture {
  const next: AiPosture = { ...(current ?? {}) };
  if (nearTwin === null) delete next.nearTwin;
  else next.nearTwin = nearTwin;
  return next;
}
