/**
 * Property Validation Service
 *
 * Validates and casts entity properties against profile schemas.
 */

import { parseRepeat } from "@synap-core/types/repeat";
import {
  type ProfileResolutionService,
  type EffectiveProperty,
} from "./profile-resolution-service.js";
import { PropertyValueType } from "../schema/property-defs.js";
import { suggestClosest } from "./did-you-mean.js";
import { resolvePropertyOptions } from "../utils/property-presentation.js";
import { SERVER_DERIVED_PROPERTY_KEYS } from "../utils/worked-in.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "property-validation-service" });

const VAULT_REF_RE =
  /^vault:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function isVaultReference(value: unknown): value is string {
  return typeof value === "string" && VAULT_REF_RE.test(value);
}

/**
 * Keys that live on the ENTITY ROW, not in the property bag. Callers
 * (EntityRepository.create, FacetRepository) merge `title` into the bag before
 * validating so a profile declaring a required `title` def is satisfied — it is
 * not an invented key, so it must never be reported as unmodeled (that would
 * warn on every create for the many profiles with no `title` def).
 */
const ENTITY_COLUMN_KEYS = new Set(["title"]);

/**
 * A property key the caller wrote that the profile does not model.
 * Reported, never rejected — see `ValidationResult.unmodeled`.
 */
export interface UnmodeledProperty {
  key: string;
  /** Closest VALID property slug, when one is close enough to be a likely typo. */
  didYouMean?: string;
  /** The kind's status field the value was moved to (a batch create). */
  movedTo?: string;
}

/**
 * One field a profile MODELS, as a writer needs it before the write: the key,
 * its type and the constraints `validateConstraints` below enforces. Without
 * it an agent told "`price` is unmodeled" could only guess what IS modelled
 * (fb1020: `offer` reported `price`/`description` unmodeled; a decision
 * `summary` over its 500-char limit rejected a whole 8-entity capture).
 * Flags are present only when true / set, so the list stays short.
 */
export interface ModeledField {
  key: string;
  /** valueType: string | number | boolean | date | entity_id | array | object | secret */
  type: string;
  required?: true;
  /** The closed set of admissible values (the one option resolver). */
  options?: string[];
  maxLength?: number;
  minLength?: number;
  min?: number;
  max?: number;
  format?: string;
  /** This field is the kind's lifecycle: it moves through the status door. */
  lifecycle?: true;
  /** The pod computes this field (0620): never write it. */
  computed?: true;
}

/**
 * Unknown keys whose nearest field is the kind's LIFECYCLE (`status` on a
 * decision, whose field is `decisionStatus`): stored verbatim, the value moves
 * nothing. Pure, over a validation result's `unmodeled` and `modeled`.
 */
export function misnamedLifecycleKeys(
  unmodeled: readonly UnmodeledProperty[],
  modeled: readonly ModeledField[]
): Array<{ key: string; field: string }> {
  const lifecycle = new Set(
    modeled.filter((f) => f.lifecycle).map((f) => f.key)
  );
  return unmodeled.flatMap((u) =>
    u.didYouMean && lifecycle.has(u.didYouMean)
      ? [{ key: u.key, field: u.didYouMean }]
      : []
  );
}

/**
 * `properties` with each misnamed lifecycle key moved to its field, never over
 * a value the field already has. Pure; `moved` is what actually moved.
 */
