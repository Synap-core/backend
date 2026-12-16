/**
 * What a capture graph does with an item refused onto an open near-twin
 * (founder decision a74280cf; the detection is `duplicates/near-twin.ts`,
 * asked through THE duplicate door, configured by the kind's
 * `aiPosture.nearTwin`). Pure, so the words the caller reads and the op the
 * graph files are tested without a database:
 *  - {@link nearTwinRefusal}: the refusal, recorded before the item is
 *    turned into a link onto the twin;
 *  - {@link nearTwinEvidenceOps}: one `update_entity` op per twin that
 *    appends the refused item's evidence to the posture's `appendTo`
 *    property of the twin, filed in the SAME graph (governed with it, undone
 *    with it);
 *  - {@link nearTwinWarnings}: one sentence per refusal for `warnings[]`;
 *  - {@link withoutDeclaredDistinct}: a check without the twins the caller
 *    declared distinct (`distinctFrom`).
 */

import type {
  CompositeProposalOperation,
  DuplicateCheck,
} from "@synap-core/types/proposals";
import type { NearTwinPosture } from "@synap-core/types/profiles/ai-posture";
import type { CaptureGraphEntity } from "../../routers/hub-protocol/rest/_capture-graph-dedup.js";
import { nearTwinBody, type NearTwin } from "../duplicates/near-twin.js";

export interface NearTwinRefusal {
  forRef: string;
  forTitle: string | null;
  twin: Pick<NearTwin, "id" | "title" | "status" | "similarity">;
  /** Where the evidence goes on the twin (the posture's `appendTo`); absent: nowhere. */
  appendTo?: NonNullable<NearTwinPosture["appendTo"]>;
  /** The twin's value of that property as read, and what the refused item adds to it. */
  evidenceBefore: string | null;
  evidenceAdded: string | null;
}

/** The refusal of `item` onto `twin`, read BEFORE the item is emptied into a link. */
export function nearTwinRefusal(
  item: CaptureGraphEntity,
  twin: NearTwin,
  appendTo?: NearTwinPosture["appendTo"]
): NearTwinRefusal {
  const props = (item.properties ?? {}) as Record<string, unknown>;
  const own = appendTo ? props[appendTo.property] : undefined;
  const evidence =
    typeof own === "string" && own.trim()
      ? own.trim()
      : nearTwinBody({ description: item.description, properties: props });
  return {
    forRef: item.ref,
    forTitle: item.title ?? null,
    twin: {
      id: twin.id,
      title: twin.title,
      status: twin.status,
      similarity: twin.similarity,
    },
    ...(appendTo ? { appendTo } : {}),
    evidenceBefore: twin.appendValue,
    evidenceAdded: evidence ? evidence : null,
  };
}

/**
 * One op per twin appending what the refused items add: skipped when the kind
 * names no `appendTo`, when they add nothing, when the twin already holds that
 * text, or when the result would pass `appendTo.maxChars` (the warning then
 * says it was not appended).
 */
export function nearTwinEvidenceOps(
  refusals: readonly NearTwinRefusal[]
): CompositeProposalOperation[] {
  const byTwin = new Map<
    string,
    {
      appendTo: NonNullable<NearTwinRefusal["appendTo"]>;
      before: string;
      lines: string[];
    }
  >();
  for (const r of refusals) {
    if (!r.evidenceAdded || !r.appendTo) continue;
    const slot = byTwin.get(r.twin.id) ?? {
      appendTo: r.appendTo,
      before: r.evidenceBefore ?? "",
      lines: [],
    };
    if (
      !slot.before.includes(r.evidenceAdded) &&
      !slot.lines.includes(r.evidenceAdded)
    ) {
      slot.lines.push(r.evidenceAdded);
    }
    byTwin.set(r.twin.id, slot);
  }
  const ops: CompositeProposalOperation[] = [];
  for (const [twinId, { appendTo, before, lines }] of byTwin) {
    if (lines.length === 0) continue;
    const value = [before.trim(), ...lines].filter(Boolean).join("\n");
    if (value.length > appendTo.maxChars) continue;
    ops.push({
      op: "update_entity",
      ref: `near-twin-evidence:${twinId}`,
      entityId: twinId,
      patch: { properties: { [appendTo.property]: value } },
    });
  }
  return ops;
}

