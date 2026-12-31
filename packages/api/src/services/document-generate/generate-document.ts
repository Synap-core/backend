/**
 * `document.generate`: render a record's pinned document template into the
 * record's BODY document. Domain-blind (rule `agnostic-backend`): the verb
 * names no kind, no property and no status. What a record means to a
 * template is CONFIGURATION, written in the template itself.
 *
 * THE TEMPLATE: a record carrying a `template-config` property (a
 * `DocumentTemplateSchema` with a `bindings` section beside it) and a body
 * document (the Markdown template). A record PINS a template by holding its id
 * in one of its own properties (for example a kind's entity reference to its
 * template kind). The verb finds the pin among the record's id-valued
 * properties: exactly one readable record carrying `template-config` must be
 * among them (none: `template_not_pinned`; several: `template_ambiguous`).
 *
 * THE BINDINGS (`template-config.bindings`), one per declared field path:
 *   { "from": "title" }                            the record's own title
 *   { "from": "property", "property": "<slug>" }   one of its properties
 *   { "from": "reference", "property": "<slug>", "kind"?: "<kind>" }
 *                                                  the title of the record that
 *                                                  property names; with `kind`,
 *                                                  it must be of that kind
 *                                                  (kind or worn role)
 * A declared field with no binding has no value (the renderer judges required,
 * default or miss). The field's declared type shapes the read, nothing else is
 * coerced: a `date` stored as a UTC-midnight instant reads as that day; a
 * `rows` value stored as a JSON string is parsed.
 *
 * Reads, all through the caller's access floor (`scopedDb`, no lens: the
 * template and the referenced records may live in other spaces than the
 * record; a lens would hide what the person may read, the floor still
 * decides): the record; then ONE read of every record its id-valued
 * properties name (the pin and the references); then, only for references
 * bound with a `kind`, ONE read that holds each to its kind; then the
 * template's body through the document read floor (`loadReadableDocument`).
 *
 * THE FREEZE: only a record whose current status is in the `open` lifecycle
 * CATEGORY is generated (the kind declares which statuses are open); any other
 * category, or no status, is refused (`not_open`). It is checked when the
 * verb runs, not again when a proposed write is approved.
 *
 * THE WRITE: ONE `replace_all` through the document patch door
 * (`applyDocumentPatch`: the caller's edit floor, then
 * `checkPermissionOrPropose`); an agent's write is a proposal and `proposed`
 * is success. The door's FORBIDDEN is the named refusal `body_write_refused`.
 *
 * Refusals are `VerbRefusal`s with a stable `code` (DOCUMENT_GENERATE_REFUSALS):
 * nothing is written. An EMPTY result and a FAILED read are different facts:
 * no template, an unreadable record or an empty template is a named refusal,
 * never an empty document. A render the template refuses (a required value
 * missing, a value of the wrong shape, a template or schema problem) is
 * RETURNED, `status: "not_rendered"`, and writes nothing.
 */
import {
  db,
  and,
  eq,
  or,
  inArray,
  isNull,
  entities,
  drizzleSql,
  profileSlugScopeConditionFromRows,
} from "@synap/database";
import { storage } from "@synap/storage";
import {
  renderDocumentTemplate,
  type DocumentField,
  type DocumentTemplateInvalidValue,
  type DocumentTemplateMiss,
  type DocumentTemplateProblem,
  type DocumentTemplateSchema,
} from "@synap-core/types/document-template";
import { isUuid } from "@synap-core/types/property-render";
import {
  resolveObjectNoun,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import type { FailureErrorClass } from "@synap-core/types/failures";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  assertKnownProfileSlug,
  UnknownProfileSlugError,
} from "../../utils/assert-known-profile-slug.js";
import { resolveFacetVisibilityScope } from "../../utils/workspace-membership.js";
import { loadReadableDocument } from "../../utils/document-edit-access.js";
import {
  applyDocumentPatch,
  loadPatchDocument,
  type ApplyDocumentPatchResult,
} from "../document-patch/apply-document-patch.js";
import { isNoReleaseMiss } from "../document-patch/document-at.js";
import { releasedBodyFor } from "../document-patch/read-document-at.js";
import { VerbRefusal } from "../capabilities/verb-refusal.js";

