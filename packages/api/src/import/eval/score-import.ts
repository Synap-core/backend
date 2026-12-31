/**
 * Import scorer — pure module: an answer key against one or several
 * `capture.graph` proposals of the same folder.
 *
 * The key says, per note, which ideas deserve a record, under which kind, and
 * what must never be made. The scorer counts, per run, per note, per note
 * shape and over runs. It judges a proposal from outside: it changes no rule
 * and is not the run's own `quality.score`.
 *
 * No I/O and no value imports, so the CLI runs from a bare checkout.
 */

export type EvalExpectedIdea = {
  id: string;
  idea: string;
  kind: string;
  altKinds?: string[];
  anyOf?: string[];
  allOf?: string[];
  /** `false`: nice to have — counts for precision, not against recall. */
  required?: boolean;
};

export type EvalForbidden = {
  anyOf?: string[];
  allOf?: string[];
  why: string;
};

export type EvalNoteKey = {
  /** Path relative to the imported folder. */
  file: string;
  shape: string;
  expect?: EvalExpectedIdea[];
  forbid?: EvalForbidden[];
  /** `"note"`: the right result is the note alone, no drawn record. */
  stays?: "note";
};

export type EvalKey = {
  version: 1;
  corpus: string;
  notes: EvalNoteKey[];
};

/** What the scorer reads of a `capture.graph` proposal's `data`. */
export type EvalRun = {
  operations: EvalOperation[];
  quality?: { counts?: { inventedFieldsDropped?: number } } | null;
};

type EvalOperation = {
  op: string;
  ref?: string;
  type?: string;
  sourceRef?: string;
  targetRef?: string;
  profileSlug?: string;
  title?: string;
  content?: string;
  existingEntityId?: string;
  properties?: Record<string, unknown>;
  patch?: { properties?: Record<string, unknown> };
};

/** `null`: nothing to measure (no denominator), never a zero. */
export type EvalMetrics = {
  recall: number | null;
  precision: number | null;
  kindAccuracy: number | null;
  claimQuality: number | null;
  inventedFieldsPerRecord: number | null;
  forbiddenHits: number;
  stubViolations: number;
};

export type EvalCounts = {
  requiredIdeas: number;
  requiredMatched: number;
  records: number;
  recordsMatched: number;
  /** Records matching only ideas another record already took. */
  duplicates: number;
  kindRight: number;
  knowledge: number;
  knowledgeWithClaim: number;
};

export type EvalScore = { metrics: EvalMetrics; counts: EvalCounts };

export type EvalRecord = {
  ref: string;
  title: string;
  kind: string;
  /** The files of the notes it was drawn from. Empty: no note names it. */
  files: string[];
  linkedExisting: boolean;
  /** The one expected idea it takes, as `file#id`. One record per idea. */
  idea: string | null;
  /** The idea it matches best but another record took: not precise. */
  duplicateOf: string | null;
  kindRight: boolean | null;
  /** Why it is wrong, one entry per `forbid` it hits. */
  forbidden: string[];
};

export type EvalNoteScore = EvalScore & {
  file: string;
  shape: string;
  /** `false`: the run holds no file note for this path. */
  present: boolean;
  missed: { id: string; idea: string; required: boolean }[];
};

export type EvalRunScore = EvalScore & {
  notes: EvalNoteScore[];
  shapes: Record<string, EvalScore>;
  records: EvalRecord[];
  /** Records of notes the key does not list: left out of every metric. */
  outsideKey: number;
};

export type EvalSpread = { mean: number; spread: number } | null;
export type EvalOverRuns = Record<keyof EvalMetrics, EvalSpread>;

export type EvalReport = {
  corpus: string;
  runs: EvalRunScore[];
  overRuns: {
    all: EvalOverRuns;
    shapes: Record<string, EvalOverRuns>;
    notes: Record<string, EvalOverRuns>;
    /** An idea matched with different kinds in different runs. */
    kindFlips: { idea: string; kinds: (string[] | null)[] }[];
  };
};

/** Lower case, accents removed, punctuation to spaces, spaces collapsed. */
export function foldText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * How many phrases matched as whole words of the folded `text`, or 0 when the
 * text does not satisfy the rule.
 */
function matchedPhrases(
  text: string,
  rule: { anyOf?: string[]; allOf?: string[] }
): number {
  const has = (phrase: string) => ` ${text} `.includes(` ${foldText(phrase)} `);
  const anyOf = rule.anyOf ?? [];
  const allOf = rule.allOf ?? [];
  const any = anyOf.filter(has).length;
  if (anyOf.length > 0 && any === 0) return 0;
  if (!allOf.every(has)) return 0;
  return any + allOf.length;
}

