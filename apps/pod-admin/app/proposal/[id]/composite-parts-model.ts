/**
 * EVERY part of a mixed ("capture graph") proposal, as the reviewer reads it —
 * pure, so the rule "nobody approves a part they cannot see" is tested apart
 * from the markup.
 *
 * Before this model the page drew one card per `create_entity` op and nothing
 * else: a graph carrying skills, automations, rules, a plan, playbooks, views
 * or updates was approved with those parts unseen (they sat only in the raw
 * request under Advanced). The pod's review projection
 * (`buildProposalGraph`, `routers/proposals/display.ts`) already lists every
 * part; this draws each one.
 *
 *   - WHICH parts exist comes from the pod's projection (`review.graph`), one
 *     drawer per key. `DRAWERS` is typed over every array key of
 *     `ProposalReviewGraph`, so a key the pod adds does not compile until it is
 *     drawn (the tripwire `composite-parts-drawn.test.ts` in packages/api
 *     drives the real projection through this model).
 *   - The DETAIL a part needs whole (a skill's instructions, an automation's
 *     trigger and steps, an update's new values) comes from the stored
 *     operation with the same ref: the projection keeps excerpts for lists.
 *     Instructions are drawn as code, never cut (the card folds long code
 *     behind "Show all N lines").
 *   - What acts on its own leads: skills, automations and rules come before
 *     the records, the process and the links.
 */

import { ruleThenWords, ruleWhenWords } from "@synap-core/types/automations";
import {
  partReachWords,
  type ProposalPartReach,
  type ProposalReviewGraph,
  type ProposalTurnsOn,
  type ReviewPlaybookActivator,
} from "@synap-core/types/proposals";
import {
  formatFieldLabel,
  type EffectivePropertyDef,
} from "@synap-core/types/property-render";
import {
  buildObjectActionTitle,
  humanizeToken,
  resolveObjectNoun,
  resolveRecordKind,
  resolveStatusLabel,
  resolveVerbStepLabel,
} from "@synap-core/types/vocabulary";
import {
  codeValue,
  graphRecords,
  codeChanges,
  proseChanges,
  type ProposedRecord,
  type RecordField,
  type RecordValue,
} from "./proposal-record-model";
import { proposalPageT } from "./copy";

/** The keys of the pod's projection that list a proposal's parts. */
export type GraphItemKey = {
  [K in keyof ProposalReviewGraph]-?: NonNullable<
    ProposalReviewGraph[K]
  > extends readonly unknown[]
    ? K
    : never;
}[keyof ProposalReviewGraph];

/** One connection between two parts (a relation, a session link). */
export interface PartEdge {
  ref: string;
  from: string;
  verb: string;
  to: string;
}

export type CompositeItem =
  | { source: GraphItemKey; shape: "record"; record: ProposedRecord }
  | { source: GraphItemKey; shape: "edge"; edge: PartEdge };

type Op = Record<string, unknown>;

interface DrawContext {
  graph: ProposalReviewGraph;
  /** The stored operations, by their ref (`op.ref`, else `$opN`). */
  opByRef: ReadonlyMap<string, Op>;
  definitionsFor: (kind: string) => readonly EffectivePropertyDef[] | undefined;
  payload: unknown;
}

type Drawer = (ctx: DrawContext) => CompositeItem[];

function text(value: string | null | undefined): RecordValue | null {
  const t = value?.trim();
  return t
    ? { kind: "text", text: t, long: t.length > 80 || t.includes("\n") }
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** A field when it has a value; the label through the one label door. */
function field(key: string, value: RecordValue | null): RecordField[] {
  if (!value) return [];
  return [
    {
      key,
      label: formatFieldLabel(key),
      op: "add",
      before: undefined,
      after: value,
      stale: false,
      wide: value.kind === "code" || (value.kind === "text" && value.long),
    },
  ];
}

/**
 * The door of each update card, by its ref: the row it rewrites (its object
 * kind and id) and, for a record, its own kind, for "Open note".
 */
export function updateDoorsOf(
  graph: ProposalReviewGraph | undefined
): Map<string, { kind: string; id: string; objectKind: string | null }> {
  return new Map(
    (graph?.updates ?? []).map((u) => [
      u.ref,
      { kind: u.kind, id: u.targetId, objectKind: u.profileSlug ?? null },
    ])
  );
}

/** A list of words (a record's tags) as tags, never as a JSON array. */
function listValue(value: unknown): RecordValue | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? tags(value as string[])
    : null;
}

