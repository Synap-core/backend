/**
 * Hub Protocol REST — /capture/graph within-batch duplicate collapse.
 *
 * Pure helper extracted from capture.ts so it's unit-testable in isolation.
 * See capture.ts's "IDEMPOTENCY" comment for the full picture: this handles
 * the WITHIN-BATCH half (same proposal lists the same person under two
 * `ref`s); the persisted-entity half (already exists in the DB) is a
 * separate block in the handler.
 *
 * ASYMMETRY (B2, the one duplicate door): a same-name match against a RECORD
 * or the caller's pending queue is a `possible` twin for the reviewer, never
 * a link. This file collapses the SAME item listed twice inside ONE proposal
 * (two refs, one person) — that is not a duplicate question, it is one write.
 */

export interface CaptureGraphEntity {
  ref: string;
  profileSlug: string;
  title?: string;
  /** Short descriptive body retained on the approved entity. */
  description?: string;
  /** Long-form body; approval materializes it through the canonical document path. */
  content?: string;
  properties?: Record<string, unknown>;
  existingEntityId?: string;
  /**
   * Record ids the caller declares this item is NOT the same as (founder
   * decision a74280cf): an agent's item of a kind with a near-twin policy
   * (`aiPosture.nearTwin`) is refused onto an open near-twin, unless that twin is named
   * here. Name only the ids a previous answer showed you.
   */
  distinctFrom?: string[];
  /**
   * PLAN: the `ref` of a `projects[]` step in the same call — the entity is
   * filed into the project that step creates. Threaded to the composite
   * `create_entity` op's `projectRef`.
   */
  projectRef?: string;
  /**
   * Optional per-entity process home (multi-home capture, parity with import).
   * Pod-scope kinds should omit this — identity is not a folder.
   */
  targetWorkspaceId?: string;
  /**
   * Role-profile facets (Kind + Facets) to attach once the entity materializes.
   * Threaded straight through to the composite `create_entity` op (see
   * CompositeCreateEntityOp.facets). Carried through within-batch collapse on the
   * SURVIVING entity untouched; dropped duplicates take their survivor's facets.
   */
  facets?: Array<{
    profileSlug: string;
    status?: string;
    properties?: Record<string, unknown>;
    contextRef?: string;
    /** See CompositeCreateEntityOp.facets[].advanceExisting. */
    advanceExisting?: boolean;
  }>;
}

export interface CaptureGraphRelation {
  sourceRef: string;
  targetRef: string;
  type: string;
}

export interface CaptureGraphBinding {
  externalChannelId: string;
  entityRef: string;
  branchPurpose?: "client-comms" | "team";
  title?: string;
}

/**
 * A structured ref-validation failure. Returned (never thrown) so each door
 * renders its OWN exact wording + transport shape: the MCP door emits
 * `ok({ error })`, the REST door `c.json({ error }, 400)`, and their relation
 * messages differ (the MCP one carries an extra "must belong to an entity in
 * the same call" hint).
 *
 * `unknownRefs` names WHICH side(s) of the edge were not declared.
 */
export type CaptureGraphRefIssue =
  | { kind: "duplicate-ref"; ref: string }
  | {
      kind: "unknown-relation-ref";
      sourceRef: string;
      targetRef: string;
      unknownRefs: string[];
    };

/**
 * EVERY ref problem in the call at once, plus the refs the call DID declare —
 * so a caller fixes the whole graph in one round-trip instead of one error per
 * retry. `null` = valid.
 */
export interface CaptureGraphRefReport {
  issues: CaptureGraphRefIssue[];
  /** Distinct entity refs declared in this call, in declaration order. */
  declaredRefs: string[];
}

/**
 * The shared ref-uniqueness + dangling-relation check both capture-graph doors
 * ran by hand. Every entity `ref` must be unique, and every relation ref must
 * name an entity in the same call — a dangling ref would silently drop the link
 * at materialization time.
 *
 * Presence checks stay DOOR-LOCAL (they differ): the REST door requires `ref` +
 * `profileSlug` together; the MCP door makes `ref` optional and auto-assigns it
 * BEFORE calling this, and validates `profileSlug` / relation shape with its own
 * hint-carrying messages. This function assumes each entity already carries the
 * `ref` its door intends and only checks uniqueness + reachability.
 *
 * Collects ALL issues (each duplicated ref reported once; every dangling edge
 * reported) rather than returning on the first.
 */
