/**
 * ONE SENTENCE of what approving changes, for one request or a group of them:
 * "Marks 44 findings as fixed", "Changes 7 suppliers: phone, city", "Adds 14
 * notes, from one recording". The person approves on this sentence, so it is
 * TRUE or it is not said: what cannot be said gives the kind of request and the
 * count. Pure, in the ambient catalog locale like every reading beside it.
 *
 * It is built from the same reading the page lists (`./fields.ts`), so the two
 * cannot disagree, and never from the agent's own summary: that is what the
 * agent says, a surface shows it as such.
 *
 * Only the kinds that really arrive, or that delete, have a clause of their own;
 * any other takes the general form: its title, then the fields it holds.
 *
 *   - an item the reviewer left out is not counted, nor is one that already
 *     holds the value asked for;
 *   - a record two requests change is counted once;
 *   - what goes is said first, and never folded into "other changes";
 *   - a value is said only when it is a choice, a date, a yes or no
 *     (`FieldRow.sayable`): a free text or a number is never quoted;
 *   - a row a list cut short (`listOmitted`) is said to be large, with the
 *     pod's own count, never by the part of it that is here;
 *   - "can't be undone" only when the pod measured it (`review.removal`).
 */

import { ambientCatalogLocale } from "../../i18n/ambient.js";
import type { Noun } from "../../i18n/index.js";
import { describeCleanupAction } from "../../pod-hygiene/cleanup-pack.js";
import { asRecord, formatFieldLabel } from "../../property-render/index.js";
import {
  nounInSentence,
  nounParams,
  resolveNoun,
  resolveRecordNoun,
} from "../../vocabulary/index.js";
import {
  isItemRejected,
  readDeletePack,
  readItemDispositions,
} from "../item-pack.js";
import { changeT } from "./change-copy.js";
import { withLeftOut } from "./cut-row.js";
import {
  fieldsView,
  isOtherChange,
  operationsIn,
  type FieldGroup,
  type FieldRecord,
  type FieldsRow,
} from "./fields.js";
import { readingKeyOf } from "./registry.js";
import { statusMoveView } from "./status-move.js";
import { proposalSubjectKind, proposalSubjectName } from "./subject.js";
import { proposalHeading } from "./title.js";

/** A request row as the pod lists it (`proposals.list` or `.get`). */
export interface ChangeSentenceRow extends FieldsRow {
  targetType?: string | null;
  targetName?: string | null;
  targetProfileSlug?: string | null;
  agentActorName?: string | null;
  request?: { data?: unknown; summary?: string | null } | null;
  statusMove?: unknown;
  /** What a list left out of the row (`proposals.list`). */
  listOmitted?: unknown;
}

/** One field a change writes, as the sentence needs it. */
interface FieldSet {
  field: string;
  /** Its new value, only when a sentence may say it. */
  value: string | null;
  to: "set" | "status" | "cleared" | "hidden" | "other";
}

/** One thing a request does. */
interface RecordAct {
  do: "add" | "delete" | "change";
  /** null: no kind is known, it is "a record". */
  noun: Noun | null;
  name: string | null;
  count: number;
  /** The record, so that one named twice counts once. */
  id: string | null;
  sets: FieldSet[];
  final: boolean;
}
/** Same `key`: one clause, for `count` in all. */
interface OtherAct {
  do: "other";
  key: string;
  count: number;
  say: (n: number) => string;
}
type Act = RecordAct | OtherAct;

interface Clause {
  text: string;
  count: number;
}

