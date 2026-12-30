/**
 * @synap-core/types/derived — COMPUTED FIELDS: a field the pod keeps itself.
 *
 * Founder decisions D4-D6 (29 Dec 2026, pod document df4792f8, gap 2): a
 * computed value is STORED in `entities.properties` and kept up to date by the
 * pod inside the one write door (migration 0620); nobody else writes it. A
 * declaration is a CLOSED union, never an expression: there is no formula
 * language, so no parser of user text, no injection and no performance cliff.
 *
 *  - ACROSS records: `sum`, `count`, `min`, `max` or `latest` of a field over
 *    the records of one kind that point at this one through one of their
 *    link fields (`entity_id`), optionally only those whose fields hold given
 *    values (`where`). A payment names its invoice: the invoice's
 *    `amount-paid` is the sum of its payments.
 *  - SAME record: `add`, `subtract` or `greatest` of fields of the record
 *    itself. A term may count only UNTIL a date field of the record is
 *    reached (a holdback is owed back only once it is released).
 *
 * Amounts are numbers (integer minor units by convention, D6) beside a
 * currency field the declaration may name: a sum over a record in another
 * currency gives no number, never a wrong one.
 *
 * When a field BECOMES computed, the value each record held is never lost:
 * `keepPrevious` names a plain field of the same kind it is copied into (only
 * where that field is empty), so a declaration can still read it.
 *
 * Who reads this module: the catalog validator (synap-app), the pod's define
 * door (`PropertyDefRepository`), the write door's refusal, the hidden-field
 * mask. The SQL engine (0620) evaluates the same shapes; its pglite test pins
 * both to the same fixtures.
 *
 * LEAF subpath: no zod, no drizzle.
 */

/** Ops over the records that point at this one. */
export const DERIVED_ACROSS_OPS = [
  "sum",
  "count",
  "min",
  "max",
  "latest",
] as const;
export type DerivedAcrossOp = (typeof DERIVED_ACROSS_OPS)[number];

/** Ops over fields of the same record. */
export const DERIVED_ROW_OPS = ["add", "subtract", "greatest"] as const;
export type DerivedRowOp = (typeof DERIVED_ROW_OPS)[number];

export const DERIVED_OPS = [...DERIVED_ACROSS_OPS, ...DERIVED_ROW_OPS] as const;
export type DerivedOp = (typeof DERIVED_OPS)[number];

/**
 * How many computed fields may chain (a computed field reading a computed
 * field reading …). Attio stops at 3; so does the pod.
 */
export const DERIVED_MAX_DEPTH = 3;
/** Terms of one same-record op. */
export const DERIVED_MAX_TERMS = 8;
/** Fields one `where` may test, and values per field. */
export const DERIVED_MAX_WHERE_FIELDS = 4;
export const DERIVED_MAX_WHERE_VALUES = 20;

/** A value a `where` admits; `null` matches an empty field. */
export type DerivedWhereValue = string | number | boolean | null;

/** The currency rule of an amount over other records. */
export interface DerivedCurrency {
  /** This record's currency field. */
  field: string;
  /** The other records' currency field. */
  from: string;
}

export interface DerivedAcrossSpec {
  op: DerivedAcrossOp;
  /** The kind of the records read (its slug). */
  kind: string;
  /** Their link field (`entity_id`) that names this record. */
  link: string;
  /** The field read: a number (`sum`, `min`, `max`), any value (`latest`). Not for `count`. */
  field?: string;
  /** Only records whose field holds one of the values (all fields must match). */
  where?: Record<string, DerivedWhereValue[]>;
  /** `latest` only: their date field that orders them (default: when made). */
  by?: string;
  /** `sum`, `min`, `max` only: no number when a record is in another currency. */
  currency?: DerivedCurrency;
  keepPrevious?: string;
}

/** A field of the same record, or one counted only until a date is reached. */
export type DerivedTerm = string | { field: string; until?: string };

export type DerivedRowSpec =
  | { op: "add" | "greatest"; of: DerivedTerm[]; keepPrevious?: string }
  | {
      op: "subtract";
      from: DerivedTerm;
      minus: DerivedTerm[];
      keepPrevious?: string;
    };

export type DerivedSpec = DerivedAcrossSpec | DerivedRowSpec;

export function isAcrossSpec(spec: DerivedSpec): spec is DerivedAcrossSpec {
  return (DERIVED_ACROSS_OPS as readonly string[]).includes(spec.op);
}

/** A problem with a declaration: where, and what to change. */
export interface DerivedProblem {
  path: string;
  message: string;
}

const SLUG_RE = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function slugProblem(
  value: unknown,
  path: string,
  what: string
): DerivedProblem[] {
  return typeof value === "string" && SLUG_RE.test(value)
    ? []
    : [{ path, message: `${what} must be a field or kind name.` }];
}

function termProblems(term: unknown, path: string): DerivedProblem[] {
  if (typeof term === "string") return slugProblem(term, path, "A term");
  if (!isRecord(term))
    return [{ path, message: "A term is a field name or { field, until }." }];
  const extra = Object.keys(term).filter((k) => k !== "field" && k !== "until");
  return [
    ...slugProblem(term.field, `${path}.field`, "field"),
    ...(term.until === undefined
      ? []
      : slugProblem(term.until, `${path}.until`, "until")),
    ...extra.map((k) => ({
      path: `${path}.${k}`,
      message: `"${k}" is not part of a term (field, until).`,
    })),
  ];
}