export function moveMisnamedLifecycle(
  properties: Record<string, unknown>,
  misnamed: ReadonlyArray<{ key: string; field: string }>
): {
  properties: Record<string, unknown>;
  moved: Array<{ key: string; field: string }>;
} {
  const out = { ...properties };
  const moved = misnamed.filter(
    (m) => Object.hasOwn(out, m.key) && !Object.hasOwn(out, m.field)
  );
  for (const { key, field } of moved) {
    out[field] = out[key];
    delete out[key];
  }
  return { properties: out, moved };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** Project one effective property onto the {@link ModeledField} a writer reads. */
export function describeModeledField(prop: EffectiveProperty): ModeledField {
  const constraints =
    prop.constraints && typeof prop.constraints === "object"
      ? (prop.constraints as Record<string, unknown>)
      : {};
  const options = resolvePropertyOptions(prop);
  const maxLength = finiteNumber(constraints.maxLength);
  const minLength = finiteNumber(constraints.minLength);
  const min = finiteNumber(constraints.min);
  const max = finiteNumber(constraints.max);
  return {
    key: prop.slug,
    type: String(prop.valueType),
    ...(prop.required ? { required: true as const } : {}),
    ...(options?.length ? { options } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
    ...(minLength !== undefined ? { minLength } : {}),
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(typeof constraints.format === "string"
      ? { format: constraints.format }
      : {}),
    ...(prop.isLifecycle ? { lifecycle: true as const } : {}),
    ...(prop.derived ? { computed: true as const } : {}),
  };
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  normalized: Record<string, unknown>;
  /**
   * Keys present in the payload that the profile (through this workspace's
   * lens) does not define. They are still STORED verbatim — the flexible-schema
   * tolerance is load-bearing for historical clients — but they are no longer
   * silent: callers surface them on the write receipt as `unmodeled` so an
   * agent that invented a key learns it invented one instead of reading a 200
   * as "modelled and queryable".
   *
   * Always present (possibly empty) so callers can read it without a guard.
   */
  unmodeled: UnmodeledProperty[];
  /**
   * Every field the profile models through this lens, in the resolver's order
   * — what the caller COULD have written. Always present (possibly empty: a
   * kind with no fields says so instead of leaving the caller to guess).
   */
  modeled: ModeledField[];
  /**
   * Every error above that a person can fix BY VALUE, as data: the key, the
   * rejected values and the nearest allowed one. `errors` stays the sentence
   * list every caller already reads; this is what a repair card is drawn from
   * (`services/proposals/repair-options.ts`), so it never re-parses the prose.
   * Always present (possibly empty).
   */
  issues: PropertyIssue[];
}

/**
 * One property a write cannot carry as it stands, in a shape a repair reads.
 *
 *  - `not_in_options`: a value outside the field's closed set (`options` on
 *    its {@link ModeledField}); `rejected` holds the values refused, and
 *    `didYouMean` the allowed one a single typo away, when there is one.
 *  - `required`: a required field with no value and no default.
 *  - `invalid`: any other refusal (type, length, range); `message` says which.
 */
export interface PropertyIssue {
  key: string;
  kind: "not_in_options" | "required" | "invalid";
  message: string;
  rejected?: string[];
  didYouMean?: string;
}

/** The refusals of a closed set among `issues`, typed for `PropertyValidationError`. */
export function refusedOptionsOf(
  issues: readonly PropertyIssue[]
): Array<{ field: string; rejected: string[] }> {
  return issues.flatMap((i) =>
    i.kind === "not_in_options" && i.rejected
      ? [{ field: i.key, rejected: i.rejected }]
      : []
  );
}

/** One constraint a value breaks; `rejected` only for a closed set. */
interface ConstraintFailure {
  message: string;
  rejected?: string[];
  didYouMean?: string;
}

export class PropertyValidationService {
  constructor(private profileResolution: ProfileResolutionService) {}

  /**
   * Validate properties against a profile.
   *
   * When `workspaceId` is provided, validation runs through that workspace's
   * lens — overlay props owned by other workspaces are ignored, so writing
   * to them produces "unknown property" rather than a type error. This
   * matches the rendering contract: a workspace can only see/write its own
   * base+overlay set.
   */
  async validateProperties(
    properties: Record<string, unknown>,
    profileId: string,
    workspaceId?: string | null,
    opts?: {
      /**
       * When false, missing `required` properties are not errors — provided
       * values are still type-checked/cast, and defaults still apply. Used by
       * facet attach/update: a facet is progressive-enrichment territory
       * ("ask MINIMUM to exist"), and a converted role-profile can carry
       * vestigial kind-identity defs (e.g. a required `title`) that live on
       * the parent entity, never the facet.
       */
      enforceRequired?: boolean;
    }
  ): Promise<ValidationResult> {
    const errors: string[] = [];
    const issues: PropertyIssue[] = [];
    const unmodeled: UnmodeledProperty[] = [];
    const normalized: Record<string, unknown> = { ...properties };
    const enforceRequired = opts?.enforceRequired !== false;

    // Get effective properties (with inheritance + workspace filter)
    const effectiveProperties =
      await this.profileResolution.getEffectiveProperties(
        profileId,
        workspaceId
      );

    // Check required properties
    for (const prop of effectiveProperties) {
      if (prop.required && !(prop.slug in normalized)) {
        // Use default value if available
        if (prop.defaultValue !== null && prop.defaultValue !== undefined) {
          normalized[prop.slug] = prop.defaultValue;
        } else if (enforceRequired) {
          const message = `Property '${prop.slug}' is required`;
          errors.push(message);
          issues.push({ key: prop.slug, kind: "required", message });
        }
      }
    }

    // Validate and cast each property
    for (const [key, value] of Object.entries(normalized)) {
      const prop = effectiveProperties.find((p) => p.slug === key);

      if (!prop) {
        // Unknown property — STILL ACCEPTED (flexible schema; historical
        // clients depend on the tolerance) but no longer silent. Before, this
        // `continue` carried a promise of a warning that did not exist, and the
        // key was stored verbatim in JSONB: an agent that invented a property
        // key got a 200 and believed it worked. The structured `unmodeled`
        // entry IS the report — it reaches the caller on the write receipt with
        // a recovery hint. The log line is therefore duplicate reporting and
        // stays at DEBUG: flexible-schema clients legitimately send extra keys
        // on every write, and a warn per key would be steady noise.
        if (ENTITY_COLUMN_KEYS.has(key)) continue;
        // Stamped by the server on any kind (`utils/worked-in.ts`), not
        // written by this caller: kept, never reported.
        if (SERVER_DERIVED_PROPERTY_KEYS.has(key)) continue;
        const didYouMean = suggestClosest(
          key,
          effectiveProperties.map((p) => p.slug)
        );
        unmodeled.push(didYouMean ? { key, didYouMean } : { key });
        logger.debug(
          { profileId, workspaceId, key, didYouMean },
          `Unknown property '${key}' is not modelled by this profile — stored verbatim, not queryable` +
            (didYouMean ? ` (did you mean '${didYouMean}'?)` : "")
        );
        continue;
      }

      try {
        // Cast value to correct type
        const casted = await this.castPropertyValue(value, prop);
        normalized[key] = casted;

        // Validate constraints. Each message names the key: "String length
        // 612 is greater than maximum 500" alone did not say WHICH of an
        // 8-entity capture's fields broke the limit.
        for (const failure of this.validateConstraints(casted, prop)) {
          const message = `Property '${key}': ${failure.message}`;
          errors.push(message);
          issues.push(
            failure.rejected
              ? {
                  key,
                  kind: "not_in_options",
                  message,
                  rejected: failure.rejected,
                  ...(failure.didYouMean
                    ? { didYouMean: failure.didYouMean }
                    : {}),
                }
              : { key, kind: "invalid", message }
          );
        }
      } catch (error) {
        const message = `Property '${key}': ${error instanceof Error ? error.message : String(error)}`;
        errors.push(message);
        issues.push({ key, kind: "invalid", message });
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      normalized,
      // Unmodeled keys never make the result invalid — they are a receipt
      // signal, not a rejection.
      unmodeled,
      modeled: effectiveProperties.map(describeModeledField),
      issues,
    };
  }

  /**
   * PROPOSE-TIME PREFLIGHT — "never queue what can't materialize".
   *
   * Required-property validation (this service, via `validateProperties`) runs
   * only at MATERIALIZE time inside `EntityRepository.create`. A proposal-gated
   * entity-create therefore used to file a pending proposal WITHOUT this check,
   * and the missing-required failure surfaced only when the human clicked
   * APPROVE (a `file` op with no `storageKey` is the observed bug). This is the
   * SAME validation the materializer runs — invoked BEFORE the proposal is
   * filed so a structurally un-materializable op is rejected at propose time,
   * with a message naming the missing required property + the profile.
   *
   * Merge mirrors the materialize path EXACTLY so there are no false positives:
   * `entities.create` folds `profile.defaultValues` into the properties, then
   * `EntityRepository.create` merges the entity-level `title` before validating
   * (both the kind path and the role-adapter's strict 1a check). Passing
   * `profileDefaults` + `title` here reproduces that effective bag. Returns
   * `{ valid, errors, unmodeled }` — propose-time discards the normalized bag
   * (nothing is stored yet); the errors already name each missing-required/type
   * violation, and `unmodeled` names the keys the profile does not model, so a
   * capture can report an invented key BEFORE it is stored verbatim.
   */
  async validateEntityCreateForProposal(
    properties: Record<string, unknown>,
    profileId: string,
    workspaceId?: string | null,
    opts?: { title?: string; profileDefaults?: Record<string, unknown> }
  ): Promise<{
    valid: boolean;
    errors: string[];
    unmodeled: UnmodeledProperty[];
    modeled: ModeledField[];
    issues: PropertyIssue[];
    /**
     * The kind's status sent under another key, validated as its field: the
     * caller moves it in its own bag with `moveMisnamedLifecycle` (a batch
     * lane), or refuses the write with the field's name (an agent's create).
     */
    moved: Array<{ key: string; field: string }>;
  }> {
    const check = (bag: Record<string, unknown>) => {
      const merged: Record<string, unknown> = {
        ...(opts?.profileDefaults ?? {}),
        ...bag,
      };
      if (opts?.title !== undefined && !("title" in merged)) {
        merged.title = opts.title;
      }
      return this.validateProperties(merged, profileId, workspaceId, {
        enforceRequired: true,
      });
    };
    let result = await check(properties);
    const { properties: movedBag, moved } = moveMisnamedLifecycle(
      properties,
      misnamedLifecycleKeys(result.unmodeled, result.modeled)
    );
    if (moved.length > 0) result = await check(movedBag);
    return {
      valid: result.valid,
      errors: result.errors,
      unmodeled: [
        ...result.unmodeled,
        ...moved.map((m) => ({
          key: m.key,
          didYouMean: m.field,
          movedTo: m.field,
        })),
      ],
      modeled: result.modeled,
      issues: result.issues,
      moved,
    };
  }

  /**
   * Cast property value to correct type
   */
  async castPropertyValue(
    value: unknown,
    propertyDef: EffectiveProperty
  ): Promise<unknown> {
    if (value === null || value === undefined) {
      return propertyDef.defaultValue !== null
        ? propertyDef.defaultValue
        : value;
    }

    switch (propertyDef.valueType) {
      case PropertyValueType.STRING:
        return String(value);

      case PropertyValueType.NUMBER: {
        const num = Number(value);
        if (isNaN(num)) {
          throw new Error(`Cannot cast to number: ${value}`);
        }
        return num;
      }

      case PropertyValueType.BOOLEAN:
        if (typeof value === "boolean") return value;
        if (typeof value === "string") {
          return value.toLowerCase() === "true" || value === "1";
        }
        return Boolean(value);

      case PropertyValueType.DATE:
        if (value instanceof Date) return value;
        if (typeof value === "string") {
          const date = new Date(value);
          if (isNaN(date.getTime())) {
            throw new Error(`Invalid date: ${value}`);
          }
          return date;
        }
        throw new Error(`Cannot cast to date: ${value}`);

      case PropertyValueType.ENTITY_ID:
        return String(value); // UUID as string

      case PropertyValueType.ARRAY:
        if (Array.isArray(value)) return value;
        if (typeof value === "string") {
          try {
            return JSON.parse(value);
          } catch {
            return [value]; // Single value as array
          }
        }
        return [value];

      case PropertyValueType.OBJECT:
        if (
          typeof value === "object" &&
          value !== null &&
          !Array.isArray(value)
        )
          return value;
        if (typeof value === "string") {
          try {
            return JSON.parse(value);
          } catch {
            throw new Error(`Cannot parse object: ${value}`);
          }
        }
        return { value }; // Wrap in object

      case PropertyValueType.SECRET: {
        const ref = String(value);
        if (!isVaultReference(ref)) {
          throw new Error(
            `Secret value must be a vault reference (vault://<uuid>), got: ${ref}`
          );
        }
        return ref;
      }

      default:
        return value;
    }
  }

  /**
   * Validate property constraints
   */
  private validateConstraints(
    value: unknown,
    propertyDef: EffectiveProperty
  ): ConstraintFailure[] {
    const errors: ConstraintFailure[] = [];
    const constraints =
      (propertyDef.constraints as Record<string, unknown>) || {};

    // Enum constraint
    if (constraints.enum && Array.isArray(constraints.enum)) {
      // A multi-select (valueType array) is valid when EVERY element is an
      // allowed option — comparing the whole array refused any 2+ selection.
      if (Array.isArray(value)) {
        const allowed = constraints.enum as unknown[];
        const unknown = value.filter((v) => !allowed.includes(v));
        if (unknown.length > 0) {
          errors.push({
            message: `Values '${unknown.join(", ")}' not in enum: ${allowed.join(", ")}`,
            rejected: unknown.map(String),
          });
        }
      } else if (!constraints.enum.includes(value)) {
        // `in_progress` for `in-progress`: the same case/separator fold the
        // key suggestion uses names the option the caller meant.
        const closest =
          typeof value === "string"
            ? suggestClosest(value, constraints.enum.map(String))
            : undefined;
        errors.push({
          message:
            `Value '${value}' not in enum: ${constraints.enum.join(", ")}` +
            (closest ? ` (did you mean '${closest}'?)` : ""),
          rejected: [String(value)],
          ...(closest ? { didYouMean: closest } : {}),
        });
      }
    }

    // Min/Max for numbers
    if (propertyDef.valueType === PropertyValueType.NUMBER) {
      const num = value as number;
      if (constraints.min !== undefined && num < (constraints.min as number)) {
        errors.push({
          message: `Value ${num} is less than minimum ${constraints.min}`,
        });
      }
      if (constraints.max !== undefined && num > (constraints.max as number)) {
        errors.push({
          message: `Value ${num} is greater than maximum ${constraints.max}`,
        });
      }
    }

    // String length constraints
    if (propertyDef.valueType === PropertyValueType.STRING) {
      const str = value as string;
      if (
        constraints.minLength !== undefined &&
        str.length < (constraints.minLength as number)
      ) {
        errors.push({
          message: `String length ${str.length} is less than minimum ${constraints.minLength}`,
        });
      }
      if (
        constraints.maxLength !== undefined &&
        str.length > (constraints.maxLength as number)
      ) {
        errors.push({
          message: `String length ${str.length} is greater than maximum ${constraints.maxLength}`,
        });
      }

      // Format constraints
      if (constraints.format === "email") {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(str)) {
          errors.push({ message: `Invalid email format: ${str}` });
        }
      }
      if (constraints.format === "uri") {
        try {
          new URL(str);
        } catch {
          errors.push({ message: `Invalid URI format: ${str}` });
        }
      }
      // A repeat rule (recurring items): the ONE parser decides, so a rule
      // the next-item door could not read is refused here, at write, with
      // the parser's reason, never stored to fail later in the sweep.
      if (constraints.format === "repeat") {
        const parsed = parseRepeat(str);
        if (!parsed.ok) {
          errors.push({ message: `Invalid repeat: ${parsed.reason}` });
        }
      }
      if (constraints.format === "date-time") {
        const date = new Date(str);
        if (isNaN(date.getTime())) {
          errors.push({ message: `Invalid date-time format: ${str}` });
        }
      }

      // Pattern (regex)
      if (constraints.pattern && typeof constraints.pattern === "string") {
        const regex = new RegExp(constraints.pattern);
        if (!regex.test(str)) {
          errors.push({
            message: `Value does not match pattern: ${constraints.pattern}`,
          });
        }
      }
    }

    return errors;
  }

  /**
   * Normalize properties (cast and apply defaults) through a workspace lens.
   */
  async normalizeProperties(
    properties: Record<string, unknown>,
    profileId: string,
    workspaceId?: string | null
  ): Promise<Record<string, unknown>> {
    const result = await this.validateProperties(
      properties,
      profileId,
      workspaceId
    );
    return result.normalized;
  }
}