/** One sentence per refusal: what was not filed, onto what, and how to file it anyway. */
export function nearTwinWarnings(
  refusals: readonly NearTwinRefusal[],
  ops: readonly CompositeProposalOperation[] = nearTwinEvidenceOps(refusals)
): string[] {
  const appended = new Set(
    ops.flatMap((op) => (op.op === "update_entity" ? [op.entityId] : []))
  );
  return refusals.map((r) => {
    const what = r.forTitle ? `"${r.forTitle}"` : `'${r.forRef}'`;
    const twin = `${r.twin.id}${r.twin.title ? ` "${r.twin.title}"` : ""}`;
    const evidence = !r.evidenceAdded
      ? "It carried no evidence to add."
      : appended.has(r.twin.id)
        ? "Its evidence was appended to that one."
        : r.appendTo
          ? `Its evidence was NOT appended (already there, or \`${r.appendTo.property}\` is full): add it with synap_update_entity if it is new.`
          : "Its evidence was NOT appended (this kind names no field for it): add it with synap_update_entity if it is new.";
    return (
      `Not filed as new: ${what} says what the ${r.twin.status ?? "open"} record ${twin} already says ` +
      `(similarity ${r.twin.similarity}); it was linked onto that record. ${evidence} ` +
      `If it is a different problem, send it again with distinctFrom: ["${r.twin.id}"].`
    );
  });
}

/** The check without the `similar_claim` twins the caller declared distinct. */
export function withoutDeclaredDistinct(
  check: DuplicateCheck,
  distinct: ReadonlySet<string>
): DuplicateCheck {
  const candidates = check.candidates.filter(
    (c) => !(c.why === "similar_claim" && distinct.has(c.id.toLowerCase()))
  );
  if (candidates.length === check.candidates.length) return check;
  return {
    ...check,
    candidates,
    status:
      check.status === "possible" && candidates.length === 0
        ? "clear"
        : check.status,
  };
}

/**
 * A record an item is only POSSIBLY the same as (the near-twin `possible`
 * band), or a twin it could not be refused onto (a fixed or dropped record:
 * maybe a regression). Said to the caller, never refused, never reviewed.
 */
export interface NearTwinAdvice {
  forRef: string;
  forTitle: string | null;
  twin: Pick<NearTwin, "id" | "title" | "status" | "similarity" | "band">;
}

/** The advice for one item: its non-refusable near-matches, minus the ones it declared distinct. */
export function nearTwinAdvice(
  item: Pick<CaptureGraphEntity, "ref" | "title">,
  twins: readonly NearTwin[],
  distinct: ReadonlySet<string>
): NearTwinAdvice[] {
  return twins
    .filter((t) => !t.refusable && !distinct.has(t.id.toLowerCase()))
    .map((t) => ({
      forRef: item.ref,
      forTitle: item.title ?? null,
      twin: {
        id: t.id,
        title: t.title,
        status: t.status,
        similarity: t.similarity,
        band: t.band,
      },
    }));
}

/** One sentence per piece of advice, for `warnings[]`. Nothing was refused. */
export function nearTwinAdviceWarnings(
  advice: readonly NearTwinAdvice[]
): string[] {
  return advice.map((a) => {
    const what = a.forTitle ? `"${a.forTitle}"` : `'${a.forRef}'`;
    const other = `${a.twin.id}${a.twin.title ? ` "${a.twin.title}"` : ""}`;
    const how =
      a.twin.band === "twin"
        ? `It is ${a.twin.status ?? "closed"}: if this is the same problem coming back, say so on it.`
        : "If it is the same problem, add this evidence to that one (synap_update_entity) and drop the new one.";
    const record = a.twin.status ? `the ${a.twin.status} record` : "record";
    return `${what} was filed, and may be the same as ${record} ${other} (similarity ${a.twin.similarity}). ${how}`;
  });
}
