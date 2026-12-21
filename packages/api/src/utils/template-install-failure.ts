/**
 * template-install-failure — the SAFE sentence for a template install that
 * stopped before its space existed (report 7aed31fc, 2026-12-17).
 *
 * ## Why this exists
 *
 * A `capability.install` proposal for an official template (`crm`,
 * `operations`, `finance`) ended `approval_failed` reading "Couldn't apply —
 * an internal error occurred.", while the Hub door for the same apply said
 * exactly what stopped it ("Dependency resolution failed …", the owner console
 * "Workspace creation failed at step relations[revenue-stream->company]:
 * Profile slug company was not found in profileMap"). The layer-1 errors of
 * `applyTemplate` (`DependencyResolutionError`, the create door's
 * step-labelled `Error`, its `Definition validation failed` `Error`) are plain
 * errors: the approval classifier had no class and no sentence for them.
 *
 * The approval door must not hand the person RAW upstream text (it can carry
 * SQL, a host, a key; `failure-classification.ts`). So this module reads those
 * errors by SHAPE and keeps only IDENTIFIERS: the stage that failed, the step
 * kind, the kinds it names, the dependency it was setting up. Each is clamped
 * to a slug charset ({@link SAFE_SLUG}); anything else is dropped, never
 * quoted. The sentence is built from those pieces alone.
 *
 * ## Who attaches what
 *
 * `applyMarketInstall` (the template case) attaches the template it was
 * installing ({@link attachTemplateInstallContext}): its slug and, for a
 * package of the official catalog only, its catalog name. The error object is
 * kept as it is (same class, same message), so every door that maps it by
 * `instanceof` (the Hub 422, the tRPC template door) answers as before. Only a
 * thrown error that carries this context is read here: the same shapes thrown
 * by any other door stay theirs.
 *
 * ## Its class stays `unknown`
 *
 * None of the classes' fixes applies. The request names a catalog package by
 * slug: the AI that filed it cannot revise what the catalog holds, so
 * `validation` / `kind_missing` (AI-fixable, handed back to the AI:
 * `@synap-core/types/proposals` `AI_FIXABLE_FAILURE_CLASSES`) would send it
 * round the loop for nothing; a retry repeats it (`transient` would retry it
 * three times on its own). `unknown` keeps the handling the pod gives an
 * internal fault (the person's, `not_fixable`) and its "report it" affordance;
 * what changes is that the sentence now names the template, the step and the
 * kind. The classifier also stops deriving `missingFields` from the catalog's
 * own text (its "… is required" reads as the AI's missing parameter).
 *
 * Pure: no database import, nothing imported from the throwers (they live in
 * `@synap/database` and `services/`); the shapes they write are pinned by
 * `template-install-failure.test.ts` against their source.
 */

/** The hidden key the context rides on (never enumerable, never serialized). */
const CONTEXT_KEY = "__synapTemplateInstall";

/** What `applyMarketInstall` knows about the template it was installing. */
export interface TemplateInstallContext {
  /** The catalog slug the install named. */
  slug: string;
  /**
   * The catalog's display name — passed for the OFFICIAL catalog only: a
   * package from a source a person added names itself, and its words must not
   * reach the sentence (which also lands in the agent's trusted prompt line).
   */
  name?: string | null;
}

/** Where the install stopped. */
export type TemplateInstallStage =
  /** The packages it requires or builds on could not be resolved. */
  | "dependencies"
  /** The template it builds on (`compose`) is not on this pod. */
  | "compose"
  /** A definition failed the create door's checks (before anything was written). */
  | "validation"
  /** The create door stopped at a step (the space may exist, marked failed). */
  | "create"
  /** Nothing recognisable: still named as this template's failure. */
  | "internal";

/** A create-door step, as identifiers only. */
export interface TemplateInstallStep {
  /** `relations`, `profiles`, `views`, `entities`, `home`, … */
  kind: string;
  /** The step's own subject (a kind slug, a view key), when it is a slug. */
  subject?: string;
  /** A relation step's ends. */
  from?: string;
  to?: string;
}

/** The safe reading of one failed template install. */
export interface TemplateInstallFailure {
  /** How the sentence names the template (catalog name, else its slug). */
  template: string;
  stage: TemplateInstallStage;
  step?: TemplateInstallStep;
  /** The kinds (profile slugs) it found missing, at most {@link MAX_KINDS}. */
  missingKinds?: string[];
  /** The template whose definition failed, when it is not this one (a dependency). */
  dependency?: string;
  /** A dependency cycle: the slug that is its own ancestor. */
  cycleAt?: string;
}

/** A slug, a key, a kind: what may be named. Never a sentence, never a value. */
const SAFE_SLUG = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,63}$/;
/** A step's kind word (`relations`, `relations-seed`, `layout.primarySurface`). */
const SAFE_STEP_KIND = /^[A-Za-z][A-Za-z.-]{0,39}$/;
/** A catalog display name: letters, digits, spaces and a few marks. */
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} &'’._+-]{0,63}$/u;
const MAX_KINDS = 3;

