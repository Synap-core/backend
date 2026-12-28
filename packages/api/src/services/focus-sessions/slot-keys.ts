/**
 * SLOT KEYS — a declared deliverable's stable identity, stamped by the server.
 *
 * Every slot door used to find "the" slot by its LABEL (prose, rewordable,
 * clipped in places). An outcome needs an identity that survives a reworded
 * label, so every slot now carries a `key` (A2 of the outcome model):
 *
 *   - DERIVED by ONE function (`deriveSlotKeys`, `@synap-core/types/units`) —
 *     a slug of the label, `-2`/`-3` on collision, in array order — so the key
 *     a reader projects for a slot stored before keys existed is the key the
 *     next write stamps on it (`projectSessionOutcomes` reads the same way).
 *   - CARRIED, never re-minted: a write that rebuilds the array (the wholesale
 *     merge, `addOutput`, the locked mutators) gets each prior slot's key back
 *     onto the slot that replaces it ({@link carrySlotKeys}), matched by the
 *     same trim+casefold label rule every door uses. A legacy slot's DERIVED
 *     key is what gets frozen on its first write.
 *   - Never authored by a client: the wire schema does not carry `key`, so an
 *     agent cannot name, move or forge one. (Opening it to declarers is the
 *     external-contract wave, A4.)
 *
 * Lookups prefer the key and fall back to the label ({@link findSlotIndex}),
 * so a caller holding either finds the same slot, and every caller that only
 * knows labels keeps working unchanged.
 *
 * A LEAF: no `@synap/database`, so pure doors and the governance layer can
 * import it without becoming DB-bound (the `expected-label.ts` precedent).
 */

import { deriveSlotKeys, stampSlotKeys } from "@synap-core/types/units";
import { normalizeExpectedLabel } from "./expected-label.js";

export { deriveSlotKeys, stampSlotKeys };

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function labelOf(v: unknown): string | undefined {
  const label = asRecord(v)?.label;
  return typeof label === "string" ? label : undefined;
}

function storedKeyOf(v: unknown): string | undefined {
  const key = asRecord(v)?.key;
  return typeof key === "string" && key.trim() ? key.trim() : undefined;
}

/**
 * `next` with every slot keyed: a slot that already carries a key keeps it; a
 * slot without one inherits the key of the PRIOR slot it replaces (same
 * label, first unused prior wins — the merge's own tie-break), stored or
 * derived; anything left is minted by {@link stampSlotKeys}. Pure.
 */
export function carrySlotKeys<T>(prior: readonly unknown[], next: T[]): T[] {
  const priorKeys = deriveSlotKeys(prior);
  const byLabel = new Map<string, string>();
  prior.forEach((slot, i) => {
    const label = normalizeExpectedLabel(labelOf(slot));
    const key = priorKeys[i];
    if (label && key && !byLabel.has(label)) byLabel.set(label, key);
  });
  const used = new Set<string>();
  for (const slot of next) {
    const own = storedKeyOf(slot);
    if (own) used.add(own);
  }
  const carried = next.map((slot) => {
    const record = asRecord(slot);
    if (!record || storedKeyOf(slot)) return slot;
    const key = byLabel.get(normalizeExpectedLabel(labelOf(slot)) ?? "");
    if (!key || used.has(key)) return slot;
    used.add(key);
    return { ...record, key } as T;
  });
  return stampSlotKeys(carried);
}

/** The key of slot `index` (stored, else derived). `null` out of range. */
export function slotKeyAt(
  slots: readonly unknown[],
  index: number
): string | null {
  if (index < 0 || index >= slots.length) return null;
  return deriveSlotKeys(slots)[index] ?? null;
}

/**
 * The label of the slot whose key (stored, else derived) is `key`, trimmed;
 * `null` when no slot has it. By KEY only: a lane's `forOutput` is a key the
 * start door checked (`checkSpawnTarget`), never a label.
 */
export function slotLabelForKey(
  slots: readonly unknown[],
  key: string
): string | null {
  const i = deriveSlotKeys(slots).indexOf(key);
  if (i === -1) return null;
  return labelOf(slots[i])?.trim() || null;
}

/**
 * The FIRST slot a caller names that `accept`s — by KEY first (stored or
 * derived, exact), then by LABEL (trim + casefold). `ref` may be a key, a
 * label, or both; a bare string is tried as a key and then as a label, so a
 * door that only ever received labels keeps resolving them. `-1` when none.
 */