/** The property a template record carries: its schema and bindings (JSON). */
export const TEMPLATE_CONFIG_PROPERTY = "template-config";

/** The lifecycle category a record must be in to be generated. */
export const GENERATE_CATEGORY = "open";

/** The author stamped when no agent identity reaches the verb. */
export const DOCUMENT_GENERATE_AUTHOR = "verb:document.generate";

/** Every refusal, by code, with the failure class the approval records. */
export const DOCUMENT_GENERATE_REFUSALS = {
  kind_missing: "kind_missing",
  record_not_found: "target_missing",
  not_open: "conflict",
  no_body: "missing_field",
  template_not_pinned: "missing_field",
  template_ambiguous: "validation",
  template_no_body: "missing_field",
  template_not_released: "permission",
  template_empty: "validation",
  template_config_invalid: "validation",
  reference_unreadable: "target_missing",
  currency_mismatch: "validation",
  body_write_refused: "permission",
} as const satisfies Record<string, FailureErrorClass>;

export type DocumentGenerateRefusal = keyof typeof DOCUMENT_GENERATE_REFUSALS;

function refuse(code: DocumentGenerateRefusal, message: string): never {
  throw new VerbRefusal(message, DOCUMENT_GENERATE_REFUSALS[code], code);
}

export type GenerateDocumentResult =
  | {
      status: "rendered";
      documentId: string;
      misses: DocumentTemplateMiss[];
      /** The patch door's answer: `applied`, or `proposed` (success). */
      write: ApplyDocumentPatchResult;
    }
  | {
      status: "not_rendered";
      missing: string[];
      invalid: DocumentTemplateInvalidValue[];
      problems: DocumentTemplateProblem[];
    };

export interface GenerateDocumentInput {
  userId: string;
  entityId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  ambientSessionId?: string | null;
}

export type TemplateBinding =
  | { from: "title" }
  | { from: "property"; property: string }
  | { from: "reference"; property: string; kind?: string };

export interface TemplateConfig {
  schema: DocumentTemplateSchema;
  bindings: Record<string, TemplateBinding>;
}

/** A json property: the value, or the parse of a JSON string of one. */
function readJsonProperty(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    // Not JSON: handed on as written, so the renderer names it invalid.
    return raw;
  }
}

/**
 * A stored date as the template's `YYYY-MM-DD`. A date-only string is kept;
 * an ISO instant at UTC midnight (how imports store a date) is that same
 * calendar day. Anything else is handed on as written: the renderer refuses
 * it by path (`invalid`), nothing is guessed across a time zone.
 */
function readDate(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const m = /^(\d{4}-\d{2}-\d{2})T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)$/.exec(
    raw
  );
  return m ? m[1] : raw;
}

const present = (v: unknown): boolean =>
  v !== undefined && v !== null && v !== "";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function configInvalid(why: string): never {
  refuse(
    "template_config_invalid",
    `The template's "${TEMPLATE_CONFIG_PROPERTY}" ${why}`
  );
}

function readBinding(path: string, raw: unknown): TemplateBinding {
  if (!isRecord(raw)) configInvalid(`binding "${path}" is not an object.`);
  const property = raw.property;
  const kind = raw.kind;
  switch (raw.from) {
    case "title":
      return { from: "title" };
    case "property":
      if (typeof property !== "string" || property === "")
        configInvalid(`binding "${path}" names no property.`);
      return { from: "property", property };
    case "reference":
      if (typeof property !== "string" || property === "")
        configInvalid(`binding "${path}" names no property.`);
      if (kind !== undefined && (typeof kind !== "string" || kind === ""))
        configInvalid(`binding "${path}" has a kind that is not a slug.`);
      return {
        from: "reference",
        property,
        ...(typeof kind === "string" ? { kind } : {}),
      };
    default:
      configInvalid(
        `binding "${path}" reads from "${String(raw.from)}" (title, property or reference).`
      );
  }
}