/** A JSON excerpt the pod stored for a value that is not text, read back. */
function parsed(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    // Text, not a JSON excerpt: it is drawn as text.
    return value;
  }
}

function tags(items: readonly string[] | null | undefined): RecordValue | null {
  const clean = (items ?? []).map((i) => i.trim()).filter(Boolean);
  return clean.length ? { kind: "tags", items: clean } : null;
}

/**
 * What a part that acts on its own can reach, in the words every surface
 * says (`partReachWords`). Not measured (an older pod) ⇒ no fact: never
 * "nothing" for "not read".
 */
function reach(value: ProposalPartReach | undefined): RecordValue | null {
  return value ? text(partReachWords(value)) : null;
}

/** One start of a plan's playbook, in words: when, and what it then does. */
function activatorWords(a: ReviewPlaybookActivator): string {
  const t = proposalPageT();
  const when =
    a.on === "schedule" && a.cron
      ? ruleWhenWords("cron", {
          expression: a.cron,
          ...(a.timezone ? { timezone: a.timezone } : {}),
        }).text
      : [
          humanizeToken(a.on),
          ...(Array.isArray(a.status) ? a.status : a.status ? [a.status] : []),
        ].join(" ");
  if (a.problem) return t("playbook.start.invalid", { when });
  if (a.handToAgentId) return t("playbook.start.handedTo", { when });
  if (a.mode === "run") return t("playbook.start.run", { when });
  if (a.mode === "appointment")
    return t("playbook.start.appointment", { when });
  return t("playbook.start.propose", { when });
}

/** Who runs a playbook, as declared (`PlaybookRunner`): a name, never an id. */
function runnerWords(runner: unknown): string | null {
  const one = (r: unknown): string | null => {
    if (typeof r === "string") return humanizeToken(r);
    if (!r || typeof r !== "object") return null;
    const o = r as Record<string, unknown>;
    if (o.synapAi !== undefined) return humanizeToken("synap_ai");
    if (typeof o.role === "string") return humanizeToken(o.role);
    if (typeof o.engine === "string") return humanizeToken(o.engine);
    if (typeof o.agentId === "string") return resolveObjectNoun("agent");
    return null;
  };
  const list = Array.isArray(runner) ? runner : [runner];
  const words = list.map(one).filter((w): w is string => !!w);
  return words.length ? words.join(", ") : null;
}

function status(raw: string): RecordValue {
  return { kind: "status", label: resolveStatusLabel(raw), raw };
}

function record(
  source: GraphItemKey,
  ref: string,
  kind: string,
  title: string | null,
  fields: RecordField[],
  op: ProposedRecord["op"] = "create"
): CompositeItem {
  return {
    source,
    shape: "record",
    record: { ref, title, kind, op, fields },
  };
}

/** The roles this proposal attaches (`isNew`), each with its stage when set. */
function newRoles(
  roles: ProposalReviewGraph["entities"][number]["roles"]
): RecordValue | null {
  return tags(
    (roles ?? [])
      .filter((r) => r.isNew)
      .map((r) => {
        const noun = resolveRecordKind(r.profileSlug);
        return r.status ? `${noun} · ${resolveStatusLabel(r.status)}` : noun;
      })
  );
}

/** The space a step names when it is not the proposal's own. */
function space(
  graph: ProposalReviewGraph,
  step: { workspaceRef?: string; workspaceId?: string }
): RecordValue | null {
  if (step.workspaceRef) {
    return text(
      graph.workspaces?.find((w) => w.ref === step.workspaceRef)?.name ??
        step.workspaceRef
    );
  }
  return step.workspaceId
    ? {
        kind: "ref",
        objectKind: "workspace",
        id: step.workspaceId,
        name: resolveObjectNoun("workspace"),
      }
    : null;
}