export function findSlotIndex<T>(
  slots: readonly T[],
  ref: string | { key?: string | null; label?: string | null },
  accept: (slot: T, index: number) => boolean = () => true
): number {
  const key = typeof ref === "string" ? ref.trim() : ref.key?.trim();
  const label = normalizeExpectedLabel(
    typeof ref === "string" ? ref : ref.label
  );
  if (key) {
    const keys = deriveSlotKeys(slots);
    const byKey = slots.findIndex((s, i) => keys[i] === key && accept(s, i));
    if (byKey !== -1) return byKey;
  }
  if (!label) return -1;
  const named = (s: T, i: number) =>
    normalizeExpectedLabel(labelOf(s)) === label && accept(s, i);
  // A slot still in play wins over a WITHDRAWN namesake: a new outcome filed
  // under a retired slot's words must not be shadowed by that record (the
  // person's card for it carries only the label). The record is the fallback.
  const live = slots.findIndex((s, i) => named(s, i) && !isRetiredSlot(s));
  return live !== -1 ? live : slots.findIndex(named);
}

/**
 * A CREATE door's slot claim (`expectedLabel` on `synap_create_document` /
 * `synap_create_entity`): {@link findSlotIndex}, and when the caller sent a
 * label and no key, that label tried as a KEY last. Agents hold slot keys
 * (`completeOutput`, `outcomes[].key`) and pass them where the door asks for a
 * label; matching the label alone stored a claim that filled no slot and
 * attributed no evidence, with nothing said (ticket 228ebe4b). The label rung
 * stays first, so a label equal to ANOTHER slot's key still names its own slot.
 */
export function findClaimedSlotIndex<T>(
  slots: readonly T[],
  claim: { key?: string | null; label?: string | null },
  accept: (slot: T, index: number) => boolean = () => true
): number {
  const index = findSlotIndex(slots, claim, accept);
  if (index !== -1 || claim.key?.trim() || !claim.label?.trim()) return index;
  return findSlotIndex(slots, { key: claim.label }, accept);
}

/**
 * The words a create receipt carries when its slot claim names NO slot of the
 * session: the document or entity is still written (or proposed) and recorded
 * under the name sent, but it fills nothing — say so, with the slots it could
 * have named. `undefined` when the claim names one (or none was sent).
 */
export function unmatchedSlotClaimWarning(
  slots: readonly unknown[],
  claim: string | null | undefined
): string | undefined {
  const sent = claim?.trim();
  if (!sent || findClaimedSlotIndex(slots, { label: sent }) !== -1) {
    return undefined;
  }
  const keys = deriveSlotKeys(slots);
  const named = slots
    .map((slot, i) => {
      const key = keys[i];
      const label = labelOf(slot);
      return key && label && key !== label
        ? `${key} — ${label}`
        : (key ?? label);
    })
    .filter((s): s is string => !!s);
  return named.length > 0
    ? `No output named "${sent}" on this session (outputs: ${named.join("; ")}): this write fills none of them. Name one by its key or its label.`
    : `No output named "${sent}" on this session: it declares none. This write fills nothing.`;
}

/**
 * The slot KEY a proposal claims (`proposals.data.expectedKey`), written beside
 * `expectedLabel` by `checkPermissionOrPropose`. The label stays the alias every
 * pending proposal filed before keys existed carries; readers try the key first.
 */
export function readProposalExpectedKey(data: unknown): string | undefined {
  const value = asRecord(data)?.expectedKey;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The shape a DECLARED key must have: the same alphabet `slotKeyBase` mints. */
export const DECLARED_SLOT_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * A key a declarer PROPOSED for a slot at its birth (`outcomes[].key`), or
 * `undefined` when it is absent, malformed, or already `taken` by another
 * slot. Never honoured on an existing slot — a stored key is a receipt.
 */
export function declaredSlotKey(
  value: unknown,
  taken: ReadonlySet<string> = new Set()
): string | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim();
  return DECLARED_SLOT_KEY_RE.test(key) && !taken.has(key) ? key : undefined;
}

/** A slot a door picked: its key (stored or derived) and its label. */
export type SlotRef = { key?: string | null; label?: string | null };

/** The ref of slot `index`: what a stamp needs to hit THAT slot, not a namesake. */
export function slotRefAt(slots: readonly unknown[], index: number): SlotRef {
  return { key: slotKeyAt(slots, index), label: labelOf(slots[index]) };
}

/**
 * The indexes a stamp writes, given what the door has: a ref carrying a KEY
 * hits exactly the slot `findSlotIndex` resolves (labels are not unique, so a
 * door that picked the SECOND namesake by key must stamp it, not the first); a
 * bare label hits every slot still in play under it, and only when none is, the
 * withdrawn ones (a record never shadows or absorbs a live slot).
 */