export function validateCaptureGraphRefs(
  entities: ReadonlyArray<{ ref?: string | null }>,
  relations: ReadonlyArray<{ sourceRef: string; targetRef: string }>
): CaptureGraphRefReport | null {
  const issues: CaptureGraphRefIssue[] = [];
  const refs = new Set<string>();
  const reportedDuplicates = new Set<string>();
  for (const e of entities) {
    if (!e.ref) continue; // ref-presence is the caller's door-local concern
    if (refs.has(e.ref)) {
      if (!reportedDuplicates.has(e.ref)) {
        reportedDuplicates.add(e.ref);
        issues.push({ kind: "duplicate-ref", ref: e.ref });
      }
      continue;
    }
    refs.add(e.ref);
  }
  for (const r of relations) {
    const unknownRefs = [r.sourceRef, r.targetRef].filter(
      (ref, i, arr) => !refs.has(ref) && arr.indexOf(ref) === i
    );
    if (unknownRefs.length > 0) {
      issues.push({
        kind: "unknown-relation-ref",
        sourceRef: r.sourceRef,
        targetRef: r.targetRef,
        unknownRefs,
      });
    }
  }
  return issues.length > 0 ? { issues, declaredRefs: [...refs] } : null;
}

import {
  extractIdentitySignals,
  normalizeIdentitySignal,
} from "@synap/database";

/** Case-folded value → non-empty trimmed strings only. */
function foldKeyValues(value: unknown): string[] {
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    return v ? [v] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      typeof item === "string" && item.trim() ? [item.trim().toLowerCase()] : []
    );
  }
  return [];
}

/**
 * WEAK case-folded surface forms that should resolve to one subject: its name
 * PLUS its `discord-handle` and each `aliases[]` entry. Profile-slug agnostic
 * (no prefix) — callers scope by slug. These are the NON-unique atoms; they
 * only collapse within the SAME kind.
 *
 * `email` is deliberately NOT here — under the frozen identity policy it is a
 * STRONG, globally-unique signal, keyed globally by `strongDedupKeys` below (so
 * two people sharing an email collapse regardless of kind, and the old
 * "email is too risky to merge on" exclusion no longer applies).
 */
export function identityValues(
  name: string | null | undefined,
  properties?: Record<string, unknown>
): string[] {
  const values = [
    ...(name && name.trim() ? [name.trim().toLowerCase()] : []),
    ...foldKeyValues(properties?.["discord-handle"]),
    ...foldKeyValues(properties?.aliases),
  ];
  return [...new Set(values)];
}

/**
 * STRONG global dedup keys (normalized `type::value` for email/phone/url). Not
 * prefixed by profile slug — a strong signal is globally unique per subject, so
 * a person and a company sharing an email are the same subject and collapse.
 * Sources the SAME strong-atom notion + normalizer as the resolveIdentity SSOT.
 */
function strongDedupKeys(
  properties: Record<string, unknown> | undefined,
  kind: string | undefined
): string[] {
  return extractIdentitySignals(properties, { kind }).map(
    (s) => `!strong!${s.type}::${normalizeIdentitySignal(s.type, s.value)}`
  );
}

/**
 * All dedup keys an entity answers to: its WEAK surface forms (title/ref,
 * discord-handle, aliases) scoped by profile slug, PLUS its STRONG signal keys
 * (email/phone/url) kept global. This lets "0scr" (aliases: ["Oscar Piveteau"])
 * collapse into "Oscar Piveteau" via `person::oscar piveteau`, and two proposed
 * people sharing an email collapse via `!strong!email::…`.
 */
export function entityDedupKeys(e: CaptureGraphEntity): string[] {
  const prefix = `${e.profileSlug}::`;
  const weak = identityValues(e.title ?? e.ref, e.properties).map(
    (v) => prefix + v
  );
  return [...weak, ...strongDedupKeys(e.properties, e.profileSlug)];
}

