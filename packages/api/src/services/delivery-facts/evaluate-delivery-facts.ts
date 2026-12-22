/**
 * The generic evaluator of a declared delivery-fact map (design fa4dc38b,
 * slice BE4): which delivery (event + action) is which fact, read from the
 * map a package declares (`@synap-core/types/delivery-facts`), never from a
 * table in the pod. The pod knows paths, literals, equality, folds and
 * `when`; it names no source and no domain.
 *
 * Fields that read nothing are left out: absent, never null. A fold whose
 * value is outside its table, or a subject that cannot be named, drops the
 * fact (`null`).
 */
import type {
  DeliveryFactMap,
  DeliveryFieldSpec,
} from "@synap-core/types/delivery-facts";

/** One fact a delivery maps to, before the observation door checks it. */
export interface MappedDeliveryFact {
  type: string;
  subjectRef: string;
  subjectType: string;
  occurredAt?: string;
  data: Record<string, unknown>;
}

/** `a.b[0].c` read off a JSON value; `undefined` when any step is missing. */
export function readDeliveryPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const step of path.split(".")) {
    const m = /^([^[\]]+)((?:\[\d+\])*)$/.exec(step);
    if (!m) return undefined;
    cur = (cur as Record<string, unknown> | null | undefined)?.[m[1]!];
    for (const idx of m[2]!.match(/\d+/g) ?? []) {
      cur = Array.isArray(cur) ? cur[Number(idx)] : undefined;
    }
    if (cur === undefined || cur === null) return undefined;
  }
  return cur;
}

const DROP = Symbol("drop");

function readField(payload: unknown, spec: DeliveryFieldSpec): unknown {
  if (typeof spec === "string") return readDeliveryPath(payload, spec);
  if ("const" in spec) return spec.const;
  if ("same" in spec) {
    const [a, b] = spec.same.map((p) => readDeliveryPath(payload, p));
    return a === undefined || b === undefined ? undefined : a === b;
  }
  if ("fold" in spec) {
    const v = readDeliveryPath(payload, spec.fold);
    return typeof v === "string" && Object.hasOwn(spec.map, v)
      ? spec.map[v]
      : undefined;
  }
  if (spec.ifSame) {
    const [a, b] = spec.ifSame.map((p) => readDeliveryPath(payload, p));
    if (a === undefined || a !== b) return undefined;
  }
  const v = readDeliveryPath(payload, spec.path);
  return typeof v === "string" && spec.max !== undefined
    ? v.slice(0, spec.max)
    : v;
}

/**
 * The fact one delivery maps to through `map` (the first matching rule), or
 * null: no rule, a value its fold does not know, or a subject it cannot name.
 */
export function mapDeliveryToFact(
  map: DeliveryFactMap,
  event: string,
  action: string | null,
  payload: unknown
): MappedDeliveryFact | null {
  const rule = map.rules.find(
    (r) =>
      r.event === event &&
      r.action === action &&
      Object.entries(r.when ?? {}).every(
        ([path, value]) => readDeliveryPath(payload, path) === value
      )
  );
  if (!rule) return null;
  const data: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(rule.data)) {
    const v = readField(payload, spec);
    if (v === DROP) return null;
    if (v !== undefined) data[field] = v;
  }
  let unnamed = false;
  const subjectRef = rule.subject.replace(/\{\{([^}]+)\}\}/g, (_, path) => {
    const v = readDeliveryPath(payload, String(path).trim());
    if (typeof v !== "string" && typeof v !== "number") unnamed = true;
    return String(v ?? "");
  });
  if (unnamed) return null;
  const occurredAt = readDeliveryPath(payload, rule.occurredAt);
  return {
    type: rule.fact,
    subjectRef,
    subjectType: rule.subjectType,
    ...(typeof occurredAt === "string" ? { occurredAt } : {}),
    data,
  };
}