export function stampTargets(
  slots: readonly unknown[],
  ref: string | SlotRef
): Set<number> {
  if (typeof ref !== "string" && ref.key?.trim()) {
    const at = findSlotIndex(slots, ref);
    return new Set(at === -1 ? [] : [at]);
  }
  const label = normalizeExpectedLabel(
    typeof ref === "string" ? ref : ref.label
  );
  if (!label) return new Set();
  const named: number[] = [];
  slots.forEach((s, i) => {
    if (normalizeExpectedLabel(labelOf(s)) === label) named.push(i);
  });
  const live = named.filter((i) => !isRetiredSlot(slots[i]));
  return new Set(live.length ? live : named);
}

/** A slot the agent or the pod withdrew (`retiredAt` stamped). */
export function isRetiredSlot(o: unknown): boolean {
  return (o as { retiredAt?: unknown } | null | undefined)?.retiredAt != null;
}

/**
 * The stored twin of an incoming slot — by KEY first (stored or derived, the
 * same identity `findSlotIndex` resolves), then by the casefolded label — and
 * each stored slot's effective key. ONE matcher for the merge and the
 * authority detector (`update-session.ts`) and the ask provenance stamp
 * (`slot-asked-event.ts`), so none can disagree about which stored slot a
 * patch item is talking about.
 */
export function storedTwins<
  T extends { key?: string | null; label?: string | null },
>(
  outputs: readonly T[]
): {
  twinOf: (item: T | null | undefined) => T | undefined;
  keyOf: Map<T, string>;
} {
  const keys = deriveSlotKeys(outputs);
  const byKey = new Map<string, T>();
  const byLabel = new Map<string, T>();
  // The same, over the slots still in play: a WITHDRAWN slot is a record, not a
  // twin by name (see `twinOf`).
  const byLiveLabel = new Map<string, T>();
  const keyOf = new Map<T, string>();
  outputs.forEach((o, i) => {
    const key = keys[i];
    if (key && o) {
      keyOf.set(o, key);
      if (!byKey.has(key)) byKey.set(key, o);
    }
    const label = normalizeExpectedLabel(o?.label);
    // First wins: two slots sharing a label are already ambiguous everywhere
    // else (the delegation and satisfy doors both take the first match), so
    // this resolves it the same way rather than inventing a second answer.
    if (label && !byLabel.has(label)) byLabel.set(label, o);
    if (label && !isRetiredSlot(o) && !byLiveLabel.has(label)) {
      byLiveLabel.set(label, o);
    }
  });
  return {
    twinOf: (item) => {
      const key = typeof item?.key === "string" ? item.key.trim() : "";
      const byItsKey = key ? byKey.get(key) : undefined;
      if (byItsKey) return byItsKey;
      const label = normalizeExpectedLabel(item?.label);
      if (!label) return undefined;
      // A live namesake always wins over a withdrawn one. A slot that names its
      // OWN key is a new slot, never a retired one's twin by label: it would be
      // folded into the withdrawn record, stay withdrawn, and never be filed
      // (finding 45163b76). A keyless item keeps the label match onto the
      // record (what every older door relies on): `freshKeyOverRetired` is how
      // a door that files a NEW question avoids it.
      return byLiveLabel.get(label) ?? (key ? undefined : byLabel.get(label));
    },
    keyOf,
  };
}

/**
 * The key a door that files a NEW question (no key of its own) must send when
 * the question's words belong only to a WITHDRAWN slot: keyless, it would fold
 * into that record and stay withdrawn, with the door saying "asked"
 * (finding 45163b76). `undefined` when a slot still in play carries the label
 * (that is the card to update) or none does. Pure.
 */
export function freshKeyOverRetired(
  outputs: readonly { key?: string | null; label?: string | null }[],
  label: string
): string | undefined {
  const norm = normalizeExpectedLabel(label);
  if (!norm) return undefined;
  const named = outputs.filter(
    (o) => normalizeExpectedLabel(o?.label) === norm
  );
  if (named.length === 0 || named.some((o) => !isRetiredSlot(o))) {
    return undefined;
  }
  const taken = new Set(deriveSlotKeys(outputs).filter(Boolean) as string[]);
  const base =
    norm
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 56) || "question";
  for (let n = 2; ; n++) {
    const key = `${base}-${n}`;
    if (!taken.has(key)) return key;
  }
}