/** A rule with no phrase would match nothing or everything: refuse the key. */
function assertKey(key: EvalKey): void {
  if (!Array.isArray(key?.notes)) throw new Error("key: `notes` is missing");
  for (const note of key.notes) {
    if (!note.file || !note.shape) {
      throw new Error("key: every note needs `file` and `shape`");
    }
    for (const rule of [...(note.expect ?? []), ...(note.forbid ?? [])]) {
      const phrases = [...(rule.anyOf ?? []), ...(rule.allOf ?? [])];
      if (phrases.length === 0 || phrases.some((p) => !foldText(p))) {
        throw new Error(`key: ${note.file} has a rule with no usable phrase`);
      }
    }
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const baseRef = (ref: string): string => ref.replace(/-fill$/, "");

type DrawnRecord = EvalRecord & { text: string; claimOk: boolean };

/**
 * The records a run drew and the file notes it holds. A file note carries
 * `properties.sourcePath`; one already in the pod may carry it on its
 * `<ref>-fill` update. A drawn record is linked to its note by `derived_from`;
 * when that edge already exists in the pod and is not filed again, a
 * `mentions` from the note still names it.
 */
function readRun(run: EvalRun): {
  files: Set<string>;
  records: DrawnRecord[];
} {
  if (!Array.isArray(run?.operations)) {
    throw new Error("proposal: `operations` is missing");
  }
  const fileByRef = new Map<string, string>();
  for (const op of run.operations) {
    const properties =
      op.op === "update_entity" ? op.patch?.properties : op.properties;
    const path = str(properties?.sourcePath);
    if (op.ref && path) fileByRef.set(baseRef(op.ref), path.normalize("NFC"));
  }

  const filesOf = (ref: string, type: string): string[] => {
    const found = run.operations
      .filter((o) => o.op === "create_relation" && o.type === type)
      .map((o) =>
        // derived_from: record -> note. mentions: note -> record.
        type === "mentions"
          ? [o.targetRef, o.sourceRef]
          : [o.sourceRef, o.targetRef]
      )
      .filter(([record]) => record === ref)
      .map(([, note]) => fileByRef.get(baseRef(note ?? "")))
      .filter((file): file is string => Boolean(file));
    return [...new Set(found)];
  };

  const records: DrawnRecord[] = [];
  for (const op of run.operations) {
    if (op.op !== "create_entity" || !op.ref) continue;
    const properties = op.properties ?? {};
    // A folder's own container is structure, not a drawn record.
    if (
      fileByRef.has(op.ref) ||
      properties.isContainer === true ||
      typeof properties.corpusIntent === "string"
    ) {
      continue;
    }
    const derived = filesOf(op.ref, "derived_from");
    const title = str(op.title);
    const claim = str(properties.ek_claim) || str(properties.claim);
    const foldedClaim = foldText(claim);
    records.push({
      ref: op.ref,
      title,
      kind: str(op.profileSlug),
      files: derived.length > 0 ? derived : filesOf(op.ref, "mentions"),
      linkedExisting: Boolean(op.existingEntityId),
      idea: null,
      duplicateOf: null,
      kindRight: null,
      forbidden: [],
      text: foldText(
        [
          title,
          claim,
          str(properties.summary),
          str(op.content) || str(properties.content),
        ].join("\n")
      ),
      claimOk:
        foldedClaim !== foldText(title) && foldedClaim.split(" ").length >= 4,
    });
  }
  return { files: new Set(fileByRef.values()), records };
}

const ratio = (part: number, whole: number): number | null =>
  whole === 0 ? null : part / whole;

/** The metrics of one set of notes and the records drawn from them. */
function scoreSet(
  notes: EvalNoteKey[],
  records: DrawnRecord[],
  matched: Set<string>,
  inventedFieldsPerRecord: number | null
): EvalScore {
  const required = notes.flatMap((n) =>
    (n.expect ?? [])
      .filter((e) => e.required !== false)
      .map((e) => `${n.file}#${e.id}`)
  );
  const hits = records.filter((r) => r.idea !== null);
  const knowledge = records.filter((r) => r.kind === "knowledge");
  const stubs = new Set(
    notes.filter((n) => n.stays === "note").map((n) => n.file.normalize("NFC"))
  );
  const counts: EvalCounts = {
    requiredIdeas: required.length,
    requiredMatched: required.filter((id) => matched.has(id)).length,
    records: records.length,
    recordsMatched: hits.length,
    duplicates: records.filter((r) => r.duplicateOf !== null).length,
    kindRight: hits.filter((r) => r.kindRight).length,
    knowledge: knowledge.length,
    knowledgeWithClaim: knowledge.filter((r) => r.claimOk).length,
  };
  return {
    counts,
    metrics: {
      recall: ratio(counts.requiredMatched, counts.requiredIdeas),
      precision: ratio(counts.recordsMatched, counts.records),
      kindAccuracy: ratio(counts.kindRight, counts.recordsMatched),
      claimQuality: ratio(counts.knowledgeWithClaim, counts.knowledge),
      inventedFieldsPerRecord,
      forbiddenHits: records.filter((r) => r.forbidden.length > 0).length,
      stubViolations: records.filter((r) => r.files.some((f) => stubs.has(f)))
        .length,
    },
  };
}

function scoreRun(key: EvalKey, run: EvalRun): EvalRunScore {
  const { files, records: drawn } = readRun(run);
  const noteByFile = new Map(
    key.notes.map((n) => [n.file.normalize("NFC"), n])
  );
  // A record no note names still counts against precision; one of a note the
  // key does not list cannot be judged.
  const records = drawn.filter(
    (r) => r.files.length === 0 || r.files.some((f) => noteByFile.has(f))
  );

  // Every (record, idea of its note) that matches, in operation then key order.
  const candidates: {
    record: DrawnRecord;
    idea: string;
    expected: EvalExpectedIdea;
    phrases: number;
  }[] = [];
  for (const record of records) {
    for (const note of key.notes) {
      if (!record.files.includes(note.file.normalize("NFC"))) continue;
      for (const expected of note.expect ?? []) {
        const phrases = matchedPhrases(record.text, expected);
        if (phrases === 0) continue;
        const idea = `${note.file}#${expected.id}`;
        candidates.push({ record, idea, expected, phrases });
      }
      for (const forbidden of note.forbid ?? []) {
        if (matchedPhrases(record.text, forbidden) > 0) {
          record.forbidden.push(forbidden.why);
        }
      }
    }
  }
  // One to one, most phrases first; the sort is stable, so a tie keeps the
  // first record in operation order, then the first idea in the key.
  candidates.sort((a, b) => b.phrases - a.phrases);
  const matched = new Set<string>();
  for (const { record, idea, expected } of candidates) {
    if (record.idea !== null || matched.has(idea)) continue;
    matched.add(idea);
    record.idea = idea;
    record.kindRight = [expected.kind, ...(expected.altKinds ?? [])].includes(
      record.kind
    );
  }
  for (const { record, idea } of candidates) {
    if (record.idea === null) record.duplicateOf ??= idea;
  }

  const of = (notes: EvalNoteKey[]) => {
    const wanted = new Set(notes.map((n) => n.file.normalize("NFC")));
    return records.filter((r) => r.files.some((f) => wanted.has(f)));
  };
  const notes: EvalNoteScore[] = key.notes.map((note) => ({
    file: note.file,
    shape: note.shape,
    present: files.has(note.file.normalize("NFC")),
    missed: (note.expect ?? [])
      .filter((e) => !matched.has(`${note.file}#${e.id}`))
      .map((e) => ({
        id: e.id,
        idea: e.idea,
        required: e.required !== false,
      })),
    // The run counts dropped fields as one total: no per-note share.
    ...scoreSet([note], of([note]), matched, null),
  }));
  const shapes: Record<string, EvalScore> = {};
  for (const shape of new Set(key.notes.map((n) => n.shape))) {
    const members = key.notes.filter((n) => n.shape === shape);
    shapes[shape] = scoreSet(members, of(members), matched, null);
  }

  const dropped = run.quality?.counts?.inventedFieldsDropped;
  return {
    // Every record the run made: the dropped-field total covers them all.
    ...scoreSet(
      key.notes,
      records,
      matched,
      dropped === undefined ? null : ratio(dropped, drawn.length)
    ),
    notes,
    shapes,
    records: records.map(({ text: _text, claimOk: _claimOk, ...r }) => r),
    outsideKey: drawn.length - records.length,
  };
}

function overRuns(scores: EvalScore[]): EvalOverRuns {
  const spreadOf = (name: keyof EvalMetrics): EvalSpread => {
    const values = scores
      .map((s) => s.metrics[name])
      .filter((v): v is number => v !== null);
    if (values.length === 0) return null;
    return {
      mean: values.reduce((a, b) => a + b, 0) / values.length,
      spread: Math.max(...values) - Math.min(...values),
    };
  };
  return {
    recall: spreadOf("recall"),
    precision: spreadOf("precision"),
    kindAccuracy: spreadOf("kindAccuracy"),
    claimQuality: spreadOf("claimQuality"),
    inventedFieldsPerRecord: spreadOf("inventedFieldsPerRecord"),
    forbiddenHits: spreadOf("forbiddenHits"),
    stubViolations: spreadOf("stubViolations"),
  };
}

export function scoreImport(key: EvalKey, runs: EvalRun[]): EvalReport {
  assertKey(key);
  if (runs.length === 0) throw new Error("scorer: no run to score");
  const scored = runs.map((run) => scoreRun(key, run));

  const kindFlips: EvalReport["overRuns"]["kindFlips"] = [];
  for (const note of key.notes) {
    for (const expected of note.expect ?? []) {
      const idea = `${note.file}#${expected.id}`;
      const kinds = scored.map((run) => {
        const found = run.records
          .filter((r) => r.idea === idea)
          .map((r) => r.kind);
        return found.length > 0 ? [...new Set(found)].sort() : null;
      });
      const seen = new Set(
        kinds.filter((k) => k !== null).map((k) => k.join(","))
      );
      if (seen.size > 1) kindFlips.push({ idea, kinds });
    }
  }

  return {
    corpus: key.corpus,
    runs: scored,
    overRuns: {
      all: overRuns(scored),
      shapes: Object.fromEntries(
        Object.keys(scored[0].shapes).map((shape) => [
          shape,
          overRuns(scored.map((run) => run.shapes[shape])),
        ])
      ),
      notes: Object.fromEntries(
        key.notes.map((note, i) => [
          note.file,
          overRuns(scored.map((run) => run.notes[i])),
        ])
      ),
      kindFlips,
    },
  };
}

const COLUMNS: [keyof EvalMetrics, string, "share" | "number"][] = [
  ["recall", "Recall", "share"],
  ["precision", "Precision", "share"],
  ["kindAccuracy", "Kind", "share"],
  ["claimQuality", "Claim", "share"],
  ["inventedFieldsPerRecord", "Invented/record", "number"],
  ["forbiddenHits", "Forbidden", "number"],
  ["stubViolations", "Stub", "number"],
];

const show = (value: number, unit: "share" | "number"): string =>
  unit === "share"
    ? `${Math.round(value * 100)}%`
    : String(Math.round(value * 100) / 100);

const cell = (text: string): string => text.replace(/\|/g, "\\|");

function table(head: string, rows: [string, EvalOverRuns][]): string {
  return [
    `| ${head} | ${COLUMNS.map((c) => c[1]).join(" | ")} |`,
    `|---|${COLUMNS.map(() => "---").join("|")}|`,
    ...rows.map(([name, values]) => {
      const cells = COLUMNS.map(([metric, , unit]) => {
        const v = values[metric];
        if (!v) return "-";
        return v.spread === 0
          ? show(v.mean, unit)
          : `${show(v.mean, unit)} (±${show(v.spread, unit)})`;
      });
      return `| ${cell(name)} | ${cells.join(" | ")} |`;
    }),
  ].join("\n");
}

/** `report.md`: means over runs (spread = max - min), then each run's faults. */
export function renderEvalMarkdown(report: EvalReport): string {
  const out = [
    `# Import score: ${report.corpus}`,
    "",
    `${report.runs.length} run(s). A cell is the mean over runs, (±x) the spread (max - min), "-" nothing to measure.`,
    "",
    "## Over runs",
    "",
    table("Runs", [["all", report.overRuns.all]]),
    "",
    "## Per shape",
    "",
    table("Shape", Object.entries(report.overRuns.shapes)),
    "",
    "## Per note",
    "",
    table("Note", Object.entries(report.overRuns.notes)),
    "",
    "## Kind flips",
    "",
    ...(report.overRuns.kindFlips.length === 0
      ? ["None."]
      : report.overRuns.kindFlips.map(
          (f) =>
            `- ${f.idea}: ${f.kinds.map((k) => k?.join("+") ?? "missed").join(" / ")}`
        )),
  ];
  report.runs.forEach((run, i) => {
    const c = run.counts;
    out.push(
      "",
      `## Run ${i + 1}`,
      "",
      `Required ideas ${c.requiredMatched}/${c.requiredIdeas}, records matched ${c.recordsMatched}/${c.records}, ${c.duplicates} duplicate(s), ${run.outsideKey} record(s) of notes outside the key.`,
      ""
    );
    for (const note of run.notes) {
      if (!note.present) out.push(`- not imported: ${note.file}`);
      for (const m of note.missed.filter((m) => m.required)) {
        out.push(`- missed: ${note.file}#${m.id} (${m.idea})`);
      }
    }
    for (const r of run.records) {
      const where = r.files.join(", ") || "no note";
      if (r.duplicateOf !== null) {
        out.push(
          `- duplicate: [${r.kind}] ${r.title} (${r.duplicateOf} is taken)`
        );
      } else if (r.idea === null) {
        out.push(`- no idea: [${r.kind}] ${r.title} (${where})`);
      } else if (!r.kindRight) {
        out.push(`- wrong kind: [${r.kind}] ${r.title} (${r.idea})`);
      }
      for (const why of r.forbidden) {
        out.push(`- forbidden: [${r.kind}] ${r.title} (${why})`);
      }
    }
  });
  return `${out.join("\n")}\n`;
}