const safeSlug = (raw: string | undefined | null): string | undefined => {
  const s = raw?.trim();
  return s && SAFE_SLUG.test(s) ? s : undefined;
};

/**
 * Mark `err` as the failure of installing template `ctx`. Returns `err`
 * unchanged (same object, class and message); a non-object is returned as is.
 */
export function attachTemplateInstallContext<E>(
  err: E,
  ctx: TemplateInstallContext
): E {
  if (!err || typeof err !== "object") return err;
  try {
    Object.defineProperty(err, CONTEXT_KEY, {
      value: { slug: ctx.slug, name: ctx.name ?? null },
      enumerable: false,
      configurable: true,
    });
  } catch {
    // A frozen error keeps its old reading.
  }
  return err;
}

function contextOf(err: unknown): TemplateInstallContext | undefined {
  if (!err || typeof err !== "object") return undefined;
  const raw = (err as Record<string, unknown>)[CONTEXT_KEY];
  if (!raw || typeof raw !== "object") return undefined;
  const { slug, name } = raw as { slug?: unknown; name?: unknown };
  return typeof slug === "string"
    ? { slug, name: typeof name === "string" ? name : null }
    : undefined;
}

/** True when {@link attachTemplateInstallContext} marked this error. */
export function hasTemplateInstallContext(err: unknown): boolean {
  return contextOf(err) !== undefined;
}

const STEP_ERROR =
  /Workspace creation failed at step '([^']{1,200})'(?::\s*([\s\S]*))?/;
const VALIDATION_ERROR = /Definition validation failed for '([^']{1,200})'/;
const CYCLE_ERROR = /Cyclic template dependency detected: "([^"]{1,100})"/;
/** The create door's cross-reference refusals (`collectCrossRefErrors`). */
const UNDECLARED_KIND =
  /(?:targetProfileSlug|sourceProfileSlug|scopeProfile|profileSlug) '([^']{1,100})' not in definition\.profiles/g;
/** A system kind the pod does not carry (`resolveSystemProfileIds`). */
const MISSING_SYSTEM_KINDS =
  /system profiles? ((?:'[^']{1,100}'(?:,\s*)?)+) not found/;
/** The relations step's own refusal (`Profile slug 'company' was not found`). */
const MISSING_PROFILE_SLUG = /Profile slug '([^']{1,100})' (?:was )?not found/g;

function pushKind(out: string[], raw: string | undefined): void {
  const slug = safeSlug(raw);
  if (slug && !out.includes(slug) && out.length < MAX_KINDS) out.push(slug);
}

function missingKindsOf(message: string): string[] {
  const out: string[] = [];
  for (const re of [UNDECLARED_KIND, MISSING_PROFILE_SLUG]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(message)) !== null) pushKind(out, m[1]);
  }
  const sys = MISSING_SYSTEM_KINDS.exec(message);
  if (sys?.[1]) {
    for (const quoted of sys[1].matchAll(/'([^']{1,100})'/g)) {
      pushKind(out, quoted[1]);
    }
  }
  return out;
}

/**
 * A create-door step label (`handleStepError`'s first argument) as
 * identifiers: `relations[a->b]`, `relations-seed[a->b]`,
 * `profiles[deal].properties[stage]`, `views[Pipeline]`,
 * `entities[deal:Some title]`, `home`, `layout.primarySurface`. A part that is
 * not a slug (a view's display name, a seed's title) is left out.
 */
export function parseStepLabel(label: string): TemplateInstallStep | undefined {
  const m = /^([A-Za-z][A-Za-z.-]{0,39})(?:\[([^\]]{0,200})\])?/.exec(label);
  if (!m || !SAFE_STEP_KIND.test(m[1]!)) return undefined;
  const kind = m[1]!;
  const inner = m[2];
  if (inner === undefined) return { kind };
  const arrow = inner.split("->");
  if (arrow.length === 2) {
    const from = safeSlug(arrow[0]);
    const to = safeSlug(arrow[1]);
    return {
      kind,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }
  // `entities[profile:title]`: the profile is the slug, the title is content.
  const subject = safeSlug(kind === "entities" ? inner.split(":")[0] : inner);
  return { kind, ...(subject ? { subject } : {}) };
}

function templateLabel(ctx: TemplateInstallContext): string {
  const name = ctx.name?.trim();
  if (name && SAFE_NAME.test(name)) return name;
  return safeSlug(ctx.slug) ?? "the template";
}

/**
 * The safe reading of a thrown template-install failure, or undefined when
 * the error carries no template context. Reads only identifiers.
 */