const ACROSS_KEYS = new Set([
  "op",
  "kind",
  "link",
  "field",
  "where",
  "by",
  "currency",
  "keepPrevious",
]);
const ROW_KEYS: Record<DerivedRowOp, ReadonlySet<string>> = {
  add: new Set(["op", "of", "keepPrevious"]),
  greatest: new Set(["op", "of", "keepPrevious"]),
  subtract: new Set(["op", "from", "minus", "keepPrevious"]),
};

/**
 * THE parser: a stored or authored declaration, checked for shape. Fields are
 * names here; whether they exist on the kinds is the caller's to check (the
 * catalog validator knows the template, the pod knows its schema).
 */
export function parseDerivedSpec(
  raw: unknown,
  path = "derived"
): { ok: true; spec: DerivedSpec } | { ok: false; problems: DerivedProblem[] } {
  if (!isRecord(raw))
    return {
      ok: false,
      problems: [
        {
          path,
          message: "A computed field is declared as an object with an op.",
        },
      ],
    };
  const op = raw.op;
  if (
    typeof op !== "string" ||
    !(DERIVED_OPS as readonly string[]).includes(op)
  )
    return {
      ok: false,
      problems: [
        {
          path: `${path}.op`,
          message: `op must be one of ${DERIVED_OPS.join(", ")}. There is no free formula.`,
        },
      ],
    };
  const problems: DerivedProblem[] = [];
  const allowed = (DERIVED_ACROSS_OPS as readonly string[]).includes(op)
    ? ACROSS_KEYS
    : ROW_KEYS[op as DerivedRowOp];
  for (const k of Object.keys(raw))
    if (!allowed.has(k))
      problems.push({
        path: `${path}.${k}`,
        message: `"${k}" is not part of a ${op} declaration (${[...allowed].join(", ")}).`,
      });
  if (raw.keepPrevious !== undefined)
    problems.push(
      ...slugProblem(raw.keepPrevious, `${path}.keepPrevious`, "keepPrevious")
    );

  if ((DERIVED_ACROSS_OPS as readonly string[]).includes(op)) {
    problems.push(...slugProblem(raw.kind, `${path}.kind`, "kind"));
    problems.push(...slugProblem(raw.link, `${path}.link`, "link"));
    if (op === "count") {
      if (raw.field !== undefined)
        problems.push({
          path: `${path}.field`,
          message: "count reads no field: remove it.",
        });
    } else problems.push(...slugProblem(raw.field, `${path}.field`, "field"));
    if (raw.by !== undefined) {
      if (op !== "latest")
        problems.push({
          path: `${path}.by`,
          message: "by orders latest only.",
        });
      else problems.push(...slugProblem(raw.by, `${path}.by`, "by"));
    }
    if (raw.currency !== undefined) {
      if (op === "count" || op === "latest")
        problems.push({
          path: `${path}.currency`,
          message: "currency applies to sum, min and max.",
        });
      else if (!isRecord(raw.currency))
        problems.push({
          path: `${path}.currency`,
          message: "currency is { field, from }.",
        });
      else {
        problems.push(
          ...slugProblem(
            raw.currency.field,
            `${path}.currency.field`,
            "currency.field"
          )
        );
        problems.push(
          ...slugProblem(
            raw.currency.from,
            `${path}.currency.from`,
            "currency.from"
          )
        );
      }
    }
    if (raw.where !== undefined) {
      if (!isRecord(raw.where))
        problems.push({
          path: `${path}.where`,
          message: "where maps a field to the values it may hold.",
        });
      else {
        const entries = Object.entries(raw.where);
        if (entries.length === 0 || entries.length > DERIVED_MAX_WHERE_FIELDS)
          problems.push({
            path: `${path}.where`,
            message: `where tests 1 to ${DERIVED_MAX_WHERE_FIELDS} fields.`,
          });
        for (const [k, vals] of entries) {
          problems.push(...slugProblem(k, `${path}.where.${k}`, "A where key"));
          if (
            !Array.isArray(vals) ||
            vals.length === 0 ||
            vals.length > DERIVED_MAX_WHERE_VALUES ||
            vals.some(
              (v) =>
                v !== null &&
                typeof v !== "string" &&
                typeof v !== "boolean" &&
                !(typeof v === "number" && Number.isFinite(v))
            )
          )
            problems.push({
              path: `${path}.where.${k}`,
              message: `where.${k} is a list of 1 to ${DERIVED_MAX_WHERE_VALUES} values (text, number, true/false or null for empty).`,
            });
        }
      }
    }
  } else if (op === "subtract") {
    problems.push(...termProblems(raw.from, `${path}.from`));
    if (
      !Array.isArray(raw.minus) ||
      raw.minus.length === 0 ||
      raw.minus.length > DERIVED_MAX_TERMS
    )
      problems.push({
        path: `${path}.minus`,
        message: `minus is a list of 1 to ${DERIVED_MAX_TERMS} terms.`,
      });
    else
      raw.minus.forEach((t, i) =>
        problems.push(...termProblems(t, `${path}.minus[${i}]`))
      );
  } else {
    if (
      !Array.isArray(raw.of) ||
      raw.of.length < 1 ||
      raw.of.length > DERIVED_MAX_TERMS
    )
      problems.push({
        path: `${path}.of`,
        message: `of is a list of 1 to ${DERIVED_MAX_TERMS} terms.`,
      });
    else
      raw.of.forEach((t, i) =>
        problems.push(...termProblems(t, `${path}.of[${i}]`))
      );
  }
  return problems.length
    ? { ok: false, problems }
    : { ok: true, spec: raw as unknown as DerivedSpec };
}

