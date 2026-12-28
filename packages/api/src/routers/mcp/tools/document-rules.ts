/**
 * The rules an agent reads BEFORE its first document write, carried in the
 * `synap_create_document` and `synap_update_document` descriptions (founder,
 * 5 Dec 2026: documents agents write were not connected: raw ids as text,
 * decisions as prose, no embeds; investigation b7d64b7e, fix 1). Paid on every
 * connection on purpose: a pointer to a skill is read only by an agent that
 * chooses to load it. The syntax stays in `system/synap/document-embeds`.
 *
 * At most `DOCUMENT_RULES_MAX_CHARS`, pinned by `document-rules.test.ts`
 * (both descriptions carry it, read from the committed manifest). Raised from
 * 750 on 28 Dec 2026 (person's request): "never a sibling v2" named no right
 * move and was ignored, so the rule now teaches it (an edit, its release, the
 * version list). The create door also refuses a sibling
 * (`services/document-siblings/`).
 */
export const DOCUMENT_RULES_MAX_CHARS = 870;

export const DOCUMENT_RULES =
  'Rules: One document per subject: before creating, look for it (synap_find), and if it exists edit it. A new version of a document is an EDIT (synap_update_document = a draft revision; the person validating it makes release N; synap_list_document_versions lists them), never a new document "v2". Content: name every record with a marker `[[entity:<id>|<name>]]`, never a raw id. A record the reader must see: a `:::synap-entity` card. A number you measured: a snapshot `:::synap-cell` (`data` + `capturedAt`). An open choice for the person: a `:::synap-ask` block, never a prose question. A decision taken: a `decision` entity (synap_capture it), named with a marker, never only prose. Only synap_create_document (no `attachTo`) and synap_update_document file an ask; other doors refuse it. Syntax, and before a report: synap_load_skill("system/synap/document-embeds").';
