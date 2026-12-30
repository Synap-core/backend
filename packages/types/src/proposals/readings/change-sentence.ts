/**
 * ONE SENTENCE of what approving changes, for one request or a group of them:
 * "Marks 44 findings as fixed", "Changes 7 suppliers: Phone, City", "Adds 14
 * notes, from one recording". The person approves on this sentence, so it is
 * TRUE or it is not said: what cannot be said gives the kind of request and the
 * count. Pure, in the ambient catalog locale like every reading beside it.
 *
 * It is built from the same reading the page lists (`./fields.ts`), so the two
 * cannot disagree, and never from the agent's own summary: that is what the
 * agent says, a surface shows it as such.
 *
 *   - an item the reviewer left out is not counted, nor is one that already
 *     holds the value asked for;
 *   - a record two requests change is counted once;
 *   - what goes is said first, and never folded into "other changes";
 *   - "can't be undone" only when the pod measured it (`review.removal`).
 */

import { ambientCatalogLocale } from "../../i18n/ambient.js";
import { asRecord, formatFieldLabel } from "../../property-render/index.js";
import {
  nounInSentence,
  nounParams,
  resolveNoun,
} from "../../vocabulary/index.js";
import type {
  CleanupPackAction,
  LegacyCleanupPackAction,
} from "../../pod-hygiene/cleanup-pack.js";
import { reviewToolRun } from "../capability-run.js";
import { isItemRejected, readDeletePack } from "../item-pack.js";
import { changeT } from "./change-copy.js";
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
}

/** One field a change writes, as the sentence needs it. */
interface FieldSet {
  /** The field's name in a list ("City", "Phone (cleared)"). */
  label: string;
  field: string;
  /** Its whole new value, when a sentence may say it. */
  value: string | null;
  cleared: boolean;
  status: boolean;
}

/** One thing a request does. */
type Act =
  | {
      do: "add" | "delete" | "change";
      kind: string | null;
      name: string | null;
      count: number;
      /** The record, so that one named twice counts once. */
      id: string | null;
      sets: FieldSet[];
      final?: boolean;
    }
  /** Same `key`: one clause, for `count` in all. */
  | { do: "other"; key: string; count: number; say: (n: number) => string };

type RecordAct = Extract<Act, { do: "add" | "delete" | "change" }>;

const VALUE_MAX = 60;
const TEXT_MAX = 120;
const FIELDS_NAMED = 3;
const CLAUSES = 3;

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

const cut = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** The generic base kind names nothing: a record is then "a record". */
const kindOf = (kind: string | null): string | null =>
  kind && kind.toLowerCase() !== "entity" ? kind : null;

const nounOf = (kind: string) => nounParams(resolveNoun(kind));

/** "44 findings", or one by its name: "the supplier “Acme”". */
function what(kind: string | null, n: number, name?: string | null): string {
  const t = changeT();
  const k = kindOf(kind);
  if (n === 1 && name)
    return k
      ? t("what.named", { ...nounOf(k), name: cut(name, VALUE_MAX) })
      : t("what.namedRecord", { name: cut(name, VALUE_MAX) });
  return k ? t("what.count", { n, ...nounOf(k) }) : t("what.records", { n });
}

function listed(parts: readonly string[]): string {
  if (parts.length < 2) return parts[0] ?? "";
  return changeT()("list.and", {
    head: parts.slice(0, -1).join(", "),
    last: parts[parts.length - 1]!,
  });
}

/** The fields a group really changes: nothing that only travels with it. */
function setsOf(group: FieldGroup): FieldSet[] {
  const t = changeT();
  const other = group.other.some(isOtherChange);
  const none = { value: null, cleared: false, status: false };
  return [
    ...group.shown.map((r): FieldSet => {
      const cleared = r.state === "removed";
      const field = nounInSentence(r.label);
      const whole = r.exact && r.after !== null && !r.after.includes("\n");
      return {
        label: cleared ? t("fields.cleared", { field }) : field,
        field,
        value:
          !cleared && whole && r.after!.length <= VALUE_MAX ? r.after : null,
        cleared,
        status: r.choice && /(^|\.)status$/.test(r.path),
      };
    }),
    ...group.withheld
      .filter((w) => w.changes)
      .map((w) => {
        const field = nounInSentence(w.label);
        return { label: t("fields.hidden", { field }), field, ...none };
      }),
    ...(other
      ? [{ label: t("fields.other"), field: t("fields.other"), ...none }]
      : []),
  ];
}

