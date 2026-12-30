/**
 * COMPUTED FIELDS at the write door (0620): nobody writes a computed field.
 *
 * The pod keeps a computed value itself (`property_defs.derived`, the 0620
 * triggers). A person's, an agent's or an import's write to it is REFUSED with
 * a sentence here, the floor every entity writer converges on
 * (`EntityRepository.create` / `.update`, and the governed doors before their
 * gate, so an agent's write is refused at once and never filed as a
 * proposal). The trigger is the floor under this floor: any value another
 * path sends is replaced by the computed one, silently.
 *
 * Re-sending the CURRENT value passes (forms send every field back), as the
 * lifecycle guard does. A trusted seed (`skipValidation`) is not refused: the
 * trigger computes over whatever it sent.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  derivedGraphProblem,
  derivedWriteRefusal,
  parseDerivedSpec,
  type DerivedField,
  type DerivedSpec,
} from "@synap-core/types/derived";

/** A refused write to a computed field: a coded refusal (400 on every door). */
export class DerivedFieldWriteError extends Error {
  readonly code = "BAD_REQUEST" as const;
  readonly reasonCode = "DERIVED_FIELD" as const;
  constructor(
    readonly field: string,
    spec: DerivedSpec
  ) {
    super(derivedWriteRefusal(field, spec));
    this.name = "DerivedFieldWriteError";
  }
}

/** The computed fields among a kind's effective properties, by slug. */
export function derivedFieldsOf(
  properties: ReadonlyArray<{ slug: string; derived?: unknown }>
): Map<string, DerivedSpec> {
  const out = new Map<string, DerivedSpec>();
  for (const p of properties) {
    if (p.derived === null || p.derived === undefined) continue;
    const parsed = parseDerivedSpec(p.derived);
    // A stored spec that no longer parses still marks the field as the
    // pod's: refusing a write is the safe side.
    out.set(
      p.slug,
      parsed.ok ? parsed.spec : ({ op: "add", of: [] } as DerivedSpec)
    );
  }
  return out;
}

/**
 * Refuse a write that sets or deletes a computed field. `current` is the
 * stored bag (null on a create): a key re-sent with its stored value passes.
 * On a create, a key sent as null or absent passes.
 */
export function assertNoDerivedWrite(
  derived: ReadonlyMap<string, DerivedSpec>,
  write: {
    properties?: Record<string, unknown> | null;
    deleteProperties?: readonly string[] | null;
  },
  current: Record<string, unknown> | null
): void {
  if (derived.size === 0) return;
  for (const key of write.deleteProperties ?? []) {
    const spec = derived.get(key);
    if (spec && current && key in current)
      throw new DerivedFieldWriteError(key, spec);
  }
  for (const [key, value] of Object.entries(write.properties ?? {})) {
    const spec = derived.get(key);
    if (!spec) continue;
    if (current === null) {
      if (value === null || value === undefined) continue;
    } else if (JSON.stringify(current[key]) === JSON.stringify(value)) {
      continue;
    }
    throw new DerivedFieldWriteError(key, spec);
  }
}

/**
 * A declaration the define door refuses: a shape the grammar does not know, a
 * computed field on a role (a role's values live on its facet, which the pod
 * does not compute), or a chain that reads itself or runs deeper than
 * DERIVED_MAX_DEPTH. A coded refusal (400 on every door).
 */
export class DerivedDeclarationError extends Error {
  readonly code = "BAD_REQUEST" as const;
  readonly reasonCode = "DERIVED_DECLARATION" as const;
  constructor(message: string) {
    super(message);
    this.name = "DerivedDeclarationError";
  }
}

/**
 * The define door's check (`PropertyDefRepository.create` / `.update`): the
 * declaration parses, sits on a kind, and the pod's computed fields with it
 * stay acyclic and at most DERIVED_MAX_DEPTH deep. Returns the parsed
 * spec. `defId` is the def being replaced (an update), left out on a create.
 */
export async function assertDerivedDeclarable(
  db: { execute: (q: SQL) => Promise<unknown> },
  input: {
    slug: string;
    profileId: string | null | undefined;
    derived: unknown;
    defId?: string;
  }
): Promise<DerivedSpec> {
  const parsed = parseDerivedSpec(input.derived);
  if (!parsed.ok)
    throw new DerivedDeclarationError(
      `"${input.slug}" can't be computed as declared: ${parsed.problems
        .map((p) => `${p.path}: ${p.message}`)
        .join(" ")}`
    );
  if (!input.profileId)
    throw new DerivedDeclarationError(
      `"${input.slug}" can't be computed: a computed field belongs to one kind.`
    );
  const rowsOf = (r: unknown) =>
    (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])) as Array<
      Record<string, unknown>
    >;
  const [owner] = rowsOf(
    await db.execute(
      sql`SELECT slug, profile_kind FROM profiles WHERE id = ${input.profileId}`
    )
  );
  if (!owner)
    throw new DerivedDeclarationError(
      `"${input.slug}" can't be computed: its kind does not exist.`
    );
  if (owner.profile_kind === "role")
    throw new DerivedDeclarationError(
      `"${input.slug}" can't be computed on the role "${String(owner.slug)}": a computed field belongs to a kind.`
    );
  const others = rowsOf(
    await db.execute(sql`
      SELECT p.slug AS kind, pd.slug AS field, pd.derived
        FROM property_defs pd
        JOIN profiles p ON p.id = pd.profile_id
       WHERE pd.derived IS NOT NULL
         ${input.defId ? sql`AND pd.id <> ${input.defId}` : sql``}`)
  );
  const fields: DerivedField[] = [];
  for (const o of others) {
    const spec = parseDerivedSpec(o.derived);
    if (spec.ok)
      fields.push({
        kind: String(o.kind),
        field: String(o.field),
        spec: spec.spec,
      });
  }
  const kind = String(owner.slug);
  const problem = derivedGraphProblem([
    ...fields.filter((f) => !(f.kind === kind && f.field === input.slug)),
    { kind, field: input.slug, spec: parsed.spec },
  ]);
  if (problem)
    throw new DerivedDeclarationError(
      `"${input.slug}" can't be computed as declared: ${problem}`
    );
  return parsed.spec;
}

/**
 * The heal job's batch (`derived-fields-heal`): recompute up to `limit` due
 * records (a kind that became computed, a term whose date was reached, a
 * recompute that failed). Returns how many were recomputed.
 */
export async function healDerivedFields(
  db: { execute: (q: SQL) => Promise<unknown> },
  limit = 500
): Promise<number> {
  const r = await db.execute(sql`SELECT synap_derived_heal(${limit}) AS n`);
  const rows = (
    Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])
  ) as Array<{ n: number | string }>;
  return Number(rows[0]?.n ?? 0);
}
