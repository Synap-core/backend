/**
 * STARTERS → ACTIVATORS (process owns its starts, step 2).
 *
 * A hand-written automation whose whole flow is "trigger → run playbook P"
 * (linked in `playbook_automations` with role `starter`) says, in substance,
 * what a playbook activator says: WHEN P starts. The process owns its starts
 * (decision 3c536350), so this one-shot door turns each such starter into an
 * activator declared on P (with the starter's params, decision e121fddf) and
 * retires the starter.
 *
 * ── GOVERNED, NEVER SILENT ──────────────────────────────────────────────────
 * Both writes go through the doors every other caller uses, as the caller:
 *   1. the activator: `updatePlaybookDoor` (the governed `playbooks.update`;
 *      an agent's edit is a proposal, a person's applies and the activators
 *      converge),
 *   2. the starter's retirement: the automation `archive` door (an agent's
 *      archive is a proposal; the row stays, `activate` is the way back).
 * Nothing here writes a table. `dryRun` writes nothing at all.
 *
 * ── ONLY WHAT AN ACTIVATOR SAYS EXACTLY ─────────────────────────────────────
 * A starter converts only when its flow is a `trigger` and ONE `playbook_run`
 * (a real flow, with steps of its own, stays an automation), the node carries
 * only what an activator can hold, and the activator we would declare
 * COMPILES TO THE SAME WHEN as the starter (`toBackendTrigger` of its compiled
 * sentence equals the starter's stored trigger). Anything else is reported
 * `skipped` with the reason, and left as it is. A live starter only: a paused,
 * draft or archived one is a person's choice or a leftover, not a start.
 *
 * The params are checked against the playbook's declared params at plan time
 * (`activatorRuleDecl`): a starter whose params the activator would refuse is
 * skipped, never converted into a start that compiles to nothing.
 */
import {
  and,
  automations,
  db,
  eq,
  inArray,
  playbookAutomations,
  playbooks,
} from "@synap/database";
import {
  BOOKKEEPING_KEYS,
  isSentenceCron,
  toBackendTrigger,
  type RuleSentenceValue,
} from "@synap-core/types/automations";
import { STARTER_AUTOMATION_ROLE } from "@synap-core/types/processes";
import { readPlaybookParams, type PlaybookActivator } from "@synap/playbooks";
import {
  readSubjectProfile,
  type SubjectLifecycle,
} from "@synap/jobs/utils/subject-profile.js";
import {
  activatorKey,
  playbookActivatorSchema,
  readPlaybookProcess,
} from "../../schemas/playbook-process.js";
import { userVisibleWhere } from "../../utils/user-visible-where.js";
import { readRuleAutomationIds } from "../rules/lineage.js";
import {
  activatorRuleDecl,
  activatorSeedTemplate,
  rulesOfSeedTemplate,
} from "./playbook-activators.js";

/** What one starter came to. */
export type StarterConversionStatus =
  /** Filed (a proposal) or applied, for the activator AND the retirement. */
  | "converted"
  /** Would convert (`dryRun`). */
  | "would_convert"
  | "skipped"
  | "failed";

export interface StarterConversionOutcome {
  automationId: string;
  automationName: string;
  playbookId: string;
  status: StarterConversionStatus;
  /** The activator declared on the playbook (`converted` / `would_convert`). */
  activatorKey?: string;
  /** Why it was left alone (`skipped`, `failed`). */
  reason?: string;
  /** `proposed` = waits for a person; `applied` = done. Per write. */
  activatorWrite?: "proposed" | "applied";
  retireWrite?: "proposed" | "applied";
  proposalIds?: string[];
}

/** The node fields an activator can hold; any other makes the starter a flow of its own. */
const CONVERTIBLE_NODE_FIELDS: ReadonlySet<string> = new Set([
  "label",
  "playbookId",
  "playbookName",
  "paramsMapping",
  "mode",
  "handToAgentId",
]);

interface StarterRow {
  id: string;
  name: string;
  status: string;
  triggerType: string;
  triggerConfig: unknown;
  flowDefinition: unknown;
}

interface PlaybookRow {
  id: string;
  name: string;
  status: string;
  workspaceId: string | null;
  subjectProfile: unknown;
  params: unknown;
}