const changeOf = (
  r: Pick<FieldRecord, "id" | "kind" | "name"> & FieldGroup
): RecordAct[] => {
  const sets = setsOf(r);
  return sets.length > 0
    ? [
        {
          do: "change",
          kind: r.kind,
          name: r.name,
          id: r.id,
          count: 1,
          sets,
        },
      ]
    : [];
};

const add = (
  kind: string | null,
  name: string | null,
  count = 1
): RecordAct => ({ do: "add", kind, name, count, id: null, sets: [] });

const unread = (count: number): Act[] =>
  count > 0
    ? [
        {
          do: "other",
          key: "unread",
          count,
          say: (n) => changeT()("rest.unread", { n }),
        },
      ]
    : [];

/** The kind of thing an operation is on, by the words of its own name. */
const operationKind = (op: string): string => op.slice(op.indexOf("_") + 1);

/** A set of operations (a capture, an import, a plan). */
function graphActs(
  records: readonly FieldRecord[],
  ops: readonly Record<string, unknown>[],
  data: unknown
): Act[] {
  const leftOut = new Set(records.filter((r) => r.leftOut).map((r) => r.ref));
  records.forEach((r, i) => r.leftOut && leftOut.add(`$op${i}`));
  let relations = 0;
  return records.flatMap((r, i): Act[] => {
    const op = ops[i] ?? {};
    if (r.act === "create_relation") {
      // A link is addressed by its own order, and needs both its ends.
      const out =
        isItemRejected(data, `$rel${relations++}`) ||
        [op.sourceRef, op.targetRef].some((ref) => leftOut.has(String(ref)));
      return out ? [] : [add("link", null)];
    }
    if (leftOut.has(r.ref)) return [];
    if (r.act === "create_entity") {
      const roles = Array.isArray(op.facets) ? op.facets.length : 0;
      return [
        // One that exists is only pointed at.
        ...(op.existingEntityId ? [] : [add(r.kind, r.name)]),
        ...(roles > 0 ? [add("role", null, roles)] : []),
      ];
    }
    if (r.act === "update_entity") return changeOf(r);
    if (r.act === "define_kind") return [add("kind", r.name)];
    if (r.act === "remove_link")
      return [
        {
          do: "delete",
          kind: "link",
          name: null,
          count: 1,
          id: null,
          sets: [],
        },
      ];
    if (r.act.startsWith("create_"))
      return op.existingProjectId ? [] : [add(operationKind(r.act), r.name)];
    if (r.act.startsWith("update_")) {
      const does = changeOf({ ...r, kind: operationKind(r.act) });
      if (does.length > 0) return does;
    }
    // A part with no words here is counted, never left out.
    return [
      {
        do: "other",
        key: "more",
        count: 1,
        say: (n) => changeT()("rest.more", { n }),
      },
    ];
  });
}

/** One clause of its own, whose count is things of the same sort. */
const other = (key: string, say: (n: number) => string, count = 1): Act[] => [
  { do: "other", key, count, say },
];

/** Records filed into a project, or taken out of it. */
function filingActs(p: Record<string, unknown>, out: boolean): Act[] | null {
  if (!Array.isArray(p.entityIds) || p.entityIds.length === 0) return null;
  const kind = str(p.entityKind);
  const project = str(p.projectName);
  const place = str(p.projectId) ?? str(p.toId) ?? "";
  const say = (n: number) => {
    const t = changeT();
    const things = what(kind, n, str(p.entityName));
    return project
      ? t(out ? "do.unfile" : "do.file", { what: things, name: project })
      : t(out ? "do.unfileUnnamed" : "do.fileUnnamed", { what: things });
  };
  return other(`file:${out}:${place}:${kind}`, say, p.entityIds.length);
}

