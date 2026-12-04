/**
 * `document.generate`: render a DRAFT estimate's pinned template into the
 * estimate's BODY document (estimate slice one, decision e480340b; scope doc
 * of session f4d1244f §3-§4).
 *
 * Reads, all through the caller's access floor (`scopedDb`, no lens: the
 * caller's whole floor, because the template, the client and the deal live in
 * other spaces than the estimate; a lens would hide what the person may read):
 *   1. the estimate (kind `estimate`, through the polymorphic kind door);
 *   2. together: the template it pins (`estimate-template`, kind
 *      `brand-template`), and the titles of the client (`client`, a kind or a
 *      worn role) and the deal (`deal`) it references, ONE read for both, each
 *      held to its kind: a reference to any other record is refused;
 *   3. the template's body document, through the document read floor
 *      (`loadReadableDocument`), then its bytes.
 * Then `renderDocumentTemplate` (`@synap-core/types/document-template`, the
 * one renderer), and the write: ONE `replace_all` through the document patch
 * door (`applyDocumentPatch`, which checks the caller may edit the body and
 * governs the write with `checkPermissionOrPropose`; an agent's write is a
 * proposal, and `proposed` is success).
 *
 * Refusals are `VerbRefusal`s with a stable `code` (DOCUMENT_GENERATE_REFUSALS):
 * nothing is read past them and nothing is written. An EMPTY result and a
 * FAILED read are different facts: a missing template, an unreadable record or
 * an empty template is a named refusal, never an empty document. A render the
 * template refuses (a required value missing, a value of the wrong shape, a
 * template problem) is RETURNED, `status: "not_rendered"` with `missing`,
 * `invalid` and `problems`, and writes nothing.
 *
 * Only a `draft` estimate is generated: from `sent` on the body is the
 * document that went out and is never regenerated (a change is a new version).
 *
 * Not here (slice one): numbering, PDF, sending, freezing beyond the draft
 * check, template lookup by project / brand / deal type (only the pin), and
 * creating a missing body (refused, `estimate_no_body`).
 */
import {
  db,
  and,
  eq,
  or,
  isNull,
  entities,
  profileSlugScopeConditionFromRows,
} from "@synap/database";
import { storage } from "@synap/storage";
import {
  renderDocumentTemplate,
  type DocumentTemplateInvalidValue,
  type DocumentTemplateMiss,
  type DocumentTemplateProblem,
  type DocumentTemplateSchema,
} from "@synap-core/types/document-template";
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
import { VerbRefusal } from "../capabilities/verb-refusal.js";

export const ESTIMATE_KIND = "estimate";
export const TEMPLATE_KIND = "brand-template";
/** The one status a body is generated in. */
export const ESTIMATE_DRAFT_STATUS = "draft";

/** The estimate's properties this verb reads (lane A's kind, scope doc §2). */
export const ESTIMATE_PROPERTIES = {
  number: "estimate-number",
  version: "estimate-version",
  issued: "issued-date",
  validUntil: "valid-until",
  currency: "estimate-currency",
  vatBp: "estimate-vat-bp",
  lines: "estimate-lines",
  client: "estimate-client",
  deal: "estimate-deal",
  template: "estimate-template",
} as const;

/** The template's schema property (a `DocumentTemplateSchema`, JSON). */
export const TEMPLATE_CONFIG_PROPERTY = "template-config";

/** The author stamped when no agent identity reaches the verb. */
export const DOCUMENT_GENERATE_AUTHOR = "verb:document.generate";