export type StarterPlan =
  | { ok: true; activator: PlaybookActivator; key: string }
  /** `declaredKey`: the playbook already declares this start; only the starter's archive is left. */
  | { ok: false; reason: string; declaredKey?: string };

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(rec[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** The when of a stored trigger, normalized for comparison. */
function triggerFingerprint(
  triggerType: string,
  triggerConfig: unknown
): string {
  const c = (triggerConfig ?? {}) as Record<string, unknown>;
  if (triggerType === "cron") {
    const expr = String(c.expression ?? c.cron ?? "")
      .trim()
      .split(/\s+/)
      .join(" ");
    return stableJson({
      type: "cron",
      expr,
      tz: typeof c.timezone === "string" ? c.timezone : "UTC",
    });
  }
  return stableJson({
    type: triggerType,
    pattern: c.eventPattern ?? null,
    filters: c.filters ?? {},
  });
}

/**
 * PURE: can this starter be said exactly by an activator of this playbook?
 * `subject` is the playbook's subject profile as the pod knows it.
 */
export function planStarterConversion(input: {
  starter: StarterRow;
  playbook: PlaybookRow;
  subject: SubjectLifecycle;
}): StarterPlan {
  const { starter, playbook, subject } = input;
  if (starter.status !== "active")
    return {
      ok: false,
      reason: `the starter is ${starter.status}: left for a person to switch on or archive`,
    };
  if (playbook.status !== "active")
    return {
      ok: false,
      reason: `its playbook is ${playbook.status}: a playbook that is not live declares no start`,
    };

  const flow = starter.flowDefinition as {
    nodes?: Array<{ id: string; type: string; data?: unknown }>;
    edges?: Array<{ source: string; target: string }>;
  } | null;
  const nodes = flow?.nodes ?? [];
  const edges = flow?.edges ?? [];
  const triggers = nodes.filter((n) => n.type === "trigger");
  const runs = nodes.filter((n) => n.type === "playbook_run");
  if (nodes.length !== 2 || triggers.length !== 1 || runs.length !== 1)
    return {
      ok: false,
      reason: "its flow has steps of its own: it stays an automation",
    };
  const run = runs[0]!;
  if (
    edges.length !== 1 ||
    edges[0]!.source !== triggers[0]!.id ||
    edges[0]!.target !== run.id
  )
    return { ok: false, reason: "its flow is not trigger → run" };

  const data = (run.data ?? {}) as Record<string, unknown>;
  const extra = Object.keys(data).filter(
    (k) => !CONVERTIBLE_NODE_FIELDS.has(k) && data[k] !== undefined
  );
  if (extra.length)
    return {
      ok: false,
      reason: `its run step sets ${extra.join(", ")}, which an activator cannot hold`,
    };
  const mapping = (data.paramsMapping ?? {}) as Record<string, unknown>;
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(mapping)) {
    if (typeof v !== "string")
      return { ok: false, reason: `param "${k}" is not a text value` };
    if (BOOKKEEPING_KEYS.includes(k) || k.startsWith("__"))
      return { ok: false, reason: `param "${k}" is bookkeeping` };
    params[k] = v;
  }
  const rawMode = data.mode;
  const mode =
    rawMode === "propose" || rawMode === "appointment" ? rawMode : "run";
  const handTo =
    typeof data.handToAgentId === "string" ? data.handToAgentId : undefined;

  const process = readPlaybookProcess(playbook.subjectProfile);
  if (process.activatorsInvalid)
    return {
      ok: false,
      reason: "its playbook's stored activators do not parse",
    };

  const base = {
    mode: mode as PlaybookActivator["mode"],
    ...(Object.keys(params).length ? { params } : {}),
  };
  const candidates: PlaybookActivator[] = [];
  if (starter.triggerType === "cron") {
    // A playbook with a subject kind runs one run per tick; as an activator
    // the same schedule is a per_moment batch over every record of the kind.
    if (process.profileSlug)
      return {
        ok: false,
        reason: `its playbook works on a subject kind (${process.profileSlug}): as an activator this schedule would start a batch over every record, not one run`,
      };
    const c = (starter.triggerConfig ?? {}) as Record<string, unknown>;
    const cron = String(c.expression ?? c.cron ?? "")
      .trim()
      .split(/\s+/)
      .join(" ");
    if (!isSentenceCron(cron))
      return {
        ok: false,
        reason: `its schedule "${cron}" is not one an activator can say (hourly, daily, weekdays, weekly, monthly)`,
      };
    candidates.push({
      on: "schedule",
      cron,
      timezone: typeof c.timezone === "string" ? c.timezone : "UTC",
      ...(handTo && mode === "run" ? { handToAgentId: handTo } : {}),
      ...base,
    });
  } else if (starter.triggerType === "event") {
    if (handTo)
      return { ok: false, reason: "a hand-off belongs to a schedule start" };
    candidates.push({ on: "created", size: "per_thing", ...base });
    const to = ((starter.triggerConfig ?? {}) as Record<string, unknown>)
      .filters as Record<string, unknown> | undefined;
    if (typeof to?.to === "string")
      candidates.push({
        on: "enters_status",
        status: to.to,
        size: "per_thing",
        ...base,
      });
  } else {
    return {
      ok: false,
      reason: `a ${starter.triggerType} trigger is not a start an activator declares`,
    };
  }

  const want = triggerFingerprint(starter.triggerType, starter.triggerConfig);
  let lastError = "its trigger is not one an activator compiles to";
  for (const activator of candidates) {
    const built = activatorRuleDecl({
      activator: activator as never,
      playbookId: playbook.id,
      playbookName: playbook.name,
      profileSlug: process.profileSlug,
      statusProperty: process.statusProperty,
      subject,
      declaredParams: readPlaybookParams(playbook.params),
      defaultTimezone: "UTC",
    });
    if ("error" in built) {
      lastError = built.error;
      continue;
    }
    if ("manual" in built) continue;
    // A compiled rule's sentence (`TemplateRuleDecl.sentence` is stored JSON).
    const sentence = built.sentence as RuleSentenceValue | undefined;
    if (!sentence?.trigger) continue;
    const compiled = toBackendTrigger(sentence.trigger, sentence.conditions);
    if (
      triggerFingerprint(compiled.triggerType, compiled.triggerConfig) !== want
    ) {
      lastError =
        "an activator would start it on a different event or schedule than this one";
      continue;
    }
    const parsed = playbookActivatorSchema.safeParse(activator);
    if (!parsed.success)
      return {
        ok: false,
        reason: `as an activator it is refused: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      };
    const key = activatorKey(parsed.data);
    if (process.activators.some((a) => activatorKey(a) === key))
      return {
        ok: false,
        reason: `its playbook already declares this start (${key})`,
        declaredKey: key,
      };
    return { ok: true, activator: parsed.data as PlaybookActivator, key };
  }
  return { ok: false, reason: lastError };
}

/** The two governed writes, injectable so a test can see what is filed. */
export interface StarterConversionDeps {
  /** Declare the activator: the governed playbook update. */
  declareActivator(input: {
    playbookId: string;
    subjectProfile: Record<string, unknown>;
    reasoning: string;
  }): Promise<{ status: "proposed" | "applied"; proposalId?: string }>;
  /** Retire the starter: the governed automation archive. */
  archiveStarter(input: {
    automationId: string;
    workspaceId: string | null;
    reasoning: string;
  }): Promise<{ status: "proposed" | "applied"; proposalId?: string }>;
  /**
   * Is this activator's compiled rule live right now? The playbook write
   * converges its rules in a non-fatal pass, so "applied" alone does not say
   * the start exists: the starter is archived only when this says it does.
   */
  activatorInForce(input: {
    playbookId: string;
    key: string;
  }): Promise<{ active: boolean; reason?: string }>;
}

/** The real read behind `StarterConversionDeps.activatorInForce`. */
export async function activatorInForce(input: {
  playbookId: string;
  key: string;
}): Promise<{ active: boolean; reason?: string }> {
  const rules = await rulesOfSeedTemplate(
    activatorSeedTemplate(input.playbookId)
  );
  const rule = rules.find((r) => r.meta.seed?.key === input.key);
  if (!rule)
    return {
      active: false,
      reason: "no compiled rule exists for it (the compile failed or is held)",
    };
  if (rule.meta.draft)
    return { active: false, reason: "its compiled rule is a draft" };
  const ids = await readRuleAutomationIds(rule.id);
  if (ids.length === 0)
    return { active: false, reason: "its compiled rule has no automation" };
  const rows = await db
    .select({ status: automations.status })
    .from(automations)
    .where(inArray(automations.id, ids));
  if (rows.length === 0 || rows.some((r) => r.status !== "active"))
    return { active: false, reason: "its compiled rule is not active" };
  return { active: true };
}

/**
 * Convert every live `starter` automation of the caller's spaces that an
 * activator says exactly.
 * One outcome per starter; a failure on one never stops the others.
 */
export async function convertStartersToActivators(input: {
  deps: StarterConversionDeps;
  /** The person asking: only starters and playbooks they can see are read. */
  userId: string;
  workspaceId?: string | null;
  /** Report what would be filed; write nothing. */
  dryRun?: boolean;
}): Promise<StarterConversionOutcome[]> {
  const rows = await db
    .select({
      automationId: automations.id,
      automationName: automations.name,
      status: automations.status,
      triggerType: automations.triggerType,
      triggerConfig: automations.triggerConfig,
      flowDefinition: automations.flowDefinition,
      automationWorkspaceId: automations.workspaceId,
      playbookId: playbooks.id,
    })
    .from(playbookAutomations)
    .innerJoin(
      automations,
      eq(automations.id, playbookAutomations.automationId)
    )
    .innerJoin(playbooks, eq(playbooks.id, playbookAutomations.playbookId))
    .where(
      and(
        eq(playbookAutomations.role, STARTER_AUTOMATION_ROLE),
        userVisibleWhere(automations.workspaceId, input.userId),
        userVisibleWhere(playbooks.workspaceId, input.userId),
        ...(input.workspaceId
          ? [eq(automations.workspaceId, input.workspaceId)]
          : [])
      )
    );
  const live = rows.filter((r) => r.status !== "archived");
  const pbs = live.length
    ? await db
        .select({
          id: playbooks.id,
          name: playbooks.name,
          status: playbooks.status,
          workspaceId: playbooks.workspaceId,
          subjectProfile: playbooks.subjectProfile,
          params: playbooks.params,
        })
        .from(playbooks)
        .where(
          inArray(playbooks.id, [...new Set(live.map((r) => r.playbookId))])
        )
    : [];
  const pbById = new Map(pbs.map((p) => [p.id, p]));
  // Two starters of one playbook in one pass: each is planned against the
  // playbook AS IT WILL BE, so the second sees the first's activator.
  const pending = new Map<string, Record<string, unknown>>();
  // What each playbook will be asked for: ONE write per playbook.
  const planned = new Map<string, PlannedStarter[]>();

  // Starters whose start the playbook already declares: archive only.
  const archiveOnly: PlannedStarter[] = [];

  const outcomes: StarterConversionOutcome[] = [];
  for (const r of live) {
    const base = {
      automationId: r.automationId,
      automationName: r.automationName,
      playbookId: r.playbookId,
    };
    const pb = pbById.get(r.playbookId);
    if (!pb) {
      outcomes.push({
        ...base,
        status: "skipped",
        reason: "its playbook is gone",
      });
      continue;
    }
    try {
      const current =
        pending.get(pb.id) ??
        (pb.subjectProfile as Record<string, unknown> | null) ??
        {};
      const process = readPlaybookProcess(current);
      const subject = process.profileSlug
        ? await readSubjectProfile(process.profileSlug, pb.workspaceId)
        : { profileKind: "kind" as const, lifecycleProperty: null };
      const plan = planStarterConversion({
        starter: {
          id: r.automationId,
          name: r.automationName,
          status: r.status,
          triggerType: r.triggerType,
          triggerConfig: r.triggerConfig,
          flowDefinition: r.flowDefinition,
        },
        playbook: { ...pb, subjectProfile: current },
        subject,
      });
      if (!plan.ok && plan.declaredKey) {
        // A re-run after the activator landed (a proposal approved, a rule
        // that went live late): only the starter's archive is left.
        if (input.dryRun)
          outcomes.push({
            ...base,
            status: "would_convert",
            activatorKey: plan.declaredKey,
            reason: `${plan.reason}: the starter would be archived once it is in force`,
          });
        else
          archiveOnly.push({
            base,
            workspaceId: r.automationWorkspaceId,
            key: plan.declaredKey,
          });
        continue;
      }
      if (!plan.ok) {
        outcomes.push({ ...base, status: "skipped", reason: plan.reason });
        continue;
      }
      pending.set(pb.id, {
        ...current,
        activators: [
          ...(Array.isArray(current.activators) ? current.activators : []),
          plan.activator,
        ],
      });
      if (input.dryRun) {
        outcomes.push({
          ...base,
          status: "would_convert",
          activatorKey: plan.key,
        });
        continue;
      }
      const list = planned.get(pb.id) ?? [];
      list.push({
        base,
        workspaceId: r.automationWorkspaceId,
        key: plan.key,
      });
      planned.set(pb.id, list);
    } catch (err) {
      outcomes.push({
        ...base,
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // One governed write per playbook (all its activators together), then each
  // starter is archived only once ITS activator's rule is live.
  for (const [playbookId, entries] of planned) {
    const pb = pbById.get(playbookId)!;
    const names = entries.map((e) => `"${e.base.automationName}"`).join(", ");
    const why = `${names} only start${entries.length === 1 ? "s" : ""} "${pb.name}": the process declares its own starts, so ${entries.length === 1 ? "this start moves" : "these starts move"} onto the process (${entries.map((e) => e.key).join(", ")}).`;
    let declared: Awaited<
      ReturnType<StarterConversionDeps["declareActivator"]>
    >;
    try {
      declared = await input.deps.declareActivator({
        playbookId,
        subjectProfile: pending.get(playbookId)!,
        reasoning: why,
      });
    } catch (err) {
      for (const e of entries)
        outcomes.push({
          ...e.base,
          status: "failed",
          reason: err instanceof Error ? err.message : String(err),
        });
      continue;
    }
    for (const e of entries) {
      const filed = {
        ...e.base,
        activatorKey: e.key,
        activatorWrite: declared.status,
      };
      if (declared.status !== "applied") {
        // A proposal is not a start yet: the starter keeps running.
        outcomes.push({
          ...filed,
          status: "converted",
          reason:
            "the activator waits for a person: the starter stays until it is in force",
          proposalIds: declared.proposalId ? [declared.proposalId] : [],
        });
        continue;
      }
      const retired = await retireOnceInForce(input.deps, playbookId, e, why);
      outcomes.push(
        retired.status === "skipped"
          ? // Declared just now and not live yet: a failure of this run.
            { ...filed, status: "failed", reason: retired.reason }
          : {
              ...filed,
              ...retired,
              proposalIds: [
                declared.proposalId,
                ...(retired.proposalIds ?? []),
              ].filter((x): x is string => !!x),
            }
      );
    }
  }

  for (const e of archiveOnly) {
    const pb = pbById.get(e.base.playbookId)!;
    const why = `"${e.base.automationName}" only starts "${pb.name}", whose process already declares this start (${e.key}).`;
    outcomes.push({
      ...e.base,
      activatorKey: e.key,
      ...(await retireOnceInForce(input.deps, pb.id, e, why)),
    });
  }
  return outcomes;
}

type PlannedStarter = {
  base: Pick<
    StarterConversionOutcome,
    "automationId" | "automationName" | "playbookId"
  >;
  workspaceId: string | null;
  key: string;
};

/**
 * Archive a starter only once its activator's rule is live. Not live yet:
 * `skipped`, and a later run finishes it. A failed archive after the
 * activator is live says so: both starts run until a person archives it.
 */
async function retireOnceInForce(
  deps: StarterConversionDeps,
  playbookId: string,
  e: PlannedStarter,
  why: string
): Promise<
  Pick<
    StarterConversionOutcome,
    "status" | "reason" | "retireWrite" | "proposalIds"
  >
> {
  let force: Awaited<ReturnType<StarterConversionDeps["activatorInForce"]>>;
  try {
    force = await deps.activatorInForce({ playbookId, key: e.key });
  } catch (err) {
    return {
      status: "failed",
      reason: `whether the activator is in force could not be read (${err instanceof Error ? err.message : String(err)}): the starter is kept`,
    };
  }
  if (!force.active)
    return {
      status: "skipped",
      reason: `the activator is declared but not in force (${force.reason ?? "its rule is not active"}): the starter is kept; run again once it is`,
    };
  try {
    const retired = await deps.archiveStarter({
      automationId: e.base.automationId,
      workspaceId: e.workspaceId,
      reasoning: `${why} Approve together with the process change.`,
    });
    return {
      status: "converted",
      retireWrite: retired.status,
      proposalIds: retired.proposalId ? [retired.proposalId] : [],
    };
  } catch (err) {
    return {
      status: "failed",
      reason: `the activator is in force but the starter could not be archived (${err instanceof Error ? err.message : String(err)}): both start the process until it is archived`,
    };
  }
}