const INSTALL_ACTS = ["install", "update", "verify", "remove"] as const;

function removalActs(
  row: ChangeSentenceRow,
  payload: unknown,
  kind: string,
  forGood: boolean
): Act[] {
  const removal = asRecord(asRecord(row.review)?.removal);
  return [
    {
      do: "delete",
      kind: str(removal?.kind) ?? kind,
      name: str(removal?.name) ?? proposalSubjectName(row, payload),
      id: str(row.targetId),
      count: 1,
      sets: [],
      final: forGood || removal?.recoverable === false,
    },
  ];
}

/** Space writes whose payload IS the fields they set; any other is an act. */
const FIELD_OPERATIONS =
  /^(update_brief|template_update|set_(primary_surface|identity_icon|intelligence_service|extension))$/;

/** What one request does, or null when it cannot be said truthfully. */
function actsOf(row: ChangeSentenceRow, payload: unknown): Act[] | null {
  const p = asRecord(payload) ?? {};
  const target = str(row.targetType) ?? "";
  const stored = str(row.proposalType) ?? "";
  const tail = stored.slice(stored.lastIndexOf(".") + 1);
  // `update` or `entity.update`, never another door's "x.update".
  const plain = stored === tail || stored === `${target}.${tail}`;
  const kind = target
    ? proposalSubjectKind({ ...row, targetType: target }, payload)
    : "";
  const name = proposalSubjectName(row, payload);
  const targetId = str(row.targetId);

  const removed = readDeletePack(row.data) ?? readDeletePack(payload);
  if (removed) {
    const kept = removed.items.filter((i) => !isItemRejected(row.data, i.ref));
    const counts =
      removed.items.length > 0
        ? kept.map((i) => ({ ...i, count: 1 }))
        : removed.kinds.map((k) => ({ ...k, ref: null, name: null }));
    return [
      ...counts.map((c): Act => ({
        do: "delete",
        kind: c.kind,
        name: c.name,
        id: c.ref,
        count: c.count,
        sets: [],
      })),
      ...unread(removed.unreadable),
    ];
  }

  const view = fieldsView(row, payload);
  if (tail === "cleanup_pack" || tail === "update_pack") {
    if (!view || view.records.length + view.unreadable === 0) return null;
    const kept = view.records.filter((r) => !r.leftOut);
    return [
      ...kept.flatMap((r): Act[] => {
        if (tail === "update_pack") return changeOf(r);
        const act = r.act as CleanupPackAction | LegacyCleanupPackAction;
        const noun = nounOf(CLEANUP_NOUN[act] ?? r.kind ?? "entity");
        return other(`cleanup:${act}`, (n) =>
          changeT()(`cleanup.${act}`, { n, ...noun })
        );
      }),
      ...unread(view.unreadable),
    ];
  }

  const operations = operationsIn(row, payload);
  if (operations && view) return graphActs(view.records, operations, row.data);

  if (tail === "transition") {
    const move = statusMoveView(row.statusMove);
    if (!move) return null;
    // It moved meanwhile and approving does nothing: said instead.
    if (move.movedSince && !move.movedSince.applies)
      return other(`stale:${targetId}`, () => move.movedSince!.line);
    const status = move.to.label;
    const field = nounInSentence(formatFieldLabel("status"));
    return [
      {
        do: "change",
        kind,
        name,
        id: targetId,
        count: 1,
        sets: [
          { label: field, field, value: status, cleared: false, status: true },
        ],
      },
    ];
  }
  if (target === "project" && tail === "file_entities")
    return filingActs(p, false);
  if (
    target === "link" &&
    tail === "delete" &&
    p.linkType === "belongs_to_project" &&
    Array.isArray(p.entityIds)
  )
    return filingActs(p, true);
  if (target === "facet" && tail === "attach") {
    const role = str(p.profileSlug);
    const to = str(p.entityTitle) ?? name;
    if (!role) return null;
    return other(`role:${role}`, (n) =>
      changeT()("do.giveRole", {
        what: what(null, n, to),
        role: resolveNoun(role).one,
      })
    );
  }
  if (tail === "enable") {
    const ids = [p.skillIds, p.toolIds].flatMap((v) =>
      Array.isArray(v) ? v : []
    );
    if (ids.length === 0) return null;
    const pack = str(p.targetName) ?? name;
    return other(
      `enable:${pack}`,
      (n) =>
        pack
          ? changeT()("do.enableIn", { what: what("tool", n), name: pack })
          : changeT()("do.enable", { what: what("tool", n) }),
      ids.length
    );
  }
  if (target === "installation" && tail === "request") {
    const act = INSTALL_ACTS.find((a) => a === p.action);
    const computer = str(p.computerName);
    const key = str(p.capabilityKey);
    return act && computer && key
      ? other(`install:${act}:${key}:${computer}`, () =>
          changeT()(`do.${act}`, { name: key, computer })
        )
      : null;
  }
  if (tail === "structure_guideline") {
    const addition = str(p.addition);
    // A reviewer may have rewritten the text: then the addition is not it.
    return addition && str(p.text)?.includes(addition)
      ? other(`guideline:${addition}`, () =>
          changeT()("do.guideline", { text: cut(addition, TEXT_MAX) })
        )
      : null;
  }
  if (reviewToolRun(row.review)) {
    // The call and its tool, as its title says them.
    const call = proposalHeading(row, payload).heading;
    return other(`run:${call}`, () => changeT()("do.run", { name: call }));
  }
  if (!plain || target === "capability" || target === "share") return null;

  // A title that already says more than the verb and the thing (a goal that
  // moves, a copy sent to somebody) is the sentence.
  const own = proposalHeading(row, payload);
  if (!own.generic && !own.setsProperties) return null;
  if (tail === "delete" || tail === "purge")
    return removalActs(row, payload, kind, tail === "purge");
  if (tail === "create") return [add(kind, name)];
  if (tail === "update") {
    if (p.operation && !FIELD_OPERATIONS.test(String(p.operation))) return null;
    if (!view) return null;
    const acts = [
      ...changeOf({ ...view, id: targetId, kind, name }),
      ...unread(view.unreadable),
    ];
    return acts.length > 0 ? acts : null;
  }
  return null;
}