/** The template's schema and bindings, or a named refusal: never a guess. */
export function readTemplateConfig(raw: unknown): TemplateConfig {
  const parsed = readJsonProperty(raw);
  if (!isRecord(parsed) || !Array.isArray(parsed.fields)) {
    configInvalid(
      'is not a document template schema (a JSON object with a "fields" list).'
    );
  }
  const declared = new Set(
    (parsed.fields as unknown[]).flatMap((f) =>
      isRecord(f) && typeof f.name === "string" ? [f.name] : []
    )
  );
  const rawBindings = parsed.bindings ?? {};
  if (!isRecord(rawBindings))
    configInvalid('has "bindings" that is not an object.');
  const bindings: Record<string, TemplateBinding> = {};
  for (const [path, b] of Object.entries(rawBindings)) {
    if (!declared.has(path))
      configInvalid(`binds "${path}", which is not a declared field.`);
    bindings[path] = readBinding(path, b);
  }
  const schema: Record<string, unknown> = { ...parsed };
  delete schema.bindings;
  return { schema: schema as unknown as DocumentTemplateSchema, bindings };
}

/** The template's currency code, when the schema states one as text. */
function schemaCurrencyCode(schema: DocumentTemplateSchema): string | null {
  const currency: unknown = schema.currency;
  if (!isRecord(currency)) return null;
  return typeof currency.code === "string" ? currency.code : null;
}

/** Put `value` at a dotted path; a path through a value is a config error. */
function setPath(
  data: Record<string, unknown>,
  path: string,
  value: unknown
): void {
  const keys = path.split(".");
  let at = data;
  for (const key of keys.slice(0, -1)) {
    const next = at[key] ?? (at[key] = {});
    if (!isRecord(next))
      configInvalid(`binds "${path}" through "${key}", which holds a value.`);
    at = next;
  }
  at[keys[keys.length - 1]!] = value;
}

/** A bound value read as its declared field type shapes it. */
function shapeValue(field: DocumentField | undefined, raw: unknown): unknown {
  if (field?.type === "date") return readDate(raw);
  if (field?.type === "rows") return readJsonProperty(raw);
  return raw;
}

/**
 * The template data: each binding resolved against the record, its
 * properties and the titles of the records it references.
 */
export function bindTemplateData(
  config: TemplateConfig,
  record: { title: string | null; properties: Record<string, unknown> },
  referenceTitles: ReadonlyMap<string, string>
): Record<string, unknown> {
  const fields = new Map<string, DocumentField>();
  for (const f of config.schema.fields as readonly unknown[]) {
    if (isRecord(f) && typeof f.name === "string")
      fields.set(f.name, f as unknown as DocumentField);
  }
  const data: Record<string, unknown> = {};
  for (const [path, binding] of Object.entries(config.bindings)) {
    let value: unknown;
    if (binding.from === "title") value = record.title;
    else if (binding.from === "property")
      value = shapeValue(fields.get(path), record.properties[binding.property]);
    else {
      const id = record.properties[binding.property];
      value = isUuid(id) ? referenceTitles.get(id) : undefined;
    }
    if (present(value)) setPath(data, path, value);
  }
  return data;
}

type FacetScope = Awaited<ReturnType<typeof resolveFacetVisibilityScope>>;

/** The kind condition of the polymorphic door (kind OR worn role). */
async function kindCondition(slug: string, facetScope: FacetScope) {
  const rows = await assertKnownProfileSlug(db, slug).catch((err: unknown) => {
    if (err instanceof UnknownProfileSlugError) {
      refuse(
        "kind_missing",
        `This pod has no ${resolveObjectNoun(slug)} kind, which the template's binding names.`
      );
    }
    throw err;
  });
  return profileSlugScopeConditionFromRows(db, slug, rows, facetScope);
}