/** What a stored flow runs: its first action in words, else every step named. */
function flowRuns(flow: unknown): RecordValue | null {
  const then = ruleThenWords(flow, new Map());
  if (then.kind === "playbook" || then.kind === "record")
    return text(then.text);
  const nodes = (flow as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return null;
  const steps = (nodes as Array<{ type?: unknown; data?: Op | null }>)
    .filter((n) => n?.type !== "trigger")
    .map((n) => {
      const d = n.data ?? {};
      const verbId = str(d.verbId);
      const name =
        str(d.skillName) ??
        (verbId ? resolveVerbStepLabel(verbId) : null) ??
        str(d.playbookName) ??
        str(d.name) ??
        str(d.label);
      const what = humanizeToken(String(n.type ?? "step"));
      return name ? `${what} · ${name}` : what;
    });
  return tags(steps);
}

/**
 * One drawer per key of the projection. Typed over EVERY array key, so a part
 * the pod starts listing cannot ship undrawn: the build stops here first.
 */
const DRAWERS = {
  skills: ({ graph, opByRef }) =>
    (graph.skills ?? []).map((s) => {
      const op = opByRef.get(s.ref);
      // Whole, from the stored op; the projection's excerpt only when the
      // op is not there to read, ending in "…" when it was cut.
      const body = str(op?.body) ?? null;
      return record("skills", s.ref, "skill", s.name, [
        ...field(
          "body",
          body
            ? codeValue(body)
            : text(s.bodyTruncated ? `${s.bodyExcerpt}…` : s.bodyExcerpt)
        ),
        ...field("scope", text(resolveObjectNoun(s.scope))),
        ...field("agentTypes", tags(s.agentTypes)),
      ]);
    }),
  automations: ({ graph, opByRef }) =>
    (graph.automations ?? []).map((a) => {
      const flow = opByRef.get(a.ref)?.flowDefinition as
        { triggerConfig?: Record<string, unknown> } | null | undefined;
      return record("automations", a.ref, "automation", a.name, [
        // On once approved, unless the op keeps it off.
        ...field("status", status(a.bornEnabled ? "active" : "draft")),
        ...field(
          "trigger",
          text(ruleWhenWords(a.triggerType, flow?.triggerConfig ?? null).text)
        ),
        ...field("runs", flowRuns(flow)),
        ...field("workspace", space(graph, a)),
        ...field("canReach", reach(a.reach)),
        ...field("description", text(a.description)),
      ]);
    }),
  rules: ({ graph }) =>
    (graph.rules ?? []).map((r) => {
      const skillName = (ref: string) =>
        graph.skills?.find((s) => s.ref === ref)?.name ?? null;
      const automationName = (ref: string) =>
        graph.automations?.find((a) => a.ref === ref)?.name ?? null;
      return record("rules", r.ref, "rule", r.intent, [
        ...field("scope", text(resolveObjectNoun(r.scopeKind))),
        ...field(
          "knows",
          r.factRef
            ? text(skillName(r.factRef) ?? resolveObjectNoun("skill"))
            : null
        ),
        ...field(
          "does",
          tags(
            (r.behaviourRefs ?? []).map(
              (ref) => automationName(ref) ?? resolveObjectNoun("automation")
            )
          )
        ),
      ]);
    }),
  entities: ({ graph, payload, definitionsFor }) => {
    // A new record reads as its full card (`graphRecords`, the kind's
    // labels). A record the graph only LINKS is not created: it is drawn
    // only when it gains a role, as a change to that record.
    const full = new Map(
      graphRecords(payload, definitionsFor).map((r) => [r.ref, r])
    );
    return graph.entities.flatMap((e) => {
      const roles = field("roles", newRoles(e.roles));
      if (e.existingEntityId) {
        if (!roles.length) return [];
        return [
          record(
            "entities",
            e.ref,
            e.profileSlug,
            e.title || null,
            [
              ...field("target", {
                kind: "ref",
                objectKind: e.profileSlug,
                id: e.existingEntityId,
                name: e.title || resolveRecordKind(e.profileSlug),
              }),
              { ...roles[0]!, op: "change" as const },
            ],
            "update"
          ),
        ];
      }
      const base = full.get(e.ref) ?? {
        ref: e.ref,
        title: e.title || null,
        kind: e.profileSlug,
        op: "create" as const,
        fields: [],
      };
      return [
        {
          source: "entities" as const,
          shape: "record" as const,
          record: { ...base, fields: [...base.fields, ...roles] },
        },
      ];
    });
  },
  workspaces: ({ graph }) =>
    (graph.workspaces ?? []).map((w) =>
      record("workspaces", w.ref, "workspace", w.name, [])
    ),
  kinds: ({ graph }) =>
    (graph.kinds ?? []).map((k) =>
      record("kinds", k.ref, "profile", k.displayName, [
        ...field("slug", text(k.slug)),
        ...field("fields", text(String(k.fieldCount))),
        ...field(
          "entityScope",
          k.entityScope ? text(resolveObjectNoun(k.entityScope)) : null
        ),
        ...field("workspace", space(graph, k)),
      ])
    ),
  lifecycles: ({ graph }) =>
    (graph.lifecycles ?? []).map((l) => {
      const kind = l.kindRef
        ? graph.kinds?.find((k) => k.ref === l.kindRef)?.displayName
        : undefined;
      return record("lifecycles", l.ref, "lifecycle", kind ?? null, [
        ...field("property", text(l.property)),
        ...field(
          "options",
          tags(
            l.options.map(
              (o) =>
                `${resolveStatusLabel(o.key)} · ${resolveStatusLabel(o.category)}`
            )
          )
        ),
        ...field(
          "initialStatus",
          l.initialStatus ? status(l.initialStatus) : null
        ),
      ]);
    }),
  playbooks: ({ graph }) =>
    (graph.playbooks ?? []).map((p) =>
      record("playbooks", p.ref, "playbook", p.name, [
        ...field("status", status(p.bornStatus)),
        ...field("goalTemplate", text(p.goalTemplate)),
        ...field(
          "subject",
          text(
            p.noSubject
              ? proposalPageT()("playbook.noSubject")
              : resolveRecordKind(p.subjectProfileSlug)
          )
        ),
        // Each start becomes a live rule once approved: read them all.
        ...field("startsOn", tags((p.activators ?? []).map(activatorWords))),
        ...field("runner", text(runnerWords(p.runner))),
        ...field("tools", tags(p.tools)),
        ...field(
          "stages",
          p.stageCount
            ? text(proposalPageT()("playbook.steps", { n: p.stageCount }))
            : null
        ),
        ...field("workspace", space(graph, p)),
        ...field("description", text(p.description)),
      ])
    ),
  views: ({ graph }) =>
    (graph.views ?? []).map((v) =>
      record("views", v.ref, "view", v.name, [
        ...field("viewType", text(humanizeToken(v.viewType))),
        ...field(
          "kinds",
          tags((v.scopeProfileSlugs ?? []).map((k) => resolveRecordKind(k)))
        ),
        ...field("members", text(String(v.memberCount))),
        ...field(
          "lifecycleOf",
          v.lifecycleOf ? text(resolveRecordKind(v.lifecycleOf)) : null
        ),
        ...field("widgets", tags(v.widgets)),
        ...field("workspace", space(graph, v)),
      ])
    ),
  cells: ({ graph, opByRef }) =>
    (graph.cells ?? []).map((c) => {
      // The whole source, from the stored op: a person approves code they
      // can read, never only its excerpt.
      const raw = opByRef.get(c.ref)?.rendererSource;
      const source =
        !c.existingCellKey && typeof raw === "string" && raw.trim()
          ? raw
          : null;
      return record("cells", c.ref, "cell", c.name, [
        ...field(
          "source",
          source
            ? codeValue(source)
            : c.sourceExcerpt
              ? text(
                  c.sourceTruncated ? `${c.sourceExcerpt}…` : c.sourceExcerpt
                )
              : null
        ),
        ...field(
          "size",
          c.sourceBytes !== undefined
            ? text(`${(c.sourceBytes / 1024).toFixed(1)} KB, no network`)
            : null
        ),
        ...field("reads", tags(c.bridgeOps?.reads)),
        ...field("writes", tags(c.bridgeOps?.writes)),
        ...field("existingCell", text(c.existingCellKey)),
        ...field("workspace", space(graph, c)),
        ...field("description", text(c.description)),
        ...field(
          "showsOn",
          tags(
            c.bindings.map(
              (b) =>
                `${b.targetName ?? resolveObjectNoun(b.targetKind)} · ${humanizeToken(b.slot)}`
            )
          )
        ),
      ]);
    }),
  updates: ({ graph, opByRef }) =>
    (graph.updates ?? []).map((u) => {
      // The ops this card draws (one record's updates are one card): each
      // field's new value whole, from the op that sets it.
      const patches = (u.refs ?? [u.ref]).map(
        (ref) => (opByRef.get(ref)?.patch ?? {}) as Op
      );
      const wholeOf = (key: string): unknown => {
        for (const patch of [...patches].reverse()) {
          // A record's properties are drawn one by one (the pod's own split).
          const props = patch.properties;
          if (
            u.op === "update_entity" &&
            props &&
            typeof props === "object" &&
            !Array.isArray(props) &&
            key in props
          ) {
            return (props as Op)[key];
          }
          if (key in patch) return patch[key];
        }
        return undefined;
      };
      const fields = u.fields.flatMap((f) => {
        const whole = wholeOf(f.key);
        // A text the record holds as its body, inline or as its document.
        const prose =
          f.key === "body" || (u.op === "update_entity" && f.key === "content");
        // What it holds now (the pod reads it while pending): a text read
        // whole becomes its changes; else before → after.
        const rewrite =
          f.before === undefined || f.beforeTruncated
            ? null
            : prose
              ? proseChanges(f.before, whole)
              : f.key === "code"
                ? codeChanges(f.before, whole)
                : null;
        const value =
          rewrite ??
          (typeof whole === "string"
            ? f.key === "body" || f.key === "code"
              ? codeValue(whole)
              : text(whole)
            : (listValue(whole) ??
              text(f.truncated ? `${f.value}…` : f.value)));
        if (!value) return [];
        // Read and empty: said empty (`null`), never left unsaid.
        const before =
          rewrite || (f.before === undefined && !f.beforeEmpty)
            ? undefined
            : f.before === undefined
              ? null
              : (listValue(parsed(f.before)) ??
                text(f.beforeTruncated ? `${f.before}…` : f.before) ??
                null);
        const base = field(f.key, value)[0]!;
        return [
          {
            ...base,
            op: "change" as const,
            before,
            wide: base.wide || before !== undefined,
          },
        ];
      });
      // A record is said in its own words: its kind and its name.
      const kind = u.profileSlug ?? u.kind;
      return record(
        "updates",
        u.ref,
        kind,
        buildObjectActionTitle({
          action: "update",
          objectKind: kind,
          ofRecord: !!u.profileSlug,
          objectName: u.targetName,
        }),
        // The row it rewrites is named by the heading and opened by the
        // card's door (`updateDoorsOf`), never a "Target" row marked as
        // added (S3 walk, proposal d9eade6c).
        [...field("canReach", reach(u.reach)), ...fields],
        "update"
      );
    }),
  projects: ({ graph }) =>
    (graph.projects ?? []).map((p) =>
      // A project the pod holds is reused: said as a change to it (the
      // records filed there), never as a project to create.
      p.existingProjectId
        ? record(
            "projects",
            p.ref,
            "project",
            p.name,
            field("target", {
              kind: "ref",
              objectKind: "project",
              id: p.existingProjectId,
              name: p.name,
            }),
            "update"
          )
        : record("projects", p.ref, "project", p.name, [
            ...field("description", text(p.description)),
          ])
    ),
  tracks: ({ graph }) =>
    (graph.tracks ?? []).map((t) =>
      record("tracks", t.ref, "track", t.name, [
        ...field("direction", text(t.direction)),
        ...field("serves", text(t.parentRef ?? t.parentGoalId)),
        ...field("waitsOn", tags(t.blockedBy)),
      ])
    ),
  sessions: ({ graph }) =>
    (graph.sessions ?? []).map((s) =>
      record("sessions", s.ref, "focus_session", s.displayTitle, [
        ...field("goal", text(s.goal)),
      ])
    ),
  sessionUpdates: ({ graph }) =>
    (graph.sessionUpdates ?? []).map((u) =>
      record(
        "sessionUpdates",
        u.ref,
        "focus_session",
        u.title ?? `session ${u.sessionId.slice(0, 8)}`,
        [
          ...field("goal", text(u.goal)),
          ...(u.status ? field("status", status(u.status)) : []),
        ],
        "update"
      )
    ),
  documents: ({ graph, opByRef }) =>
    (graph.documents ?? []).map((d) =>
      record("documents", d.ref, "document", d.title, [
        ...(d.storedIn ? field("storedIn", text(d.storedIn)) : []),
        ...field("content", text(str(opByRef.get(d.ref)?.content))),
      ])
    ),
  relations: ({ graph }) =>
    graph.relations.map((r, i) => ({
      source: "relations" as const,
      shape: "edge" as const,
      edge: {
        ref: r.itemRef ?? `$rel${i}`,
        from: r.sourceLabel,
        verb: humanizeToken(r.type),
        to: r.targetLabel,
      },
    })),
  links: ({ graph }) =>
    (graph.links ?? []).map((l) => ({
      source: "links" as const,
      shape: "edge" as const,
      edge: {
        ref: l.itemRef,
        from: l.fromLabel,
        verb: humanizeToken(l.type),
        to: l.toLabel,
      },
    })),
  linkRemovals: ({ graph }) =>
    (graph.linkRemovals ?? []).map((r) => ({
      source: "linkRemovals" as const,
      shape: "edge" as const,
      edge: {
        ref: r.itemRef,
        from: `session ${r.fromSessionId.slice(0, 8)}`,
        verb: `no longer ${humanizeToken("blocked_by")}`,
        to: `${r.toKind === "entity" ? "decision" : r.toKind === "track" ? "goal" : "session"} ${r.toId.slice(0, 8)}`,
      },
    })),
} satisfies Record<GraphItemKey, Drawer>;

/** The stored operations by the ref the projection names them with. */
function operationsByRef(payload: unknown): Map<string, Op> {
  const ops =
    payload && typeof payload === "object"
      ? (payload as { operations?: unknown }).operations
      : undefined;
  const out = new Map<string, Op>();
  if (!Array.isArray(ops)) return out;
  ops.forEach((op: unknown, index) => {
    if (!op || typeof op !== "object") return;
    const ref = str((op as Op).ref) ?? `$op${index}`;
    out.set(ref, op as Op);
  });
  return out;
}

/**
 * Every part of a graph proposal, in reading order: what acts on its own,
 * then the records, the process, and last the links between them.
 */
export function compositeItems(
  graph: ProposalReviewGraph,
  payload: unknown,
  definitionsFor: (kind: string) => readonly EffectivePropertyDef[] | undefined
): CompositeItem[] {
  const ctx: DrawContext = {
    graph,
    opByRef: operationsByRef(payload),
    definitionsFor,
    payload,
  };
  return (Object.keys(DRAWERS) as GraphItemKey[]).flatMap((key) =>
    (DRAWERS[key] as Drawer)(ctx)
  );
}

/**
 * What a `capability.enable` turns on (`review.turnsOn`): one record per
 * skill, drawn whole, so the person switching it on reads the code or the
 * instructions it runs and what it can reach, never only its name. A box
 * script shows its own declaration: it runs on the person's computer, not in
 * the pod's sandbox, so the pod reads no reach for it.
 */
export function turnOnRecords(turnsOn: ProposalTurnsOn): ProposedRecord[] {
  return turnsOn.skills.map((s) => {
    const instruction = s.kind === "instruction";
    return {
      ref: `turn-on:${s.id}`,
      title: s.name,
      kind: "skill",
      op: "update",
      fields: [
        ...field("code", codeValue(s.code)),
        ...field(
          instruction ? "instructions" : "description",
          instruction ? codeValue(s.body) : text(s.body)
        ),
        ...field(
          "declaration",
          s.box ? codeValue(JSON.stringify(s.box, null, 2)) : null
        ),
        ...field("canReach", reach(s.reach)),
      ],
    };
  });
}