/** The noun a cleanup's act counts, where it is not the item's own subject. */
const CLEANUP_NOUN: Partial<Record<string, string>> = {
  withdraw_ask: "ask",
  add_link: "link",
};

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

interface Clause {
  text: string;
  count: number;
}

/** "adds 3 notes, 2 tasks and 1 other record". */
function countClause(
  verb: "add" | "delete",
  acts: readonly RecordAct[]
): Clause[] {
  if (acts.length === 0) return [];
  const t = changeT();
  const kinds = by(acts, (a) => kindOf(a.kind) ?? "")
    .map((group) => ({
      kind: group[0]!.kind,
      n: counted(group),
      name: nameOf(group),
    }))
    .sort((a, b) => b.n - a.n);
  const said = kinds.slice(0, FIELDS_NAMED);
  const rest = kinds.slice(FIELDS_NAMED).reduce((n, k) => n + k.n, 0);
  const things = listed([
    ...said.map((k) => what(k.kind, k.n, k.name)),
    ...(rest > 0 ? [t("what.others", { n: rest })] : []),
  ]);
  const total = kinds.reduce((n, k) => n + k.n, 0);
  const text = t(verb === "add" ? "do.add" : "do.delete", { what: things });
  const final = counted(acts.filter((a) => a.final));
  if (final === 0) return [{ text, count: total }];
  return [
    {
      text:
        final === total
          ? t("after.final", { text })
          : t("after.finalSome", { text, n: final }),
      count: total,
    },
  ];
}

/** The one value every one of these takes, or null: then the fields are named. */
function sharedSet(acts: readonly RecordAct[]): FieldSet | null {
  const [first] = acts[0]!.sets;
  if (!first || (first.value === null && !first.cleared)) return null;
  return acts.every(
    ({ sets }) =>
      sets.length === 1 &&
      sets[0]!.field === first.field &&
      sets[0]!.value === first.value &&
      sets[0]!.cleared === first.cleared
  )
    ? first
    : null;
}