export function readTemplateInstallFailure(
  err: unknown
): TemplateInstallFailure | undefined {
  const ctx = contextOf(err);
  if (!ctx) return undefined;
  const template = templateLabel(ctx);
  const name = (err as { name?: unknown }).name;
  const message =
    err instanceof Error
      ? err.message
      : typeof (err as { message?: unknown }).message === "string"
        ? (err as { message: string }).message
        : "";

  if (name === "ComposeBaseUnavailableError") {
    const deps = (err as { dependencies?: unknown }).dependencies;
    const base = Array.isArray(deps)
      ? (deps as Array<{ relation?: unknown; slug?: unknown }>).find(
          (d) => d?.relation === "compose"
        )
      : undefined;
    const dependency =
      typeof base?.slug === "string" ? safeSlug(base.slug) : undefined;
    return {
      template,
      stage: "compose",
      ...(dependency ? { dependency } : {}),
    };
  }

  const cycle = CYCLE_ERROR.exec(message);
  if (cycle) {
    const cycleAt = safeSlug(cycle[1]);
    return {
      template,
      stage: "dependencies",
      ...(cycleAt ? { cycleAt } : {}),
    };
  }

  // The label a definition error names (`for 'crm'`): a dependency when it is
  // not the template being installed.
  const validation = VALIDATION_ERROR.exec(message);
  const labelled = validation ? safeSlug(validation[1]) : undefined;
  const dependency =
    labelled && labelled !== safeSlug(ctx.slug) ? labelled : undefined;

  const step = STEP_ERROR.exec(message);
  if (step) {
    const parsed = parseStepLabel(step[1]!);
    const kinds = missingKindsOf(step[2] ?? "");
    return {
      template,
      stage: "create",
      ...(parsed ? { step: parsed } : {}),
      ...(kinds.length > 0 ? { missingKinds: kinds } : {}),
      ...(dependency ? { dependency } : {}),
    };
  }

  if (validation) {
    const kinds = missingKindsOf(message);
    return {
      template,
      stage: "validation",
      ...(kinds.length > 0 ? { missingKinds: kinds } : {}),
      ...(dependency ? { dependency } : {}),
    };
  }

  if (name === "DependencyResolutionError") {
    return { template, stage: "dependencies" };
  }
  return { template, stage: "internal" };
}

const quoteList = (slugs: string[]): string =>
  slugs.map((s) => `"${s}"`).join(", ");

function stepPhrase(step: TemplateInstallStep): string {
  if (step.from && step.to) return `${step.kind} (${step.from} → ${step.to})`;
  if (step.subject) return `${step.kind} (${step.subject})`;
  return step.kind;
}

/** Said after every definition defect: the person cannot fix it in the request. */
const AFTER_UPDATE = "Try again once Synap is updated, or report it to Synap.";
/** Said after a stop the pod could not explain. */
const AFTER_INTERNAL = "Try again, or report it to Synap if it fails again.";

/**
 * The person's sentence. English, like every other approval-failure sentence
 * (`safeFailureSentence`): a client translates through `errorClass`, never by
 * re-parsing this text. Built from identifiers only.
 */
export function templateInstallFailureSentence(
  f: TemplateInstallFailure
): string {
  const head = `Couldn't install the template "${f.template}"`;
  const kinds = f.missingKinds ?? [];
  const many = kinds.length > 1;
  // "the kind "company"" / "the kinds "company", "person"".
  const kindsNamed =
    kinds.length > 0
      ? `the ${many ? "kinds" : "kind"} ${quoteList(kinds)}`
      : null;
  const dependency = f.dependency
    ? `"${f.dependency}", a template it depends on,`
    : null;
  switch (f.stage) {
    case "compose":
      return f.dependency
        ? `${head} — the template it builds on, "${f.dependency}", isn't installed on this pod. Install "${f.dependency}" first, then try again.`
        : `${head} — the template it builds on isn't installed on this pod. Install it first, then try again.`;
    case "dependencies":
      return f.cycleAt
        ? `${head} — its dependencies loop back on "${f.cycleAt}". ${AFTER_UPDATE}`
        : `${head} — the templates it depends on couldn't be set up. ${AFTER_UPDATE}`;
    case "validation": {
      const whose = dependency ?? "its definition";
      return kindsNamed
        ? `${head} — ${whose} names ${kindsNamed}, which this pod doesn't have. ${AFTER_UPDATE}`
        : `${head} — ${dependency ? `${dependency} isn't` : "its definition isn't"} valid on this version of Synap. ${AFTER_UPDATE}`;
    }
    case "create": {
      const where = f.step ? ` at step ${stepPhrase(f.step)}` : "";
      const during = f.dependency
        ? ` while setting up "${f.dependency}", a template it depends on${where ? "," : ""}`
        : "";
      return kindsNamed
        ? `${head} — it stopped${during}${where}: ${kindsNamed} ${many ? "weren't" : "wasn't"} found on this pod. ${AFTER_UPDATE}`
        : `${head} — it stopped${during}${where}. ${AFTER_INTERNAL}`;
    }
    default:
      return `${head} — an internal error stopped it. ${AFTER_INTERNAL}`;
  }
}