export async function generateDocument(
  input: GenerateDocumentInput
): Promise<GenerateDocumentResult> {
  const scoped = scopedDb(AccessContext.operator({ userId: input.userId }));

  // 1. The record, through the caller's floor: one they cannot read does not
  //    exist for them.
  const record = await scoped.findFirst<{
    id: string;
    type: string | null;
    title: string | null;
    status: string | null;
    statusCategory: string | null;
    documentId: string | null;
    properties: Record<string, unknown> | null;
  }>(entities, {
    where: and(eq(entities.id, input.entityId), isNull(entities.deletedAt)),
    columns: {
      id: true,
      type: true,
      title: true,
      status: true,
      statusCategory: true,
      documentId: true,
      properties: true,
    },
  });
  if (!record) {
    refuse("record_not_found", "No record with this id that you can read.");
  }
  const noun = resolveObjectNoun(record.type) || "record";
  // 2. Only while its status is in the open category (declared by its kind).
  if (record.statusCategory !== GENERATE_CATEGORY) {
    refuse(
      "not_open",
      `This ${noun} is "${resolveStatusLabel(record.status) || "without a status"}": only a ${noun} whose status is still open is generated. To change one past that, make a new version.`
    );
  }
  if (!record.documentId) {
    refuse(
      "no_body",
      `This ${noun} has no body document to write into. Create and attach one first (synap_create_document with its entityId).`
    );
  }
  const props = record.properties ?? {};

  // 3. ONE read of every record its id-valued properties name: the pinned
  //    template and the references. Only the config key is projected.
  const namedIds = [...new Set(Object.values(props).filter(isUuid))];
  const named =
    namedIds.length > 0
      ? await scoped.findMany<{
          id: string;
          title: string | null;
          documentId: string | null;
          templateConfig: unknown;
        }>(entities, {
          where: and(
            inArray(entities.id, namedIds),
            isNull(entities.deletedAt)
          ),
          columns: { id: true, title: true, documentId: true },
          extras: {
            templateConfig:
              drizzleSql`${entities.properties} -> ${drizzleSql.raw(`'${TEMPLATE_CONFIG_PROPERTY}'`)}`.as(
                "template_config"
              ),
          },
        })
      : [];
  const templates = named.filter((r) => present(r.templateConfig));
  if (templates.length === 0) {
    refuse(
      "template_not_pinned",
      `This ${noun} names no template you can read (a record carrying "${TEMPLATE_CONFIG_PROPERTY}").`
    );
  }
  if (templates.length > 1) {
    refuse(
      "template_ambiguous",
      `This ${noun} names ${templates.length} templates; it must name exactly one.`
    );
  }
  const template = templates[0]!;
  const config = readTemplateConfig(template.templateConfig);

  // 4. The references the bindings read, held to the kind each binding names
  //    (ONE read for all of them).
  const titleById = new Map(named.map((r) => [r.id, r.title ?? ""]));
  const facetScope = await resolveFacetVisibilityScope(input.userId, undefined);
  const refs = Object.entries(config.bindings).flatMap(([path, b]) =>
    b.from === "reference" ? [{ path, ...b }] : []
  );
  const kinded: Array<{ property: string; id: string; kind: string }> = [];
  for (const ref of refs) {
    const raw = props[ref.property];
    if (!present(raw)) continue;
    if (!isUuid(raw) || !titleById.has(raw)) {
      refuse(
        "reference_unreadable",
        `"${ref.property}" does not name a record you can read.`
      );
    }
    if (ref.kind)
      kinded.push({ property: ref.property, id: raw, kind: ref.kind });
  }
  if (kinded.length > 0) {
    const conditions = await Promise.all(
      kinded.map((k) => kindCondition(k.kind, facetScope))
    );
    const ofKind = await scoped.findMany<{ id: string }>(entities, {
      where: and(
        isNull(entities.deletedAt),
        or(...kinded.map((k, i) => and(eq(entities.id, k.id), conditions[i]!)))
      ),
      columns: { id: true },
    });
    // A row comes back when its id matched under SOME binding's kind: an id
    // two bindings name with different kinds must hold both, so it is
    // checked per binding, not per row.
    for (const [i, k] of kinded.entries()) {
      const others = kinded.filter(
        (o, j) => j !== i && o.id === k.id && o.kind !== k.kind
      );
      if (!ofKind.some((r) => r.id === k.id) || others.length > 0) {
        refuse(
          "reference_unreadable",
          `"${k.property}" does not name a ${resolveObjectNoun(k.kind)} you can read.`
        );
      }
    }
  }

  const data = bindTemplateData(
    config,
    { title: record.title, properties: props },
    titleById
  );
  // The record's `currency`, when bound, must be the one the template is
  // written for. Compared only when the schema states a code as text: a
  // malformed currency is the core's to report (`bad-currency`).
  const templateCurrency = schemaCurrencyCode(config.schema);
  const currency = data.currency;
  if (
    templateCurrency !== null &&
    typeof currency === "string" &&
    currency.toUpperCase() !== templateCurrency.toUpperCase()
  ) {
    refuse(
      "currency_mismatch",
      `This ${noun} is in ${currency}; its template is written for ${templateCurrency}.`
    );
  }

  // 5. The template's body, through the document read floor.
  if (!template.documentId) {
    refuse("template_no_body", "The pinned template has no body document.");
  }
  const templateDoc = await loadReadableDocument(
    input.userId,
    template.documentId
  ).catch((err: unknown) => {
    if ((err as { code?: string }).code === "NOT_FOUND") {
      refuse(
        "template_no_body",
        "The pinned template's body is not a document you can read."
      );
    }
    throw err;
  });
  if (!templateDoc.storageKey) {
    refuse(
      "template_no_body",
      "The pinned template's body has no stored text."
    );
  }
  // The version this person gets, as `documents.get` decides it.
  const released = await releasedBodyFor(input.userId, templateDoc).catch(
    (err: unknown) => {
      if (isNoReleaseMiss(err)) {
        refuse(
          "template_not_released",
          "The pinned template has no released version yet, and released versions are what you can read. Ask its owner to release it."
        );
      }
      throw err;
    }
  );
  // A failed download throws: a failed read is never an empty template.
  const templateText =
    released?.content ??
    (await storage.downloadBuffer(templateDoc.storageKey)).toString("utf-8");
  if (templateText.trim() === "") {
    refuse("template_empty", "The pinned template's body is empty.");
  }

  // 6. Render. A refused render is returned, and nothing is written. The core
  //    reports a malformed schema as problems; a shape it cannot even walk
  //    (a null where an object belongs) is a named refusal, not a crash.
  let rendered: ReturnType<typeof renderDocumentTemplate>;
  try {
    rendered = renderDocumentTemplate(templateText, config.schema, data);
  } catch (err) {
    if (err instanceof TypeError) {
      configInvalid(
        `cannot be read as a document template schema (${err.message}).`
      );
    }
    throw err;
  }
  if (!rendered.ok) {
    return {
      status: "not_rendered",
      missing: rendered.missing,
      invalid: rendered.invalid,
      problems: rendered.problems,
    };
  }

  // 7. The write: ONE replace_all through the governed patch door. Its
  //    FORBIDDEN (no edit right, a person's section, an embed, a denied
  //    write) is a named refusal carrying the door's own sentence.
  const agentUserId = input.agentUserId ?? null;
  const base = await loadPatchDocument(record.documentId);
  const write = await applyDocumentPatch({
    userId: input.userId,
    agentUserId,
    ...(agentUserId ? {} : { systemAuthor: DOCUMENT_GENERATE_AUTHOR }),
    documentId: record.documentId,
    baseRevision: base.contentRevision,
    ops: [{ op: "replace_all", content: rendered.markdown }],
    provenanceSessionId: input.sessionId ?? null,
    ambientSessionId: input.ambientSessionId ?? null,
  }).catch((err: unknown) => {
    if ((err as { code?: string }).code === "FORBIDDEN") {
      refuse(
        "body_write_refused",
        `This ${noun}'s body cannot be replaced: ${(err as Error).message}`
      );
    }
    throw err;
  });
  return {
    status: "rendered",
    documentId: record.documentId,
    misses: rendered.misses,
    write,
  };
}