/**
 * Collapse within-batch duplicate entities: among entities WITHOUT an
 * `existingEntityId` (those already pinned to a real row are never touched),
 * two entities are the same when they share ANY dedup key (see
 * `entityDedupKeys` — title/ref plus identity handles/aliases, all profile-slug
 * scoped and case-folded). The FIRST occurrence survives; later ones are
 * dropped. Every reference to a dropped ref (relations' sourceRef/targetRef,
 * bindings' entityRef) is rewritten to the survivor's ref. Relations that
 * become a self-loop as a result (sourceRef === targetRef) are dropped too —
 * they'd otherwise be a no-op relation to itself.
 *
 * Returns NEW arrays; inputs are not mutated.
 */
export function collapseDuplicateEntities(
  entities: CaptureGraphEntity[],
  relations: CaptureGraphRelation[],
  bindings: CaptureGraphBinding[]
): {
  entities: CaptureGraphEntity[];
  relations: CaptureGraphRelation[];
  bindings: CaptureGraphBinding[];
  /**
   * dropped ref → surviving ref, for every collapsed duplicate. Callers whose
   * OTHER payload points at entity refs (a plan's subjectRef / entityRef /
   * evidenceRefs) rewrite through it so no ref dangles. Empty when nothing
   * collapsed.
   */
  refRewrites: Record<string, string>;
} {
  const keyToCanonicalRef = new Map<string, string>();
  const droppedRefToCanonicalRef = new Map<string, string>();
  const survivingEntities: CaptureGraphEntity[] = [];

  for (const e of entities) {
    // Entities already pinned to a real row are never subject to within-batch
    // collapse — they're not "duplicates to merge", they're already resolved.
    if (e.existingEntityId) {
      survivingEntities.push(e);
      continue;
    }
    const keys = entityDedupKeys(e);
    // Duplicate if ANY of this entity's keys already points at a survivor.
    let canonicalRef: string | undefined;
    for (const k of keys) {
      const hit = keyToCanonicalRef.get(k);
      if (hit !== undefined) {
        canonicalRef = hit;
        break;
      }
    }
    if (canonicalRef === undefined) {
      // Survivor — register ALL its keys so later dupes match on any of them.
      for (const k of keys) {
        if (!keyToCanonicalRef.has(k)) keyToCanonicalRef.set(k, e.ref);
      }
      survivingEntities.push(e);
    } else {
      // Duplicate — drop it, remember where its references should be rewired.
      // Also fold its still-unclaimed keys into the survivor so a third entity
      // sharing only THIS one's alias still collapses to the same survivor.
      droppedRefToCanonicalRef.set(e.ref, canonicalRef);
      for (const k of keys) {
        if (!keyToCanonicalRef.has(k)) keyToCanonicalRef.set(k, canonicalRef);
      }
    }
  }

  if (droppedRefToCanonicalRef.size === 0) {
    // Nothing collapsed — return as-is (still new arrays, per contract).
    return {
      entities: survivingEntities,
      relations: [...relations],
      bindings: [...bindings],
      refRewrites: {},
    };
  }

  const resolveRef = (ref: string): string =>
    droppedRefToCanonicalRef.get(ref) ?? ref;

  const rewrittenRelations: CaptureGraphRelation[] = [];
  for (const r of relations) {
    const sourceRef = resolveRef(r.sourceRef);
    const targetRef = resolveRef(r.targetRef);
    // Drop relations that became self-loops as a result of the collapse.
    if (sourceRef === targetRef) continue;
    rewrittenRelations.push({ ...r, sourceRef, targetRef });
  }

  const rewrittenBindings: CaptureGraphBinding[] = bindings.map((b) => ({
    ...b,
    entityRef: resolveRef(b.entityRef),
  }));

  return {
    entities: survivingEntities,
    relations: rewrittenRelations,
    bindings: rewrittenBindings,
    refRewrites: Object.fromEntries(droppedRefToCanonicalRef),
  };
}