function changeClause(acts: readonly RecordAct[]): Clause {
  const t = changeT();
  const count = counted(acts);
  const things = what(acts[0]!.kind, count, nameOf(acts));
  const set = sharedSet(acts);
  if (set?.status && set.value)
    return {
      count,
      text: t("do.mark", {
        what: things,
        status:
          ambientCatalogLocale() === "en"
            ? nounInSentence(set.value)
            : set.value,
      }),
    };
  if (set?.cleared)
    return { count, text: t("do.clear", { field: set.field, what: things }) };
  if (set?.value)
    return {
      count,
      text: t("do.set", { field: set.field, value: set.value, what: things }),
    };
  const labels = [...new Set(acts.flatMap((a) => a.sets.map((s) => s.label)))];
  const more = labels.length - FIELDS_NAMED;
  const fields =
    more > 0
      ? listed([
          ...labels.slice(0, FIELDS_NAMED),
          t("fields.more", { n: more }),
        ])
      : labels.join(", ");
  return { count, text: t("do.change", { what: things, fields }) };
}

/** A kind's changes: each shared value apart when there are two at most. */
function changeClauses(acts: readonly RecordAct[]): Clause[] {
  return by(acts, (a) => kindOf(a.kind) ?? "").flatMap((ofKind) => {
    const groups = by(ofKind, (a) =>
      a.sets.length === 1
        ? JSON.stringify([
            a.sets[0]!.field,
            a.sets[0]!.value,
            a.sets[0]!.cleared,
          ])
        : "many"
    );
    return groups.length <= 2 && groups.every((g) => sharedSet(g))
      ? groups.map(changeClause)
      : [changeClause(ofKind)];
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

/**
 * What approving ALL of these does, in one sentence with no full stop. One row
 * for a request, several for a job's. Pass each row as the pod lists it.
 */
export function changeSentence(rows: readonly ChangeSentenceRow[]): string {
  const t = changeT();
  const acts: Act[] = [];
  const unsaid: ChangeSentenceRow[] = [];
  for (const row of rows) {
    const does = actsOf(row, payloadOf(row));
    if (does) acts.push(...does);
    else unsaid.push(row);
  }
  const headingOf = (row: ChangeSentenceRow, named: boolean) =>
    proposalHeading(
      named
        ? row
        : { targetType: row.targetType, proposalType: row.proposalType },
      named ? payloadOf(row) : null
    ).heading;
  if (rows.length === 1 && unsaid.length === 1)
    return headingOf(rows[0]!, true);

  const ofRecord = (verb: RecordAct["do"]) =>
    acts.filter((a): a is RecordAct => a.do === verb);
  const adds = countClause("add", ofRecord("add"));
  const source =
    adds.length > 0 && unsaid.length === 0 ? oneSource(rows) : null;
  const others = by(
    acts.filter((a): a is Extract<Act, { do: "other" }> => a.do === "other"),
    (a) => a.key
  ).map((group) => {
    const count = group.reduce((n, a) => n + a.count, 0);
    return { text: group[0]!.say(count), count };
  });
  const clauses: Clause[] = [
    ...countClause("delete", ofRecord("delete")),
    ...adds.map((c) =>
      source
        ? {
            ...c,
            text: t(source === "recording" ? "after.recording" : "after.file", {
              text: c.text,
            }),
          }
        : c
    ),
    ...changeClauses(ofRecord("change")),
    ...others,
    ...by(unsaid, readingKeyOf).map((group) => ({
      count: group.length,
      text: t("rest.requests", {
        n: group.length,
        what: headingOf(group[0]!, group.length === 1),
      }),
    })),
  ];
  if (clauses.length === 0) return capitalised(t("rest.nothing"));
  const said = clauses.slice(0, CLAUSES).map((c) => c.text);
  const more = clauses.slice(CLAUSES).reduce((n, c) => n + c.count, 0);
  if (more > 0) said.push(t("rest.more", { n: more }));
  return capitalised(said.join("; "));
}