const NAME_MAX = 60;
const NAMED = 3;

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** A name on one line, cut: it is a label, never the record. */
const short = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1)}…` : line;
};

/** A record's kind, by the pod's own word for it when the request holds one. */
const recordNoun = (kind: string | null, name?: string | null): Noun | null =>
  kind && kind.toLowerCase() !== "entity"
    ? resolveRecordNoun(kind, { name })
    : null;

/** "44 findings", or one by its name: "the supplier “Acme”". */
function what(noun: Noun | null, n: number, name?: string | null): string {
  const t = changeT();
  if (n === 1 && name)
    return noun
      ? t("what.named", { ...nounParams(noun), name: short(name) })
      : t("what.namedRecord", { name: short(name) });
  return noun
    ? t("what.count", { n, ...nounParams(noun) })
    : t("what.records", { n });
}

/** The first three, and how many more: "a, b, c and 2 other fields". */
function listed(parts: readonly string[], more: string | null): string {
  const all = more ? [...parts, more] : parts;
  if (all.length < 2) return all[0] ?? "";
  return changeT()("list.and", {
    head: all.slice(0, -1).join(", "),
    last: all[all.length - 1]!,
  });
}

/** The fields a group really changes: nothing that only travels with it. */
function setsOf(group: FieldGroup): FieldSet[] {
  const none = { value: null };
  return [
    ...group.shown.map((r): FieldSet => {
      const field = nounInSentence(r.label);
      if (r.state === "removed") return { field, to: "cleared", ...none };
      const status = /(^|\.)status$/.test(r.path);
      return {
        field,
        to: status ? "status" : "set",
        value: r.sayable ? r.after : null,
      };
    }),
    ...group.withheld
      .filter((w) => w.changes)
      .map((w): FieldSet => ({
        field: nounInSentence(w.label),
        to: "hidden",
        ...none,
      })),
    ...(group.other.some(isOtherChange)
      ? [{ field: changeT()("fields.other"), to: "other" as const, ...none }]
      : []),
  ];
}

/** The fields by name, a cleared or a hidden one said so. */
function fieldNames(sets: readonly FieldSet[]): string {
  const t = changeT();
  const names = [
    ...new Set(
      sets.map(({ field, to }) =>
        to === "cleared"
          ? t("fields.cleared", { field })
          : to === "hidden"
            ? t("fields.hidden", { field })
            : field
      )
    ),
  ];
  const more = names.length - NAMED;
  return more > 0
    ? listed(names.slice(0, NAMED), t("fields.more", { n: more }))
    : names.join(", ");
}

const act = (
  does: RecordAct["do"],
  noun: Noun | null,
  more: Partial<RecordAct> = {}
): RecordAct => ({
  do: does,
  noun,
  name: null,
  id: null,
  count: 1,
  sets: [],
  final: false,
  ...more,
});

const other = (key: string, count: number, say: OtherAct["say"]): OtherAct[] =>
  count > 0 ? [{ do: "other", key, count, say }] : [];

const unread = (count: number): Act[] =>
  other("unread", count, (n) => changeT()("rest.unread", { n }));

function changed(
  group: FieldGroup,
  noun: Noun | null,
  more: Partial<RecordAct>
): RecordAct[] {
  const sets = setsOf(group);
  return sets.length > 0 ? [act("change", noun, { ...more, sets })] : [];
}

/** A set of operations (a capture, an import, a plan), part by part. */
function operationActs(
  records: readonly FieldRecord[],
  ops: readonly Record<string, unknown>[],
  data: unknown
): Act[] {
  const leftOut = new Set(
    records.flatMap((r, i) => (r.leftOut ? [r.ref, `$op${i}`] : []))
  );
  let relations = 0;
  return records.flatMap((r, i): Act[] => {
    const op = ops[i]!;
    const { name } = r;
    if (r.act === "create_relation") {
      // A link is addressed by its own order, and needs both its ends.
      const out =
        isItemRejected(data, `$rel${relations++}`) ||
        [op.sourceRef, op.targetRef].some((ref) => leftOut.has(String(ref)));
      return out ? [] : [act("add", resolveNoun("link"))];
    }
    if (leftOut.has(r.ref)) return [];
    if (r.act === "create_entity") {
      const roles = Array.isArray(op.facets) ? op.facets.length : 0;
      return [
        // One that exists is only pointed at.
        ...(op.existingEntityId
          ? []
          : [act("add", recordNoun(r.kind), { name })]),
        ...(roles > 0
          ? [act("add", resolveNoun("role"), { count: roles })]
          : []),
      ];
    }
    if (r.act === "remove_link") return [act("delete", resolveNoun("link"))];
    const noun = resolveNoun(r.act.slice(r.act.indexOf("_") + 1));
    if (/^(create|define)_/.test(r.act))
      return op.existingProjectId ? [] : [act("add", noun, { name })];
    const changes = r.act.startsWith("update_")
      ? changed(r, r.act === "update_entity" ? null : noun, { name, id: r.id })
      : [];
    // A part with no words here is counted, never left out.
    return changes.length > 0
      ? changes
      : other("more", 1, (n) => changeT()("rest.more", { n }));
  });
}

/** Records filed into a project, or taken out of it; null when unnamed. */
function filed(p: Record<string, unknown>, out: boolean): Act[] | null {
  const project = str(p.projectName);
  if (!project || !Array.isArray(p.entityIds)) return null;
  const kind = str(p.entityKind);
  return other(`${out}:${project}:${kind}`, p.entityIds.length, (n) =>
    changeT()(out ? "do.unfile" : "do.file", {
      what: what(recordNoun(kind), n, str(p.entityName)),
      name: short(project),
    })
  );
}

/** Space writes whose payload IS the fields they set; any other is an act. */
const FIELD_OPERATIONS =
  /^(update_brief|template_update|set_(primary_surface|identity_icon|intelligence_service|extension))$/;

/** What one request does, or null: it then takes the general form. */
function actsOf(row: ChangeSentenceRow, payload: unknown): Act[] | null {
  const p = asRecord(payload) ?? {};
  const target = str(row.targetType) ?? "";
  const stored = str(row.proposalType) ?? "";
  const tail = stored.slice(stored.lastIndexOf(".") + 1);

  const pack = readDeletePack(row.data) ?? readDeletePack(payload);
  if (pack) {
    const word = (kind: string | null) =>
      recordNoun(kind, pack.kinds.find((k) => k.kind === kind)?.name);
    // A list row leaves the records out and keeps their counts: those the
    // reviewer kept come off the total, their kind is not known.
    const kept = Object.keys(readItemDispositions(row.data)).filter((ref) =>
      isItemRejected(row.data, ref)
    ).length;
    if (pack.items.length === 0 && kept > 0) {
      const only = pack.kinds.length === 1 ? pack.kinds[0]!.kind : null;
      return [act("delete", word(only), { count: pack.total - kept })];
    }
    return [
      ...(pack.items.length === 0
        ? pack.kinds.map((k) => act("delete", word(k.kind), { count: k.count }))
        : pack.items
            .filter((i) => !isItemRejected(row.data, i.ref))
            .map((i) =>
              act("delete", word(i.kind), { id: i.ref, name: i.name })
            )),
      ...unread(pack.unreadable),
    ];
  }

  const view = fieldsView(row, payload);
  if (tail === "cleanup_pack" || tail === "update_pack") {
    if (!view || view.records.length + view.unreadable === 0) return null;
    return [
      ...view.records
        .filter((r) => !r.leftOut)
        .flatMap((r): Act[] =>
          tail === "update_pack"
            ? changed(r, recordNoun(r.kind), { name: r.name, id: r.id })
            : other(r.act, 1, (n) =>
                nounInSentence(describeCleanupAction(r.act as never, n))
              )
        ),
      ...unread(view.unreadable),
    ];
  }
  const operations = operationsIn(row, payload);
  if (operations && view)
    return operationActs(view.records, operations, row.data);

  const kind = target
    ? proposalSubjectKind({ ...row, targetType: target }, payload)
    : null;
  const wordFor = (k: string | null) =>
    target === "entity" ? recordNoun(k) : k ? resolveNoun(k) : null;
  const noun = wordFor(kind);
  const it = {
    name: proposalSubjectName(row, payload),
    id: str(row.targetId),
  };
  if (tail === "transition") {
    const move = statusMoveView(row.statusMove);
    if (!move) return null;
    // It moved meanwhile and approving does nothing: said instead.
    const since = move.movedSince;
    if (since && !since.applies)
      return other(`stale:${it.id}`, 1, () => since.line);
    const field = nounInSentence(formatFieldLabel("status"));
    const sets = [{ field, to: "status" as const, value: move.to.label }];
    return [act("change", noun, { ...it, sets })];
  }
  if (tail === "file_entities") return filed(p, false);
  if (target === "link" && tail === "delete" && p.entityIds)
    return filed(p, true);
  if (stored === "capability.enable" && Array.isArray(p.skillIds)) {
    const tools = Array.isArray(p.toolIds) ? p.toolIds.length : 0;
    const name = str(p.targetName) ?? it.name;
    if (!name) return null;
    return other(`enable:${name}`, p.skillIds.length + tools, (n) =>
      changeT()("do.enableIn", {
        what: what(resolveNoun("tool"), n),
        name: short(name),
      })
    );
  }

  // `update` or `entity.update`, never another door's "x.update".
  const plain = stored === tail || stored === `${target}.${tail}`;
  if (!plain || target === "capability" || target === "share") return null;
  // A title that already says more than the verb and the thing (a goal that
  // moves, a copy sent to somebody) is the sentence.
  const own = proposalHeading(row, payload);
  if (!own.generic && !own.setsProperties) return null;
  if (tail === "delete" || tail === "purge") {
    const removal = asRecord(asRecord(row.review)?.removal);
    const gone = str(removal?.kind);
    return [
      act("delete", gone ? wordFor(gone) : noun, {
        id: it.id,
        name: str(removal?.name) ?? it.name,
        final: tail === "purge" || removal?.recoverable === false,
      }),
    ];
  }
  if (tail === "create") return [act("add", noun, { name: it.name })];
  if (tail !== "update" || !view) return null;
  if (p.operation && !FIELD_OPERATIONS.test(String(p.operation))) return null;
  const acts = [...changed(view, noun, it), ...unread(view.unreadable)];
  return acts.length > 0 ? acts : null;
}

/** Records counted once each, whatever number of requests name them. */
function counted(acts: readonly RecordAct[]): number {
  const ids = new Set(acts.flatMap((a) => a.id ?? []));
  return ids.size + acts.reduce((n, a) => n + (a.id ? 0 : a.count), 0);
}

const nameOf = (acts: readonly RecordAct[]): string | null =>
  acts.find((a) => a.name)?.name ?? null;

const by = <T>(items: readonly T[], key: (item: T) => string): T[][] => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.values()];
};

const byNoun = (acts: readonly RecordAct[]) =>
  by(acts, (a) => a.noun?.one ?? "");

/** "adds 3 notes, 2 tasks and 1 other record". */
function countClause(
  verb: "add" | "delete",
  acts: readonly RecordAct[],
  undoneSaid = false
): Clause[] {
  if (acts.length === 0) return [];
  const t = changeT();
  const kinds = byNoun(acts)
    .map((g) => ({ noun: g[0]!.noun, n: counted(g), name: nameOf(g) }))
    .sort((a, b) => b.n - a.n);
  const rest = kinds.slice(NAMED).reduce((n, k) => n + k.n, 0);
  const things = listed(
    kinds.slice(0, NAMED).map((k) => what(k.noun, k.n, k.name)),
    rest > 0 ? t("what.others", { n: rest }) : null
  );
  const count = kinds.reduce((n, k) => n + k.n, 0);
  const text = t(verb === "add" ? "do.add" : "do.delete", { what: things });
  const final = counted(acts.filter((a) => a.final));
  if (final === 0 || undoneSaid) return [{ text, count }];
  return [
    {
      count,
      text:
        final === count
          ? t("after.final", { text })
          : t("after.finalSome", { text, n: final }),
    },
  ];
}

/** Changes that all do the same to one field, or several that do not. */
function changeClause(acts: readonly RecordAct[]): Clause {
  const t = changeT();
  const count = counted(acts);
  const things = what(acts[0]!.noun, count, nameOf(acts));
  const sets = acts.flatMap((a) => a.sets);
  const { field, to, value } = sets[0]!;
  const one = sets.every((s) => s.field === field && s.to === to);
  const same = one && sets.every((s) => s.value === value);
  const say = (): string => {
    if (same && value !== null)
      return to === "status"
        ? t("do.mark", {
            what: things,
            status:
              ambientCatalogLocale() === "en" ? nounInSentence(value) : value,
          })
        : t("do.set", { field, value, what: things });
    if (one && to === "cleared") return t("do.clear", { field, what: things });
    if (one && (to === "set" || to === "status"))
      return t("do.changeOne", { field, what: things });
    return t("do.change", { what: things, fields: fieldNames(sets) });
  };
  return { count, text: say() };
}

/** A kind's changes: each value apart when there are two at most. */
function changeClauses(acts: readonly RecordAct[]): Clause[] {
  return byNoun(acts).flatMap((ofKind) => {
    const groups = by(ofKind, (a) => JSON.stringify(a.sets));
    const apart =
      groups.length <= 2 &&
      groups.every(([a]) => a!.sets.length === 1 && a!.sets[0]!.value !== null);
    return apart ? groups.map(changeClause) : [changeClause(ofKind)];
  });
}

/** The one file every request here was read from, or null. */
function oneSource(
  rows: readonly ChangeSentenceRow[]
): "recording" | "file" | null {
  const files = rows.map((r) => asRecord(asRecord(r.data)?.sourceFile));
  const first = files[0];
  const id = str(first?.documentId);
  if (!id || files.some((f) => f?.documentId !== id)) return null;
  return str(first?.mimeType)?.startsWith("audio/") ? "recording" : "file";
}

const payloadOf = (row: ChangeSentenceRow): unknown =>
  row.request?.data ?? asRecord(asRecord(row.data)?.data) ?? row.data;

const capitalised = (text: string): string =>
  text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** The general form: its title, then the fields it holds when that says little. */
function general(asListed: ChangeSentenceRow): string {
  const { row, whole, parts } = withLeftOut(asListed);
  const payload = payloadOf(row);
  const { heading, generic } = proposalHeading(row, payload);
  if (!whole)
    return parts === null
      ? changeT()("rest.cut", { what: heading })
      : changeT()("rest.large", { what: heading, n: parts });
  const view = generic ? fieldsView(row, payload) : null;
  const sets = view ? setsOf(view) : [];
  return sets.length > 0
    ? changeT()("rest.general", { what: heading, fields: fieldNames(sets) })
    : heading;
}

/**
 * The name of the one record each request is about, in order, when ALL of them
 * make the same change to it and the group's sentence says that change whole
 * ("Changes 11 suppliers: phone, city"): a list under that sentence then needs
 * the names only. null when one differs, is cut short, or has no name.
 */
export function sameChange(
  rows: readonly ChangeSentenceRow[]
): string[] | null {
  const names: string[] = [];
  let first: string | null = null;
  for (const row of rows) {
    const acts =
      row.listOmitted === undefined ? actsOf(row, payloadOf(row)) : null;
    const [only] = acts ?? [];
    if (acts?.length !== 1 || !only || only.do === "other" || !only.name)
      return null;
    const change = JSON.stringify([
      only.do,
      only.noun?.one ?? null,
      only.count,
      only.final,
      only.sets,
    ]);
    if (first !== null && change !== first) return null;
    first = change;
    names.push(only.name);
  }
  return names.length > 0 ? names : null;
}

/**
 * What approving ALL of these does, in one sentence with no full stop. One row
 * for a request, several for a job's. Pass each row as the pod lists it.
 * `undoneSaid`: the page says "can't be undone" itself, right beside it.
 */
export function changeSentence(
  rows: readonly ChangeSentenceRow[],
  { undoneSaid = false }: { undoneSaid?: boolean } = {}
): string {
  const t = changeT();
  const acts: Act[] = [];
  const unsaid: ChangeSentenceRow[] = [];
  for (const asListed of rows) {
    const { row, whole } = withLeftOut(asListed);
    const does = whole ? actsOf(row, payloadOf(row)) : null;
    if (does) acts.push(...does);
    else unsaid.push(asListed);
  }
  if (rows.length === 1 && unsaid.length === 1) return general(rows[0]!);

  const ofRecord = (verb: RecordAct["do"]) =>
    acts.filter((a): a is RecordAct => a.do === verb);
  const others = acts.filter((a): a is OtherAct => a.do === "other");
  const source = unsaid.length === 0 ? oneSource(rows) : null;
  const clauses: Clause[] = [
    ...countClause("delete", ofRecord("delete"), undoneSaid),
    ...countClause("add", ofRecord("add")).map(({ text, count }) => ({
      count,
      text: source ? t(`after.${source}`, { text }) : text,
    })),
    ...changeClauses(ofRecord("change")),
    ...by(others, (a) => a.key).map((group) => {
      const count = group.reduce((n, a) => n + a.count, 0);
      return { count, text: group[0]!.say(count) };
    }),
    ...by(unsaid, readingKeyOf).map((group) => {
      const [{ targetType, proposalType }] = group as [ChangeSentenceRow];
      const kind = proposalHeading({ targetType, proposalType }, null).heading;
      const n = group.length;
      return {
        count: n,
        text: t("rest.requests", {
          n,
          what: n === 1 ? general(group[0]!) : kind,
        }),
      };
    }),
  ];
  if (clauses.length === 0) return capitalised(t("rest.nothing"));
  const more = clauses.slice(NAMED).reduce((n, c) => n + c.count, 0);
  return capitalised(
    [
      ...clauses.slice(0, NAMED).map((c) => c.text),
      ...(more > 0 ? [t("rest.more", { n: more })] : []),
    ].join("; ")
  );
}