/** Every refusal, by code, with the failure class the approval records. */
export const DOCUMENT_GENERATE_REFUSALS = {
  kind_missing: "kind_missing",
  estimate_not_found: "target_missing",
  estimate_not_draft: "conflict",
  estimate_no_body: "missing_field",
  template_not_pinned: "missing_field",
  template_not_found: "target_missing",
  template_no_body: "missing_field",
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

export type GenerateEstimateDocumentResult =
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

export interface GenerateEstimateDocumentInput {
  userId: string;
  entityId: string;
  agentUserId?: string | null;
  sessionId?: string | null;
  ambientSessionId?: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const present = (v: unknown): boolean => v !== undefined && v !== null;

/**
 * The template data, from the estimate's properties and the referenced
 * titles. The data names a template is written against (one place, also in
 * the verb's catalog description): `title`, `number`, `version`, `issued_on`,
 * `valid_until`, `currency`, `vat_bp`, `lines` (rows: `label`, `quantity`,
 * `unit_price` in minor units), `client.name`, `deal.name`. A property with
 * no value is left out (absence is the renderer's to judge: required,
 * default or a miss); nothing is coerced.
 */
export function estimateTemplateData(
  estimate: { title: string | null; properties: Record<string, unknown> },
  refs: { client?: string; deal?: string }
): Record<string, unknown> {
  const p = estimate.properties;
  const P = ESTIMATE_PROPERTIES;
  const data: Record<string, unknown> = {};
  const put = (key: string, value: unknown) => {
    if (present(value)) data[key] = value;
  };
  put("title", estimate.title);
  put("number", p[P.number]);
  put("version", p[P.version]);
  put("issued_on", readDate(p[P.issued]));
  put("valid_until", readDate(p[P.validUntil]));
  put("currency", p[P.currency]);
  put("vat_bp", p[P.vatBp]);
  put("lines", present(p[P.lines]) ? readJsonProperty(p[P.lines]) : undefined);
  if (refs.client !== undefined) data.client = { name: refs.client };
  if (refs.deal !== undefined) data.deal = { name: refs.deal };
  return data;
}

/** The template's schema, or a named refusal: never a guessed empty schema. */
function readTemplateSchema(raw: unknown): DocumentTemplateSchema {
  const parsed = readJsonProperty(raw);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Array.isArray((parsed as { fields?: unknown }).fields)
  ) {
    refuse(
      "template_config_invalid",
      `The template's "${TEMPLATE_CONFIG_PROPERTY}" is not a document template schema (a JSON object with a "fields" list).`
    );
  }
  return parsed as DocumentTemplateSchema;
}

/** The kind expected behind each reference (scope doc §2). */
export const REFERENCE_KINDS = {
  client: "client",
  deal: "deal",
} as const;

type FacetScope = Awaited<ReturnType<typeof resolveFacetVisibilityScope>>;

/** The kind condition of the polymorphic door (kind OR worn role). */
async function kindCondition(slug: string, facetScope: FacetScope) {
  const rows = await assertKnownProfileSlug(db, slug).catch((err: unknown) => {
    if (err instanceof UnknownProfileSlugError) {
      refuse(
        "kind_missing",
        `This pod has no ${resolveObjectNoun(slug)} kind yet, so there is nothing to generate.`
      );
    }
    throw err;
  });
  return profileSlugScopeConditionFromRows(db, slug, rows, facetScope);
}

/** The template's currency code, when the schema states one as text. */
function schemaCurrencyCode(schema: DocumentTemplateSchema): string | null {
  const currency: unknown = schema.currency;
  if (typeof currency !== "object" || currency === null) return null;
  const code = (currency as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export async function generateEstimateDocument(
  input: GenerateEstimateDocumentInput
): Promise<GenerateEstimateDocumentResult> {
  const scoped = scopedDb(AccessContext.operator({ userId: input.userId }));
  const facetScope = await resolveFacetVisibilityScope(input.userId, undefined);
  const P = ESTIMATE_PROPERTIES;

  // 1. The estimate, through the caller's floor: one they cannot read does not
  //    exist for them.
  const estimate = await scoped.findFirst<{
    id: string;
    title: string | null;
    status: string | null;
    documentId: string | null;
    properties: Record<string, unknown> | null;
  }>(entities, {
    where: and(
      eq(entities.id, input.entityId),
      isNull(entities.deletedAt),
      await kindCondition(ESTIMATE_KIND, facetScope)
    ),
    columns: {
      id: true,
      title: true,
      status: true,
      documentId: true,
      properties: true,
    },
  });
  if (!estimate) {
    refuse(
      "estimate_not_found",
      `No ${resolveObjectNoun(ESTIMATE_KIND)} with this id that you can read.`
    );
  }
  // 2. Only a draft: a sent estimate is never regenerated.
  if (estimate.status !== ESTIMATE_DRAFT_STATUS) {
    refuse(
      "estimate_not_draft",
      `This ${resolveObjectNoun(ESTIMATE_KIND)} is "${resolveStatusLabel(estimate.status) || "without a status"}", not "${resolveStatusLabel(ESTIMATE_DRAFT_STATUS)}": only a draft is generated. To change one that went out, make a new version.`
    );
  }
  if (!estimate.documentId) {
    refuse(
      "estimate_no_body",
      `This ${resolveObjectNoun(ESTIMATE_KIND)} has no body document to write into. Create and attach one first (synap_create_document with its entityId).`
    );
  }
  const props = estimate.properties ?? {};
  const templateId = props[P.template];
  if (typeof templateId !== "string" || !UUID_RE.test(templateId)) {
    refuse(
      "template_not_pinned",
      `This ${resolveObjectNoun(ESTIMATE_KIND)} pins no template ("${P.template}").`
    );
  }

  // 3. Independent reads together: the template, and the referenced records
  //    (ONE read for both, each held to its own kind).
  const refIds: Record<"client" | "deal", string | undefined> = {
    client: undefined,
    deal: undefined,
  };
  for (const key of ["client", "deal"] as const) {
    const raw = props[P[key]];
    if (!present(raw) || raw === "") continue;
    if (typeof raw !== "string" || !UUID_RE.test(raw)) {
      refuse(
        "reference_unreadable",
        `"${P[key]}" does not name a record (an id).`
      );
    }
    refIds[key] = raw;
  }
  const refKeys = (["client", "deal"] as const).filter((k) => refIds[k]);
  const [templateKind, ...refKinds] = await Promise.all([
    kindCondition(TEMPLATE_KIND, facetScope),
    ...refKeys.map((k) => kindCondition(REFERENCE_KINDS[k], facetScope)),
  ]);
  const [template, refRows] = await Promise.all([
    ({ findFirst: (_t: unknown, o: any) => (db as any).query.entities.findFirst(o) } as any).findFirst<{
      id: string;
      documentId: string | null;
      properties: Record<string, unknown> | null;
    }>(entities, {
      where: and(
        eq(entities.id, templateId),
        isNull(entities.deletedAt),
        templateKind
      ),
      columns: { id: true, documentId: true, properties: true },
    }),
    refKeys.length > 0
      ? scoped.findMany<{ id: string; title: string | null }>(entities, {
          where: and(
            isNull(entities.deletedAt),
            or(
              ...refKeys.map((k, i) =>
                and(eq(entities.id, refIds[k]!), refKinds[i]!)
              )
            )
          ),
          columns: { id: true, title: true },
        })
      : Promise.resolve([] as Array<{ id: string; title: string | null }>),
  ]);
  if (!template) {
    refuse(
      "template_not_found",
      `The pinned template is not a ${resolveObjectNoun(TEMPLATE_KIND)} you can read.`
    );
  }
  // A row comes back when its id matched under SOME reference's kind: when
  // the client and the deal name the same record, it must hold both kinds.
  const titleById = new Map(refRows.map((r) => [r.id, r.title ?? ""]));
  const refs: { client?: string; deal?: string } = {};
  for (const key of refKeys) {
    const id = refIds[key]!;
    const other = refKeys.find((k) => k !== key && refIds[k] === id);
    if (!titleById.has(id) || other !== undefined) {
      refuse(
        "reference_unreadable",
        `"${P[key]}" does not name a ${resolveObjectNoun(REFERENCE_KINDS[key])} you can read.`
      );
    }
    refs[key] = titleById.get(id)!;
  }

  const schema = readTemplateSchema(
    (template.properties ?? {})[TEMPLATE_CONFIG_PROPERTY]
  );
  // Compared only when the schema states a code as text: a malformed currency
  // is the core's to report (`bad-currency`, below), never a crash here.
  const templateCurrency = schemaCurrencyCode(schema);
  const currency = props[P.currency];
  if (
    templateCurrency !== null &&
    typeof currency === "string" &&
    currency !== "" &&
    currency.toUpperCase() !== templateCurrency.toUpperCase()
  ) {
    refuse(
      "currency_mismatch",
      `The ${resolveObjectNoun(ESTIMATE_KIND)} is in ${currency}; its template is written for ${templateCurrency}.`
    );
  }

  // 4. The template's body, through the document read floor.
  if (!template.documentId) {
    refuse(
      "template_no_body",
      `The pinned ${resolveObjectNoun(TEMPLATE_KIND)} has no body document (its template).`
    );
  }
  const templateDoc = await loadReadableDocument(
    input.userId,
    template.documentId
  ).catch((err: unknown) => {
    if ((err as { code?: string }).code === "NOT_FOUND") {
      refuse(
        "template_no_body",
        `The pinned ${resolveObjectNoun(TEMPLATE_KIND)}'s body is not a document you can read.`
      );
    }
    throw err;
  });
  if (!templateDoc.storageKey) {
    refuse(
      "template_no_body",
      `The pinned ${resolveObjectNoun(TEMPLATE_KIND)}'s body has no stored text.`
    );
  }
  // A failed download throws: a failed read is never an empty template.
  const templateText = (
    await storage.downloadBuffer(templateDoc.storageKey)
  ).toString("utf-8");
  if (templateText.trim() === "") {
    refuse(
      "template_empty",
      `The pinned ${resolveObjectNoun(TEMPLATE_KIND)}'s body is empty.`
    );
  }

  // 5. Render. A refused render is returned, and nothing is written. The core
  //    reports a malformed schema as problems; a shape it cannot even walk
  //    (a null where an object belongs) is a named refusal, not a crash.
  let rendered: ReturnType<typeof renderDocumentTemplate>;
  try {
    rendered = renderDocumentTemplate(
      templateText,
      schema,
      estimateTemplateData({ title: estimate.title, properties: props }, refs)
    );
  } catch (err) {
    if (err instanceof TypeError) {
      refuse(
        "template_config_invalid",
        `The template's "${TEMPLATE_CONFIG_PROPERTY}" cannot be read as a document template schema (${err.message}).`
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

  // 6. The write: ONE replace_all through the governed patch door. Its
  //    FORBIDDEN (no edit right, a person's section, an embed, a denied
  //    write) is a named refusal carrying the door's own sentence.
  const agentUserId = input.agentUserId ?? null;
  const base = await loadPatchDocument(estimate.documentId);
  const write = await applyDocumentPatch({
    userId: input.userId,
    agentUserId,
    ...(agentUserId ? {} : { systemAuthor: DOCUMENT_GENERATE_AUTHOR }),
    documentId: estimate.documentId,
    baseRevision: base.contentRevision,
    ops: [{ op: "replace_all", content: rendered.markdown }],
    provenanceSessionId: input.sessionId ?? null,
    ambientSessionId: input.ambientSessionId ?? null,
  }).catch((err: unknown) => {
    if ((err as { code?: string }).code === "FORBIDDEN") {
      refuse(
        "body_write_refused",
        `The ${resolveObjectNoun(ESTIMATE_KIND)}'s body cannot be replaced: ${(err as Error).message}`
      );
    }
    throw err;
  });
  return {
    status: "rendered",
    documentId: estimate.documentId,
    misses: rendered.misses,
    write,
  };
}