/** The field a term reads, and the date it is counted until. */
export function termField(term: DerivedTerm): {
  field: string;
  until?: string;
} {
  return typeof term === "string" ? { field: term } : term;
}

/** The terms of a same-record op, in order (`from` first). */
export function rowTerms(spec: DerivedRowSpec): DerivedTerm[] {
  return spec.op === "subtract" ? [spec.from, ...spec.minus] : spec.of;
}

/**
 * Every `kind.field` a declaration on `kind` reads: what it is computed from.
 * The hidden-field rule and the cycle check both read this list.
 * (`keepPrevious` is written once, at conversion, never read: not an input.)
 */
export function derivedInputs(kind: string, spec: DerivedSpec): string[] {
  const out = new Set<string>();
  if (isAcrossSpec(spec)) {
    out.add(`${spec.kind}.${spec.link}`);
    if (spec.field) out.add(`${spec.kind}.${spec.field}`);
    if (spec.by) out.add(`${spec.kind}.${spec.by}`);
    for (const k of Object.keys(spec.where ?? {})) out.add(`${spec.kind}.${k}`);
    if (spec.currency) {
      out.add(`${kind}.${spec.currency.field}`);
      out.add(`${spec.kind}.${spec.currency.from}`);
    }
  } else {
    for (const t of rowTerms(spec)) {
      const { field, until } = termField(t);
      out.add(`${kind}.${field}`);
      if (until) out.add(`${kind}.${until}`);
    }
  }
  return [...out];
}

/** One computed field of a schema: its kind, its slug, its declaration. */
export interface DerivedField {
  kind: string;
  field: string;
  spec: DerivedSpec;
}

/**
 * A computed field that reads itself, through any chain, or a chain longer
 * than {@link DERIVED_MAX_DEPTH}: the problem in words, or null. Refused when
 * the field is declared (catalog validator, pod define door), never found at
 * write time.
 */
export function derivedGraphProblem(
  fields: readonly DerivedField[]
): string | null {
  const byKey = new Map(fields.map((f) => [`${f.kind}.${f.field}`, f]));
  const depth = new Map<string, number>();
  const visiting: string[] = [];
  const visit = (key: string): number | string => {
    const f = byKey.get(key);
    if (!f) return 0;
    const known = depth.get(key);
    if (known !== undefined) return known;
    const at = visiting.indexOf(key);
    if (at >= 0)
      return `${[...visiting.slice(at), key].join(" → ")} reads itself: a computed field can't read its own value.`;
    visiting.push(key);
    let d = 1;
    for (const input of derivedInputs(f.kind, f.spec)) {
      if (input === key)
        return `${key} reads itself: a computed field can't read its own value.`;
      const r = visit(input);
      if (typeof r === "string") return r;
      d = Math.max(d, r + 1);
    }
    visiting.pop();
    depth.set(key, d);
    return d;
  };
  for (const key of byKey.keys()) {
    const r = visit(key);
    if (typeof r === "string") return r;
    if (r > DERIVED_MAX_DEPTH)
      return `${key} reads a chain of ${r} computed fields: at most ${DERIVED_MAX_DEPTH} may chain.`;
  }
  return null;
}

/**
 * HIDDEN INPUTS STAY HIDDEN: `hidden` (`kind.field`, a team role's
 * `cannotSee`) plus every computed field that reads a hidden field, through
 * any chain. A role that cannot see `invoice.amount` cannot see
 * `invoice.balance`, which would tell it.
 */
export function hiddenWithDerived(
  hidden: ReadonlySet<string>,
  fields: readonly DerivedField[]
): Set<string> {
  const out = new Set(hidden);
  if (out.size === 0) return out;
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of fields) {
      const key = `${f.kind}.${f.field}`;
      if (out.has(key)) continue;
      if (derivedInputs(f.kind, f.spec).some((i) => out.has(i))) {
        out.add(key);
        grew = true;
      }
    }
  }
  return out;
}

/** The sentence a refused write says. */
export function derivedWriteRefusal(field: string, spec: DerivedSpec): string {
  const from = isAcrossSpec(spec)
    ? `the ${spec.kind} records that point at it`
    : rowTerms(spec)
        .map((t) => termField(t).field)
        .join(", ");
  return `"${field}" is computed by the pod from ${from}: it can't be written. Change what it is computed from instead.`;
}
