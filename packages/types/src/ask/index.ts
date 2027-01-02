/**
 * The ASK — the ONE contract for "an agent needs something from a person, and
 * here is HOW to answer it". Carried on a human-owned session slot
 * (`ExpectedOutput.ask`, `@synap/playbooks`) and shared with capture's
 * follow-up questions (`../capture`), which import their chip / form / value
 * schemas from here rather than holding a second copy.
 *
 * Five modes, closed on purpose (the converged set across MCP elicitation,
 * AskUserQuestion, HumanLayer, Adaptive Cards, n8n, Step Functions — nobody
 * needed a sixth):
 *
 *   confirm  — yes / no (+ an optional note), or the person's own words
 *              unless CLOSED (`confirmTakesOwnAnswer`)
 *   choose   — one of ≤ 8 offered options (≤ 1 recommended), or the person's
 *              own words unless the ask is CLOSED (`chooseTakesOwnAnswer`)
 *   form     — a small FLAT form. AI-authored credential fields (by type, key
 *              or label) are DROPPED at the parse, exactly as capture does
 *   act      — do a thing in the world (optionally at an http(s) `url`, in ≤ 7
 *              `steps`), then say "I did this"
 *   provide  — hand over a connection / a file / a secret, through its OWN door
 *              (vault-first: the answer stores a REFERENCE, never the value)
 *
 * An ABSENT ask means today's behaviour exactly: a free-text answer, "I did
 * this", or "Not mine". `resolveAskResolution` names which door an ask resolves
 * through, and `validateAnswerAgainstAsk` is the ONE rule for whether an answer
 * fits the ask — pure, so the pod and every client apply the same check.
 *
 * Pure and dependency-free apart from zod and the sibling `vault` leaf.
 */

import { z } from "zod";
import {
  cleanFieldKey,
  isSecretFieldValue,
  isSensitiveField,
  isVaultReference,
  REDACT_DEPTH_LIMIT,
  REDACTED_SECRET,
  redactSecretValues,
  SECRET_TYPE_FIELDS,
} from "../vault/index.js";
import { isIsoInstant } from "../lifecycle/hold.js";
import { isHttpUrl } from "../navigation/index.js";
import { resolveServiceName } from "../service-marks/index.js";
import {
  PROVIDE_SECRET_USES,
  provideSecretAccessLine,
  type ProvideSecretGrant,
} from "./provide.js";
import { DECLINED_ANSWER_TYPE, declinedAnswerText } from "./declined.js";

// ─── Limits ─────────────────────────────────────────────────────────────────

/** Bounds shared by every door that writes or reads an ask or its answer. */
export const ASK_LIMITS = {
  /** A confirm's own question line. */
  promptMaxChars: 500,
  optionsMax: 8,
  optionLabelMaxChars: 80,
  optionValueMaxChars: 500,
  /** An option's one-line imperative consequence ("→ creates a positioning note"). */
  optionDescriptionMaxChars: 140,
  /** An option's one short fact to weigh before picking it ("Skips 1,284 tests"). */
  optionCautionMaxChars: 60,
  /** A choose option's follow-up question ("Which environment?"). */
  followUpPromptMaxChars: 120,
  /** A follow-up offers 2 to this many options. */
  followUpOptionsMax: 4,
  answerTextMaxChars: 2000,
  /**
   * A relayed quote, whole. Over `answerTextMaxChars` it is kept as a
   * document (`quoteDocumentId`) and the answer holds its start (ticket
   * 2771d2bc: a spoken review of ~4,000 characters).
   */
  relayQuoteMaxChars: 50_000,
  /** JSON-serialized form values, in UTF-8 bytes. */
  formValuesMaxBytes: 8 * 1024,
  formFieldsMax: 20,
  stepsMax: 7,
  stepMaxChars: 200,
  /** An act's "next time" line: how the pod could do it without the person. */
  nextTimeMaxChars: 200,
  urlMaxChars: 2000,
  /** A provide(connection)'s service id, a provide(secret)'s name. */
  provideNameMaxChars: 120,
  /** A provide(secret)'s purpose: what the secret is for ("Merging the PR"). */
  secretPurposeMaxChars: 200,
  /** A provide(secret)'s purpose: the tool, the action, the resource. */
  secretPurposePartMaxChars: 120,
  acceptMax: 10,
  /** "What I looked at" — the objects the agent read before asking. */
  lookedAtMax: 8,
  lookedAtIdMaxChars: 200,
  /** The hand-back's "what I did" — one line (decision 79eb0b7b, D1). */
  didMaxChars: 200,
  /** The hand-back's "look at this": 1 to this many refs, the first is the picture. */
  showMax: 3,
  /** "What it unblocks" — one line on a human-owned slot (decision E). */
  unblocksMaxChars: 200,
  /** The asker's own "why" on a human-owned slot. */
  whyMaxChars: 500,
  /** "What the answer does" — one line on the ticket (`consequence`). */
  consequenceMaxChars: 200,
  /** The asker's own handle for one ticket (`dedupeKey`). */
  dedupeKeyMaxChars: 120,
  /** An ISO-8601 instant (`answerBy`). */
  instantMaxChars: 40,
  /** The one-line question `synap_ask_person` files as the slot's label. */
  questionMaxChars: 200,
} as const;

// ─── Modes ──────────────────────────────────────────────────────────────────

export const ASK_MODES = [
  "confirm",
  "choose",
  "form",
  "act",
  "provide",
] as const;
export type AskMode = (typeof ASK_MODES)[number];

/** What a `provide` ask hands over — each through its own vault-first door. */
export const ASK_PROVIDE_KINDS = ["connection", "file", "secret"] as const;
export type AskProvideKind = (typeof ASK_PROVIDE_KINDS)[number];

// ─── Options (capture's chip, minus capture's own apply semantics) ──────────

/**
 * An http(s) URL and nothing else: `javascript:`, `data:`, `file:` and the rest
 * are refused. Same stance as `MediaRef` (presentation): an external URL is
 * drawn as a link chip, never an `<img>`; this only keeps a script-capable
 * scheme out of storage.
 */
const HTTP_URL = /^https?:\/\//i;

/**
 * A media ref on an option. Exactly one ref shape: a url, an uploaded asset,
 * or a pod entity.
 *
 * `assetId` and `entityId` are ids only. Nothing here checks the object exists
 * or is visible to whoever answers: a surface MUST resolve either under the
 * VIEWER's own access (as it does for any stored file or entity) and draw
 * nothing when it cannot, never trust the writer's say-so.
 */
export const AskOptionMediaSchema = z.object({
  kind: z.enum(["image", "video", "audio"]),
  ref: z.union([
    z.strictObject({
      url: z
        .string()
        .url()
        .max(2000)
        .refine((u) => HTTP_URL.test(u), { message: "url must be http(s)" }),
    }),
    z.strictObject({ assetId: z.string().uuid() }),
    z.strictObject({ entityId: z.string().uuid() }),
  ]),
  alt: z.string().max(200).optional(),
});
export type AskOptionMedia = z.infer<typeof AskOptionMediaSchema>;

/**
 * One offered answer. The base of capture's `FollowUpChipSchema`, which extends
 * it with the capture-only apply fields (`action`, `entityId`, `propertyKey`)
 * and makes `value` required — so the two can never disagree on a label bound
 * or on what `recommended` / `description` mean.
 */
export const AskOptionSchema = z.object({
  label: z.string().min(1).max(ASK_LIMITS.optionLabelMaxChars),
  /** Machine value; absent ⇒ the label IS the value. */
  value: z.string().max(ASK_LIMITS.optionValueMaxChars).optional(),
  /**
   * A service id from service-marks (github, slack, linear…), resolved by
   * `resolveServiceMark`; an unknown id draws NOTHING.
   */
  icon: z.string().max(64).optional(),
  /** The AI's recommended answer — at most ONE per ask. */
  recommended: z.boolean().optional(),
  /** One-line imperative consequence of choosing this answer. */
  description: z.string().max(ASK_LIMITS.optionDescriptionMaxChars).optional(),
  /**
   * One short fact to weigh before picking it ("Skips 1,284 tests"). Drawn as
   * a warning chip.
   */
  caution: z.string().min(1).max(ASK_LIMITS.optionCautionMaxChars).optional(),
  /**
   * What the person looks at before picking it (a shot, a take). Persisted and
   * passed through on read; no surface is required to draw it yet.
   */
  media: AskOptionMediaSchema.optional(),
});
export type AskOption = z.infer<typeof AskOptionSchema>;

/** True when no more than one option is marked `recommended`. */
export function atMostOneRecommended(
  options: ReadonlyArray<{ recommended?: boolean }>
): boolean {
  return options.filter((c) => c.recommended === true).length <= 1;
}

/**
 * A follow-up option: a plain {@link AskOptionSchema} option. A `followUp` of
 * its own is REFUSED at the parse, never silently stripped: the tree goes ONE
 * level deep. Strict (an unknown key is refused) rather than a `z.never()`
 * field: the Hub OpenAPI generator cannot draw `never`, and every route whose
 * body carries an ask dropped out of `hub-openapi.json`.
 *
 * The wording is given to BOTH zod majors this package admits
 * (`^3.25.0 || ^4.0.0`): zod 4 reads `error`, zod 3 reads `errorMap` and
 * ignores `error`. The root workspace (app, browser, relay) resolves zod 3, so
 * with `error` alone they read zod 3's default wording. A variable, not a
 * literal, because zod 4's param type does not name `errorMap`.
 * `zod-majors.test.ts` parses under each major.
 */
const oneLevelDeep = (iss: { code: string; keys?: unknown }) =>
  iss.code === "unrecognized_keys" &&
  Array.isArray(iss.keys) &&
  iss.keys.includes("followUp")
    ? "a follow-up goes one level deep"
    : undefined;
const followUpOptionParams = {
  error: oneLevelDeep,
  errorMap: (
    iss: { code: string; keys?: unknown },
    ctx: { defaultError: string }
  ) => ({ message: oneLevelDeep(iss) ?? ctx.defaultError }),
};
const AskFollowUpOptionSchema = z.strictObject(
  AskOptionSchema.shape,
  followUpOptionParams
);

/**
 * The question a choose option opens once picked (the decision tree, one
 * level): its own prompt and 2–4 plain options, at most one recommended.
 */
export const AskFollowUpSchema = z.object({
  prompt: z.string().min(1).max(ASK_LIMITS.followUpPromptMaxChars),
  options: z
    .array(AskFollowUpOptionSchema)
    .min(2)
    .max(ASK_LIMITS.followUpOptionsMax)
    .refine(atMostOneRecommended, {
      message: "at most one follow-up option may be recommended",
    }),
});
export type AskFollowUp = z.infer<typeof AskFollowUpSchema>;

/**
 * A choose ask's option: an {@link AskOptionSchema} option that may open ONE
 * follow-up. Only the choose arm carries it, so capture's chips and the
 * answer's echo stay flat and the nesting cannot recurse.
 */
export const AskChooseOptionSchema = AskOptionSchema.extend({
  followUp: AskFollowUpSchema.optional(),
});
export type AskChooseOption = z.infer<typeof AskChooseOptionSchema>;

/** The identity an option is matched by: its value, else its label. */
export function askOptionKey(option: {
  label: string;
  value?: string;
}): string {
  return option.value ?? option.label;
}

// ─── Flat form (capture's DynamicFormSpec, moved here) ──────────────────────

/** One field. FLAT by construction: there is no nested-fields member. */
export const DynamicFormFieldSchema = z.object({
  key: z.string().min(1).max(200),
  label: z.string().max(200),
  type: z.string().max(64),
  constraints: z
    .object({
      enum: z.array(z.string()).optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      pattern: z.string().optional(),
    })
    .optional(),
  required: z.boolean().optional(),
  help: z.string().optional(),
  /** The value the field opens with: already known, the person may change it. */
  initial: z.union([z.string().max(2_000), z.number(), z.boolean()]).optional(),
});
export type DynamicFormField = z.infer<typeof DynamicFormFieldSchema>;

/**
 * Field types an AI may NOT author on any ask wire (capture's follow-up form,
 * a slot's `form` ask).
 *
 * Credential prompts come from a capability MANIFEST (`installParamsToFormSpec`,
 * client-side), never from a model — and a value typed into an ask's form is
 * persisted (a room message part, a slot's answer), readable by every agent.
 * `type` is a FREE STRING, which is the whole reason a dropped-set exists: the
 * set once held only `"secret"`, so a model that wrote `type: "password"` got a
 * masked credential prompt anyway. A secret an agent needs is a `provide`
 * ask with `kind: 'secret'` — vault-first.
 *
 * Deliberately a DROPPED-SET and not a strict enum: `type` stays open so a new
 * NON-credential type (`"date"`, `"slider"`, …) keeps working without a
 * release. Matched case-, `-`/`_`/space-insensitively.
 *
 * ## DERIVED, not hand-written
 * `@synap-core/types/vault` owns the sensitivity table: every `!`-prefixed key
 * in `SECRET_TYPE_FIELDS` is, by that module's own definition, a credential. So
 * a field name the vault calls sensitive joins this set BY EXISTING.
 */

/** Lowercase, `-`/`_`/space-insensitive. The ONE normalisation for this set. */
function normaliseFieldType(type: string): string {
  return type.toLowerCase().replace(/[-_\s]+/g, "");
}

/**
 * The two `!`-fields too GENERIC to refuse as a form `type`: `env_variable`'s
 * `value` and `note`'s `content` are sensitive as vault FIELDS, but a form
 * field of type `"value"` is ordinary. Sensitivity is contextual in the vault;
 * the context does not survive the move to a field type.
 */
const NOT_A_CREDENTIAL_TYPE = new Set(["value", "content"]);

/**
 * Spellings a MODEL reaches for that are not vault field names: form-only
 * synonyms and the bare stems of compound `!`-fields (`cardCvv` → `cvv`).
 * Small, explicit, and the only hand-maintained part.
 */
const EXTRA_REFUSED_TYPES = [
  "secret",
  "secretkey",
  "token",
  "authtoken",
  "bearertoken",
  "sessiontoken",
  "apikey",
  "apisecret",
  "sshkey",
  "passwd",
  "credential",
  "credentials",
  "otp",
  "pin",
  "cvv",
] as const;

/** Every `!`-prefixed key in the vault's sensitivity table, normalised. */
const VAULT_SENSITIVE_TYPES = Object.values(SECRET_TYPE_FIELDS)
  .flat()
  .filter(isSensitiveField)
  .map((f) => normaliseFieldType(cleanFieldKey(f)))
  .filter((f) => !NOT_A_CREDENTIAL_TYPE.has(f));

export const ASK_REFUSED_FIELD_TYPES: readonly string[] = [
  ...new Set([...VAULT_SENSITIVE_TYPES, ...EXTRA_REFUSED_TYPES]),
];

const refusedTypes = new Set<string>(ASK_REFUSED_FIELD_TYPES);

/** Is this authored `type` a credential prompt? (normalised, never exact-match) */
export function isRefusedAskFieldType(type: unknown): boolean {
  if (typeof type !== "string") return false;
  return refusedTypes.has(normaliseFieldType(type));
}

/**
 * ## The NAME floor — `type` alone was not enough
 *
 * `{ key: "stripe_api_key", label: "Stripe secret key", type: "text" }` passed
 * the type check, and the key a person typed into it then sat in plaintext in
 * the answer's value and text, the room post, the event, the agent's
 * continuation and its next model turn. A field NAMED like a credential is a
 * credential prompt whatever its `type` says.
 *
 * A key or label is split into words (camelCase, `_`, `-`, spaces, acronyms)
 * and refused when any run of 1–3 adjacent words, joined, is a credential
 * name: the refused TYPES above (so the vault's table still feeds it) plus a
 * few compound names a model writes as two words. A run matches a WHOLE word
 * only: `tokenizer`, `keyword`, `passage` are not credentials.
 *
 * Deliberately FAIL-CLOSED (`password_hint` is dropped too): a wrongly dropped
 * field costs an agent one re-ask; a wrongly kept one leaks a key everywhere
 * the answer is copied. Three single words are too generic to refuse ALONE —
 * `key` ("Key date"), `certificate` ("Certificate of incorporation"), and the
 * two contextual vault fields above — they are refused only inside a compound
 * (`api key`, `private key`, `secret key`).
 *
 * What it CANNOT see: a person pasting a key into an ordinary field ("Notes").
 * It is a floor against an AI AUTHORING a credential prompt, not a scanner.
 */
const NOT_A_CREDENTIAL_NAME_ALONE = new Set([
  ...NOT_A_CREDENTIAL_TYPE,
  "key",
  "certificate",
]);

/** Compounds a model writes as words that are not vault field names. */
const EXTRA_CREDENTIAL_NAMES = [
  "accesskey",
  "signingkey",
  "encryptionkey",
  "masterkey",
  "licensekey",
  "pincode",
  "seedphrase",
  "recoveryphrase",
  "recoverycode",
  "backupcode",
] as const;

const credentialNames = new Set<string>(
  [...ASK_REFUSED_FIELD_TYPES, ...EXTRA_CREDENTIAL_NAMES].filter(
    (n) => !NOT_A_CREDENTIAL_NAME_ALONE.has(n)
  )
);

function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Is this field key / label NAMED like a credential? See the docblock above. */
export function isCredentialFieldName(name: unknown): boolean {
  if (typeof name !== "string") return false;
  const words = nameWords(name);
  for (let i = 0; i < words.length; i++) {
    for (let n = 1; n <= 3 && i + n <= words.length; n++) {
      if (credentialNames.has(words.slice(i, i + n).join(""))) return true;
    }
  }
  return false;
}

/** A form field an AI may not author: credential TYPE, KEY or LABEL. */
export function isRefusedAskField(field: {
  key?: unknown;
  label?: unknown;
  type?: unknown;
}): boolean {
  return (
    isRefusedAskFieldType(field.type) ||
    isCredentialFieldName(field.key) ||
    isCredentialFieldName(field.label)
  );
}

export const DynamicFormSpecSchema = z.object({
  title: z.string().optional(),
  note: z.string().optional(),
  // Credential-ish fields are DROPPED, never persisted — by `type` (see
  // `ASK_REFUSED_FIELD_TYPES` for why the set is a set and why `type` stays an
  // open string) AND by key / label (`isCredentialFieldName`).
  fields: z
    .array(DynamicFormFieldSchema)
    .max(ASK_LIMITS.formFieldsMax)
    .transform((fields) => fields.filter((f) => !isRefusedAskField(f))),
});
export type DynamicFormSpec = z.infer<typeof DynamicFormSpecSchema>;

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * Redact every value filed under a credential-NAMED key, at any depth (the
 * same bound as `redactSecretValues`, failing closed past it). A number, a
 * boolean, `null` and a tagged secret (an `existing` vault ref, or a `new` one
 * already redacted) pass through — none of them is a typed plaintext key.
 */
function redactCredentialKeyed(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== "object") return value;
  if (isSecretFieldValue(value)) return value;
  if (depth >= REDACT_DEPTH_LIMIT) return REDACTED_SECRET;
  if (Array.isArray(value)) {
    return value.map((v) => redactCredentialKeyed(v, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const keep =
      v === null ||
      typeof v === "number" ||
      typeof v === "boolean" ||
      isSecretFieldValue(v);
    Object.defineProperty(out, key, {
      value:
        isCredentialFieldName(key) && !keep
          ? REDACTED_SECRET
          : redactCredentialKeyed(v, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * Form VALUES as a person submits them: bounded at 8KB serialized, then
 * redacted — AFTER the bound (measured on the original, so an oversized
 * payload cannot become acceptable by being redacted) and BEFORE anything
 * persists it, where a plaintext key would sit in a JSONB column, readable by
 * every agent, for the life of the row. Two redactions: every tagged
 * `{kind:"new"}` secret (`redactSecretValues`), and every value under a
 * credential-NAMED key (`isCredentialFieldName`) — the second catches a client
 * that submits a key as a plain string.
 */
export const AskFormValuesSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (v) => utf8Bytes(JSON.stringify(v)) <= ASK_LIMITS.formValuesMaxBytes,
    { message: "form values exceed 8KB serialized" }
  )
  .transform(
    (v) =>
      redactCredentialKeyed(redactSecretValues(v), 0) as Record<string, unknown>
  );

// ─── The ask ────────────────────────────────────────────────────────────────

const httpUrl = z
  .string()
  .max(ASK_LIMITS.urlMaxChars)
  .refine(isHttpUrl, "Must be an http(s) URL");

/**
 * A purpose part must name a thing, never carry a credential: one unbroken
 * run of 24+ token characters (no `/` or `.`, so a path or a URL passes)
 * holding a piece of 16+ characters, between its separators (`_ - + =`),
 * that mixes letters and digits (`ghp_…`, `sk_live_…`, a JWT segment) is
 * refused. The piece, not the whole run: an id an agent names the work by
 * (a UUID, `synap-intelligence-service-v2`, `merge_pull_request_2026_11_16`)
 * is short pieces joined, and passes. A heuristic floor, not a scanner: the
 * field is bounded and shown to the person, so a pasted value would be seen
 * there.
 */
const CREDENTIAL_LIKE_RUN = /[A-Za-z0-9_\-+=]{24,}/g;
const CREDENTIAL_PIECE_MIN = 16;
export function looksLikeCredential(text: string): boolean {
  for (const run of text.match(CREDENTIAL_LIKE_RUN) ?? []) {
    for (const piece of run.split(/[_\-+=]+/)) {
      if (
        piece.length >= CREDENTIAL_PIECE_MIN &&
        /[A-Za-z]/.test(piece) &&
        /[0-9]/.test(piece)
      ) {
        return true;
      }
    }
  }
  return false;
}

const purposePart = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (v) => !looksLikeCredential(v),
      "Name what the secret is for, never a key or token"
    );

/**
 * What a secret asked for will be used for, declared by the agent (plan
 * d717d6ac §4, modelled on the vault request door's required `purpose`): the
 * work it serves, which tool or capability uses it, the action, and on what.
 * Short words for the person's card, never the secret.
 */
export const AskSecretPurposeSchema = z.object({
  /** The work it serves ("Merging the delivery PR"). */
  for: purposePart(ASK_LIMITS.secretPurposeMaxChars),
  /** The tool or capability that reads it ("GitHub tool"). */
  tool: purposePart(ASK_LIMITS.secretPurposePartMaxChars),
  /** What that tool does with it ("merge"). */
  action: purposePart(ASK_LIMITS.secretPurposePartMaxChars).optional(),
  /** What it acts on ("Synap-core/backend"). */
  on: purposePart(ASK_LIMITS.secretPurposePartMaxChars).optional(),
});
export type AskSecretPurpose = z.infer<typeof AskSecretPurposeSchema>;

export const AskProvideSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("connection"),
    /** The third-party service id (`resolveServiceName` names it). */
    service: z.string().min(1).max(ASK_LIMITS.provideNameMaxChars),
  }),
  z.object({
    kind: z.literal("file"),
    /** Accepted media types / extensions (`image/*`, `.pdf`). Absent ⇒ any. */
    accept: z
      .array(z.string().min(1).max(100))
      .max(ASK_LIMITS.acceptMax)
      .optional(),
  }),
  z.object({
    kind: z.literal("secret"),
    /** What the secret is ("Stripe restricted key") — NEVER the secret. */
    name: z.string().min(1).max(ASK_LIMITS.provideNameMaxChars),
    /**
     * What the agent will DO with it, declared (`AskSecretPurposeSchema`).
     * Optional so an ask posed before it keeps parsing; without it the card
     * says the agent did not say what it is for. Never inferred.
     */
    purpose: AskSecretPurposeSchema.optional(),
    /**
     * How long the agent asks to read it: `once` (one read) or `session`
     * (until the job closes; the default). The person may pick the other on
     * the answer (`secretUses`).
     */
    uses: z.enum(PROVIDE_SECRET_USES).optional(),
  }),
]);
export type AskProvide = z.infer<typeof AskProvideSchema>;

// ─── "What I looked at" ─────────────────────────────────────────────────────

/**
 * The object kinds an ask may cite as "what I looked at" — the kinds whose
 * visibility the pod can adjudicate and whose name it can resolve (a subset of
 * `OUTPUT_REF_KINDS`, `@synap/playbooks`; api asserts the subset at compile
 * time). Not `cell` (no backing row, nothing to name) and not a URL (a web page
 * the agent read is prose in `why`, not a door).
 */
export const ASK_LOOKED_AT_KINDS = [
  "entity",
  "document",
  "view",
  "automation",
  "playbook",
] as const;
export type AskLookedAtKind = (typeof ASK_LOOKED_AT_KINDS)[number];

/**
 * ONE thing the agent read before asking — trust-ladder rung 1, "a prepared
 * question: the agent gathered the data first, shows what it looked at".
 *
 * `{kind, id}` ONLY. A `title` an agent sends is STRIPPED at this parse (zod
 * drops unknown keys): the name the person reads is resolved server-side,
 * through the access floor, on the owed-slot read — never trusted from the
 * agent. The pod refuses a declared ref the declaring caller cannot see
 * (`findUnreachableOutputRefs`), exactly like a slot's `ref`.
 */
export const AskLookedAtRefSchema = z.object({
  kind: z.enum(ASK_LOOKED_AT_KINDS),
  id: z.string().min(1).max(ASK_LIMITS.lookedAtIdMaxChars),
});
export type AskLookedAtRef = z.infer<typeof AskLookedAtRefSchema>;

/** How much is at stake in the answer — the ask's risk mark. */
export const ASK_RISK_LEVELS = ["high", "medium", "low"] as const;
export type AskRisk = (typeof ASK_RISK_LEVELS)[number];

/** Shared by every mode: provenance and the risk mark are not modes, they ride beside one. */
const lookedAtField = {
  /** At most {@link ASK_LIMITS.lookedAtMax}; more is REFUSED, never clipped. */
  lookedAt: z
    .array(AskLookedAtRefSchema)
    .max(ASK_LIMITS.lookedAtMax)
    .optional(),
  /**
   * How much is at stake (`askRiskView`, `./card.ts`): high and medium draw a
   * mark, low and absent draw nothing.
   */
  risk: z.enum(ASK_RISK_LEVELS).optional(),
};

// ─── The hand-back (decision 79eb0b7b, D1) ─────────────────────────────────

/**
 * When an agent stops for the person, its hand-back is a SHAPE of the ask it
 * files, never a second door (decision a93a7086, "one question door"): two
 * fields beside the question.
 *   `did`  — one line, what the agent did ("Drew the seven states at 34 px").
 *   `show` — 1 to {@link ASK_LIMITS.showMax} objects the person should LOOK AT
 *            before answering, the first is the picture the card leads with
 *            (a still image, a page; a Lottie or a GLB opens its own page,
 *            D3). Not `lookedAt`: that is what the agent READ, provenance;
 *            `show` is what the PERSON is shown.
 * `show` refs are `{kind, id}` only, floored against the writer like
 * `lookedAt` (`findUnreachableOutputRefs`: a ref the asker cannot see is
 * refused) and named for the reader on the owed read (`looked-at.ts`).
 */
const handBackFields = {
  did: z.string().trim().min(1).max(ASK_LIMITS.didMaxChars).optional(),
  /** 1 to {@link ASK_LIMITS.showMax}; more is REFUSED, never clipped. */
  show: z.array(AskLookedAtRefSchema).min(1).max(ASK_LIMITS.showMax).optional(),
};

/** What {@link askHandBack} reads off an ask (`R`: the read adds a `title`). */
export interface AskHandBack<R extends AskLookedAtRef = AskLookedAtRef> {
  did: string | null;
  show: R[];
}

/** The hand-back an ask carries: `null` when it carries neither field. */
export function askHandBack<R extends AskLookedAtRef>(
  ask: { did?: string | null; show?: readonly R[] | null } | null | undefined
): AskHandBack<R> | null {
  const did = typeof ask?.did === "string" ? ask.did.trim() : "";
  const show = ask?.show ? ask.show.slice(0, ASK_LIMITS.showMax) : [];
  if (!did && show.length === 0) return null;
  return { did: did || null, show };
}

// ─── Next time (act) ────────────────────────────────────────────────────────

/**
 * What an `act` gives back (founder, 22 Dec 2026: "it should always also give
 * something: how to make it automated next time"): one line naming what would
 * let the pod do it without the person (a capability, an automation, a grant,
 * a playbook step), and, when the agent already filed that change, the pending
 * proposal it is. Only a proposal is pointed at: this field creates nothing,
 * and approving stays on the proposal's own page.
 *
 * Strict, so a misnamed key is refused, never dropped. The pod keeps
 * `proposalId` only for a pending proposal the same author filed on the same
 * session (`vetAskNextTimeProposals`); otherwise it drops that id and says so.
 */
export const AskNextTimeSchema = z
  .object({
    line: z.string().trim().min(1).max(ASK_LIMITS.nextTimeMaxChars),
    proposalId: z.string().uuid().optional(),
  })
  .strict();
export type AskNextTime = z.infer<typeof AskNextTimeSchema>;

// ─── Stakes ─────────────────────────────────────────────────────────────────

/**
 * What an answer COMMITS the person to (founder, 2026-10-26): an answer an
 * agent RELAYS from a chat unblocks it without a tap, EXCEPT a `commitment`,
 * which waits for the person's own tap.
 *   `routine`    — input the agent needs (the default; absent reads routine).
 *   `commitment` — deploy, spend, publish, delete, an irreversible move.
 */
export const ASK_STAKES = ["routine", "commitment"] as const;
export type AskStakes = (typeof ASK_STAKES)[number];

/** Shared by every mode, like `lookedAt`: stakes are not a mode either. */
const stakesField = {
  stakes: z
    .enum(ASK_STAKES)
    .optional()
    .describe(
      "commitment when the answer commits the person (deploy, spend, publish, delete, anything irreversible): a relayed answer then waits for their tap. Default routine."
    ),
};

// ─── The ticket: urgency, deadline, consequence, dedupe ──────────────────────

/**
 * The asker's HINT of how soon, and the question's SEVERITY TIER (founder,
 * 2026-11-04, research 353be97e §4.1; tiers: plan b4e8769a P9, approved
 * 8 Dec 2026, decision 7ee679af). Loudest first:
 *   `now`      — it blocks the agent's work now. The one tier meant to
 *                interrupt once the batching lands (P9: the others arrive in
 *                a few set batches per day). TODAY it ranks like `today`:
 *                nothing reads it yet, so it raises nothing;
 *   `today`    — decide today: the default (absent reads `today`), no lowering;
 *   `whenever` — FYI, no hurry: the ask ranks lower (P2 at most).
 * One field, not a second "severity" beside it: the tier IS how soon, and two
 * fields would let an ask say `now` and `whenever` at once.
 *
 * Still a hint: the pod derives the priority from facts (`needsYouPriority`,
 * `../needs-you/priority.ts`), and `urgency` only LOWERS it there. "It matters
 * within the hour" stays `answerBy`, a fact. The priority RANKS the feed, and
 * an ask due within the hour (P0) is the one ask push that breaks through
 * Focus (`pushInterruptionLevel`, `../push/index.ts`).
 */
export const ASK_URGENCIES = ["now", "today", "whenever"] as const;
export type AskUrgency = (typeof ASK_URGENCIES)[number];

/** True for an ISO-8601 instant with an offset that names a real moment (the one shape: `isIsoInstant`, `../lifecycle/hold`). */
export function isAskInstant(value: unknown): value is string {
  return isIsoInstant(value);
}

/**
 * Is this `answerBy` already past at the moment the ask is WRITTEN? Every
 * write door refuses such an ask (review 5 Nov 2026, reviews backend #1 /
 * oversight 2): a deadline in the past is not a deadline, and the pod reads
 * "overdue" as P0, the level whose push breaks through the person's Focus.
 * Read-time stays lenient: a stored ask that went past its time is simply
 * overdue. Anything that is not an instant is not "past" here (the schema
 * refuses it on its own).
 */
export function isAskAnswerByPast(
  answerBy: unknown,
  now: Date | number = Date.now()
): boolean {
  if (!isAskInstant(answerBy)) return false;
  const at = now instanceof Date ? now.getTime() : now;
  return Date.parse(answerBy) <= at;
}

/** The refusal every write door gives for {@link isAskAnswerByPast}. */
export const ASK_ANSWER_BY_PAST_MESSAGE =
  "answerBy is already past: give the time the answer is still useful, in the future, or leave answerBy out.";

/**
 * Shared by every mode, like `stakes`: what makes one ask a TICKET the pod can
 * rank. Every field is optional and absent reads as today's behaviour.
 */
const ticketFields = {
  urgency: z
    .enum(ASK_URGENCIES)
    .optional()
    .describe(
      "How soon, as a hint: now (it blocks your work; ranked like today until batching lands) | today (default) | whenever. It can only LOWER the priority the pod derives: whenever ranks the ask lower."
    ),
  answerBy: z
    .string()
    .max(ASK_LIMITS.instantMaxChars)
    .refine(isAskInstant, {
      message:
        "answerBy must be an ISO-8601 instant with its offset, e.g. 2026-11-05T17:00:00Z",
    })
    .optional()
    .describe(
      "When the answer is needed, ISO-8601 with offset (2026-11-05T17:00:00Z). Due within the hour, it is the person's top priority and its push breaks through Focus."
    ),
  consequence: z
    .string()
    .trim()
    .min(1)
    .max(ASK_LIMITS.consequenceMaxChars)
    .optional()
    .describe(
      "One line: what the answer will DO (e.g. 'Publishes the post to LinkedIn')."
    ),
  reversible: z
    .boolean()
    .optional()
    .describe(
      "Whether what the answer does can be undone. Omit when you do not know."
    ),
  dedupeKey: z
    .string()
    .trim()
    .min(1)
    .max(ASK_LIMITS.dedupeKeyMaxChars)
    .optional()
    .describe(
      "Your own handle for this ticket: asking again with the same key UPDATES your open ask instead of adding a second one."
    ),
};

/**
 * The stakes the pod ACTS on. An agent may only RAISE them: its declared
 * `stakes` counts when it says `commitment`, never to lower what the pod
 * forces.
 *
 * `forced` is computed by the pod (the relay door), from facts
 * an agent cannot author: the slot fills a plan/deploy gate
 * (`AWAITED_GATE_PROPOSAL_TYPES`, `@synap/playbooks`), the answer would make a
 * human-only status move (`lifecycle.options[].humanOnly`), or it would spend.
 *
 * One fact IS visible on the ask alone, so it is forced here and no caller can
 * forget it: a `provide` of kind `secret` is always a commitment (a secret
 * reaches the vault only through the person's own provide door, never a chat).
 */
export function effectiveAskStakes(input: {
  ask: Ask | null | undefined;
  forced?: boolean;
}): AskStakes {
  const { ask, forced } = input;
  if (forced) return "commitment";
  if (!ask) return "routine";
  if (ask.stakes === "commitment") return "commitment";
  if (ask.mode === "provide" && ask.provide.kind === "secret")
    return "commitment";
  return "routine";
}

// ─── Who asked ──────────────────────────────────────────────────────────────

/**
 * What raised an ask when no agent did (founder, 2026-10-26: the
 * card NAMES THE CAUSE as a door, never "An agent"). Server-stamped on the
 * slot (`ExpectedOutput.askCause`) by the producer that wrote it:
 *   `decision`          — a `proposed` decision note (the decision-ask reactor)
 *   `gate`              — the session's plan/deploy gate
 *   `run`               — a run's turn end ("Keep the run going")
 *   `external_approval` — an external agent's approval request
 *   `param`             — a playbook input the run needs (`paramName`)
 *   `criterion`         — a failed check of the session (`criterionKey`)
 *   `playbook`          — a typed ask the playbook declared on the slot
 */
export const ASK_CAUSE_KINDS = [
  "decision",
  "gate",
  "run",
  "external_approval",
  "param",
  "criterion",
  "playbook",
] as const;
export type AskCauseKind = (typeof ASK_CAUSE_KINDS)[number];

export const AskCauseSchema = z.object({
  kind: z.enum(ASK_CAUSE_KINDS),
  /** The object the cause is — the card's door (the decision, the run). */
  ref: z
    .object({ kind: z.string().min(1).max(64), id: z.string().min(1).max(200) })
    .optional(),
  /** ISO — when the cause happened (the decision note's date). */
  at: z.string().optional(),
});
export type AskCause = z.infer<typeof AskCauseSchema>;

/**
 * One side of a confirm: the button's own words, what pressing it does, and
 * whether the agent recommends it. The founder (2026-10-26) overturned D-4
 * ("Yes and No at equal weight"): a confirm MAY recommend one answer and
 * state each answer's consequence, exactly like a choose option does
 * ({@link AskOptionSchema}'s `recommended` / `description`).
 */
export const AskConfirmAnswerSchema = z.object({
  /** The button's words; absent ⇒ "Yes" / "No". */
  label: z.string().min(1).max(ASK_LIMITS.optionLabelMaxChars).optional(),
  /** One-line consequence of this answer ("Marks the decision accepted"). */
  description: z.string().max(ASK_LIMITS.optionDescriptionMaxChars).optional(),
  /** The agent's recommended answer — at most ONE of `yes` / `no`. */
  recommended: z.boolean().optional(),
});
export type AskConfirmAnswer = z.infer<typeof AskConfirmAnswerSchema>;

/**
 * How a choose may ask to be drawn, beyond the plain list.
 *   `recommendation` — the ONE recommended option leads as the primary action,
 *                      its consequence and caution beside it; the other
 *                      options fold under one disclosure. For an asker that
 *                      has a clear best answer and wants a one-tap yes.
 */
export const ASK_CHOOSE_PRESENTATIONS = ["recommendation"] as const;
export type AskChoosePresentation = (typeof ASK_CHOOSE_PRESENTATIONS)[number];

const AskModesSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("confirm"),
    prompt: z.string().max(ASK_LIMITS.promptMaxChars).optional(),
    yes: AskConfirmAnswerSchema.optional(),
    no: AskConfirmAnswerSchema.optional(),
    /**
     * The person's own answer instead of a yes or a no ("Something else…").
     * OPEN unless `false` (founder 2026-12-30), as a choose's. `false` closes
     * it, for a yes / no that DRIVES something (a plan approval, a decision's
     * accept / reject): there a reply in words would be neither.
     */
    allowOther: z.boolean().optional(),
    ...lookedAtField,
    ...handBackFields,
    ...stakesField,
    ...ticketFields,
  }),
  z.object({
    mode: z.literal("choose"),
    /** The question itself, as a confirm's: the card's heading when given. */
    prompt: z.string().max(ASK_LIMITS.promptMaxChars).optional(),
    // "At most one recommended" is a CONTRACT rule enforced at the parse.
    options: z
      .array(AskChooseOptionSchema)
      .min(1)
      .max(ASK_LIMITS.optionsMax)
      .refine(atMostOneRecommended, {
        message: "at most one option may be recommended",
      }),
    /**
     * The person's own answer instead of an option ("Something else…"). OPEN
     * unless `false` (founder 2026-10-29): the person decides, so an agent's
     * choice never traps them in its options. `false` closes it, for a choice
     * whose answer code reads as a value (a typed playbook param).
     */
    allowOther: z.boolean().optional(),
    /**
     * How a host draws the choice ({@link ASK_CHOOSE_PRESENTATIONS}). Absent:
     * the plain list, the recommended option pre-selected. Opt-in, and only
     * honoured where it fits (`chooseRecommendation`, `./card.ts`).
     */
    presentation: z.enum(ASK_CHOOSE_PRESENTATIONS).optional(),
    ...lookedAtField,
    ...handBackFields,
    ...stakesField,
    ...ticketFields,
  }),
  z.object({
    mode: z.literal("form"),
    // An ask whose every field was a refused credential would be an ask
    // nobody can answer — refused loudly rather than stored empty.
    form: DynamicFormSpecSchema.refine((f) => f.fields.length > 0, {
      message:
        "a form ask needs at least one answerable field (credential fields are dropped — ask for a secret with mode 'provide', kind 'secret')",
    }),
    ...lookedAtField,
    ...handBackFields,
    ...stakesField,
    ...ticketFields,
  }),
  z.object({
    mode: z.literal("act"),
    /** Where to do it. Display/click-through only — the pod never fetches it. */
    url: httpUrl.optional(),
    steps: z
      .array(z.string().min(1).max(ASK_LIMITS.stepMaxChars))
      .max(ASK_LIMITS.stepsMax)
      .optional(),
    nextTime: AskNextTimeSchema.optional(),
    ...lookedAtField,
    ...handBackFields,
    ...stakesField,
    ...ticketFields,
  }),
  z.object({
    mode: z.literal("provide"),
    provide: AskProvideSchema,
    ...lookedAtField,
    ...handBackFields,
    ...stakesField,
    ...ticketFields,
  }),
]);

// The choose rule, for a confirm's two answers: a contract rule, at the
// parse. On the UNION, not the confirm member — under zod 3 a refined member
// is an effect `discriminatedUnion` cannot read.
export const AskSchema = AskModesSchema.superRefine((ask, ctx) => {
  if (ask.mode === "confirm" && ask.yes?.recommended && ask.no?.recommended) {
    ctx.addIssue({
      code: "custom",
      message: "at most one answer may be recommended",
      path: ["no", "recommended"],
    });
  }
});
export type Ask = z.infer<typeof AskSchema>;

/**
 * The question line an ask carries itself: a confirm's or a choice's `prompt`,
 * trimmed; "" when it carries none (every stored choice from before it could).
 * THE one reader: a surface that read `prompt` for one mode only lost the
 * question of the other (25 Dec 2026: a person saw "Brumelle decision" and
 * never "Pursue, nurture or drop Brumelle?").
 */
export function askPromptOf(
  ask: { mode?: unknown; prompt?: unknown } | null | undefined
): string {
  return (ask?.mode === "confirm" || ask?.mode === "choose") &&
    typeof ask.prompt === "string"
    ? ask.prompt.trim()
    : "";
}

// ─── The answer's typed value ───────────────────────────────────────────────

/**
 * What a `provide` answer stores: a REFERENCE, never the value. The arm's
 * `kind` matches the ask's `provide.kind`.
 */
export const AskProvideRefSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("secret"),
    vaultRef: z.string().refine(isVaultReference, "Must be a vault://<uuid>"),
  }),
  // Both are ROW IDS (a `secrets` connection row, a file entity) — uuids. The
  // shape is the first floor against a plaintext credential pasted where a
  // reference belongs: it cannot parse, so it never reaches a row, an event or
  // a message. The answer door then checks the row is the answerer's.
  z.object({ kind: z.literal("connection"), connectionId: z.string().uuid() }),
  z.object({ kind: z.literal("file"), fileId: z.string().uuid() }),
]);
export type AskProvideRef = z.infer<typeof AskProvideRefSchema>;

/**
 * The TYPED half of a slot's answer (`SlotAnswer.value`). Its human-readable
 * summary stays on `SlotAnswer.text` (see {@link summarizeAnswer}), so every
 * reader that only knows text keeps working. A `text` answer's words live on
 * that `text` — the value only records that it WAS free text.
 */
export const AskAnswerValueSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text") }),
  z.object({ type: z.literal("confirm"), confirmed: z.boolean() }),
  z.object({
    type: z.literal("chip"),
    chip: AskOptionSchema,
    /** The picked follow-up option, when the picked option opens one. */
    then: AskOptionSchema.optional(),
  }),
  z.object({ type: z.literal("form"), values: AskFormValuesSchema }),
  z.object({ type: z.literal("provide"), ref: AskProvideRefSchema }),
  /**
   * REFUSE (`./declined.ts`): the person will not give this. Taken for EVERY
   * mode and for a slot with no ask; the slot goes back to the agent with
   * the reason, nothing is granted, and the same ask cannot be asked again
   * while the refusal stands. `reason` is the person's words, for the agent.
   */
  z.object({
    type: z.literal(DECLINED_ANSWER_TYPE),
    reason: z.string().max(ASK_LIMITS.answerTextMaxChars).optional(),
  }),
]);
export type AskAnswerValue = z.infer<typeof AskAnswerValueSchema>;

// ─── Answer provenance + question disposition ──────────────────────
//
// WHERE an answer came from and where a question stands (pod doc 86890dee).
// Two stamps carry these fields, both SERVER-STAMPED: a slot's answer
// (`SlotAnswer`, mirrored in `@synap/playbooks`) and a room question's answer
// (`RoomPostMeta.answer`, api `services/messaging/room-post-kind.ts`).
//
// A person answers in the pod (a TAP) or in a Claude Code chat, whose agent
// then RELAYS their words. A relay of a `routine` ask is recorded as the answer
// (`via: 'relayed'`). A relay of a `commitment` ask (`effectiveAskStakes`) is
// NOT an answer yet: it is a `PendingRelayedAnswer` beside the question, which
// stays open and owed until the person taps Confirm (the tap door writes the
// answer with `via: 'tap'` + `confirmedAt`, keeping `relayedBy` / `quote`) or
// "Not what I said" (the pending relay is dropped).
//
// Lives in this file, not a sibling: the schemas read `ASK_LIMITS` and
// `AskAnswerValueSchema` at module load, and a sibling re-exported from here
// would evaluate before them (ESM cycle).

// ─── Provenance on an answer ────────────────────────────────────────────────

/**
 * `tap`     — the person answered in the pod themselves.
 * `relayed` — an agent carried the person's words from a chat; nobody tapped.
 */
export const ANSWER_VIA = ["tap", "relayed"] as const;
export type AnswerVia = (typeof ANSWER_VIA)[number];

/** Bound on a relay surface id (`claude-code`, `claude-code-harness`). */
export const RELAY_SURFACE_MAX_CHARS = 64;

/**
 * Optional fields on both answer stamps. All absent = an answer recorded
 * before relays existed, which was a tap (the only door there was).
 *
 * `confirmedAt` is set ONLY with `via: 'tap'`: the person tapped Confirm on an
 * answer an agent relayed. `via` then says who answered (the person), and
 * `relayedBy` / `relaySurface` / `quote` keep where the words came from — the
 * relay is never erased from the record by the confirm.
 */
export const AnswerProvenanceSchema = z.object({
  via: z.enum(ANSWER_VIA).optional(),
  /** The relaying AGENT's user id. */
  relayedBy: z.string().min(1).optional(),
  /** Where the words were said (`claude-code`). */
  relaySurface: z.string().min(1).max(RELAY_SURFACE_MAX_CHARS).optional(),
  /** The person's own words, verbatim — never the agent's paraphrase. */
  quote: z.string().max(ASK_LIMITS.answerTextMaxChars).optional(),
  /**
   * The document holding `quote` whole, when the words were longer than
   * `answerTextMaxChars`: `quote` is then their start.
   */
  quoteDocumentId: z.string().uuid().optional(),
  /** ISO, server clock: the person confirmed a relayed answer. */
  confirmedAt: z.string().optional(),
});
export type AnswerProvenance = z.infer<typeof AnswerProvenanceSchema>;

/**
 * How an answer arrived. Absent `via` reads `tap`: every answer stored before
 * this field existed came through a tap door (agent keys were refused there).
 */
export function answerVia(
  answer: Pick<AnswerProvenance, "via"> | null | undefined
): AnswerVia {
  return answer?.via === "relayed" ? "relayed" : "tap";
}

/**
 * Did an agent carry these words from a chat? True on a relay nobody tapped
 * AND on one the person then confirmed (the confirm writes `via: 'tap'` but
 * keeps `relayedBy`): the relay is never erased from what the receipt says.
 * The ONE reader for every surface.
 */
export function answerWasRelayed(
  answer: Pick<AnswerProvenance, "via" | "relayedBy"> | null | undefined
): boolean {
  return answerVia(answer) === "relayed" || Boolean(answer?.relayedBy);
}

// ─── A relay that waits for the person's tap ────────────────────────────────

/**
 * A relayed answer to a `commitment` ask, held BESIDE the question instead of
 * on it (`RoomPostMeta.pendingRelay`, `ExpectedOutput.pendingRelay`).
 *
 * WHY a separate stamp and not `answer` + a flag: "open" is the ABSENCE of
 * `answer` everywhere it is read — the open-question SQL predicate
 * (`@synap/database` `openRoomQuestionConditions`), the room answer door's
 * atomic claim (`WHERE NOT (… ? 'answer')`) and the owed-slot read. A pending
 * relay is still waiting on the person, so it must stay open in all three:
 * keeping it off `answer` means none of them changes, and the person's tap
 * still claims `answer` atomically through the door it uses today. One JSONB
 * write stamps it (the relay door), one write clears it.
 */
export const PendingRelayedAnswerSchema = z.object({
  /** The answer as it would be recorded (`SlotAnswer.text`). */
  text: z.string().max(ASK_LIMITS.answerTextMaxChars),
  /** The typed answer it pre-fills, when the ask has one. */
  value: AskAnswerValueSchema.optional(),
  relayedBy: z.string().min(1),
  relaySurface: z.string().min(1).max(RELAY_SURFACE_MAX_CHARS).optional(),
  quote: z.string().max(ASK_LIMITS.answerTextMaxChars).optional(),
  /** See `AnswerProvenanceSchema.quoteDocumentId`. */
  quoteDocumentId: z.string().uuid().optional(),
  /** ISO, server clock. */
  relayedAt: z.string(),
});
export type PendingRelayedAnswer = z.infer<typeof PendingRelayedAnswerSchema>;

// ─── A question closed without an answer ────────────────────────────────────

/**
 * Why a room question stopped being open without an answer. The SAME tokens
 * as the matching `OUTPUT_RETIRED_REASONS` (`@synap/playbooks`), so a slot
 * and a room question that closed for one reason read one word.
 *   `session_ended` — its session ended with the question still open.
 *   `withdrawn`     — the agent withdrew it, overtaken.
 */
export const QUESTION_CLOSED_REASONS = ["session_ended", "withdrawn"] as const;
export type QuestionClosedReason = (typeof QUESTION_CLOSED_REASONS)[number];

/** `RoomPostMeta.closed` — stamped once, server-side; never deleted. */
export const QuestionClosedSchema = z.object({
  reason: z.enum(QUESTION_CLOSED_REASONS),
  /** ISO, server clock. */
  at: z.string(),
  /** Who closed it (an agent's user id for a withdrawal); absent = the pod. */
  by: z.string().optional(),
  /** One line: why it was withdrawn ("you answered it in the brief"). */
  note: z.string().max(ASK_LIMITS.promptMaxChars).optional(),
});
export type QuestionClosed = z.infer<typeof QuestionClosedSchema>;

/**
 * `RoomPostMeta.state` — how a slot's card ended, written by the pod beside
 * `answer` / `closed` (older clients read those, and `closed.reason` is a
 * strict enum). Absent on an open card and on cards stamped before it existed.
 */
export const QUESTION_STATES = [
  "answered",
  "approved",
  "rejected",
  "expired",
  "withdrawn",
  "superseded",
  "resolved",
] as const;
export type QuestionState = (typeof QUESTION_STATES)[number];

// ─── Where a question stands ────────────────────────────────────────────────

export const QUESTION_DISPOSITIONS = [
  "open",
  "answered",
  "relayed",
  "awaiting_your_tap",
  "withdrawn",
  "closed_session_ended",
] as const;
export type QuestionDisposition = (typeof QUESTION_DISPOSITIONS)[number];

export interface QuestionDispositionInput {
  answer?: AnswerProvenance | null;
  closed?: Pick<QuestionClosed, "reason" | "note"> | null;
  pendingRelay?: Pick<PendingRelayedAnswer, "relayedBy"> | null;
  state?: QuestionState | null;
}

/**
 * THE reading of a question's state, for both stamps and every surface.
 *
 * Order is the rule:
 *  1. An answer wins: whatever closed later, the person's answer is the fact.
 *     `relayed` only while nobody tapped (a confirm writes `via: 'tap'`).
 *  2. A closure next: a session that ended over a pending relay closes it too.
 *  3. A terminal `state` alone: its answer states read answered, the rest
 *     withdrawn.
 *  4. A pending relay: words came in from a chat, the tap is still owed.
 *  5. Otherwise open.
 */
export function questionDisposition(
  input: QuestionDispositionInput
): QuestionDisposition {
  if (input.answer) {
    return answerVia(input.answer) === "relayed" ? "relayed" : "answered";
  }
  if (input.closed) {
    return input.closed.reason === "withdrawn"
      ? "withdrawn"
      : "closed_session_ended";
  }
  if (input.state) {
    return ["answered", "approved", "rejected"].includes(input.state)
      ? "answered"
      : "withdrawn";
  }
  if (input.pendingRelay) return "awaiting_your_tap";
  return "open";
}

// ─── Rules ──────────────────────────────────────────────────────────────────

/**
 * Which door an ask resolves through.
 *   `answer` — input back to the agent (confirm / choose / form / provide):
 *              the answer door hands the slot back and wakes the agent.
 *   `attest` — `act`: the person did it; the attest door ("I did this").
 *   `legacy` — no ask: today's behaviour (free text, "I did this", "Not mine").
 *
 * ONE EXCEPTION, on every resolution: a REFUSAL (`{ type: "declined" }`,
 * `./declined.ts`) always goes through the ANSWER door, an `act` ask and an
 * ask-less slot included. Refusing is not doing, so it is never an attest.
 */
export type AskResolution = "answer" | "attest" | "legacy";

export function resolveAskResolution(
  ask: Pick<Ask, "mode"> | null | undefined
): AskResolution {
  if (!ask) return "legacy";
  return ask.mode === "act" ? "attest" : "answer";
}

/** The refusal rule's readers — see `./declined.ts` (zod-free). */
export {
  DECLINED_ANSWER_TYPE,
  declinedAnswerText,
  declinedReasonOf,
  isDeclinedAnswer,
  isDeclinedValue,
} from "./declined.js";

/** The decision-ask rule and the slot's effective ask — see `./ends-with-session.ts` (zod-free). */
export {
  deriveDecisionAsk,
  effectiveSlotAsk,
  type DecisionAskSlotLite,
} from "./ends-with-session.js";

export type AskAnswerRefusalCode =
  | "wrong_door"
  | "type_mismatch"
  | "not_offered"
  /** The picked option opens a follow-up, and the answer did not pick from it. */
  | "follow_up_required"
  | "other_not_allowed"
  | "text_required"
  | "unknown_field"
  | "missing_field"
  | "invalid_field"
  | "provide_mismatch"
  /**
   * The pod's own check (not this pure rule): the reference names nothing the
   * answerer owns or can see — an unknown / deleted / someone else's secret,
   * connection or file. Never echoes the reference.
   */
  | "provide_unreachable";

export type AskAnswerValidation =
  | {
      ok: true;
      /**
       * The value to STORE. For a chip this is the OFFERED option, never the
       * caller's copy — a client cannot restyle an option's consequence or
       * mark its own pick "recommended".
       */
      value: AskAnswerValue;
    }
  | { ok: false; code: AskAnswerRefusalCode; message: string };

function refuse(
  code: AskAnswerRefusalCode,
  message: string
): AskAnswerValidation {
  return { ok: false, code, message };
}

function isBlank(v: unknown): boolean {
  return (
    v === undefined ||
    v === null ||
    (typeof v === "string" && v.trim() === "") ||
    (Array.isArray(v) && v.length === 0)
  );
}

/**
 * Does this choice take the person's own words instead of an option? Yes
 * unless it is CLOSED: `allowOther: false`, or a pass / fail GRADE (a
 * criterion slot, `CRITERION_GRADE_VALUES` in `../focus-sessions` — an answer
 * in words there would mark the slot answered while the verdict never moves;
 * slots filed before `allowOther: false` was written on them carry no flag).
 */
export function chooseTakesOwnAnswer(
  ask: Extract<Ask, { mode: "choose" }>
): boolean {
  if (ask.allowOther === false) return false;
  if (ask.allowOther === true) return true;
  const grades = ["pass", "fail"];
  return !ask.options.every((o) => grades.includes(o.value ?? o.label));
}

/**
 * Does this confirm take the person's own words instead of a yes or a no?
 * Yes unless it is CLOSED (`allowOther: false`). Asks whose yes / no drives an
 * effect or a gate are filed closed.
 */
export function confirmTakesOwnAnswer(
  ask: Extract<Ask, { mode: "confirm" }>
): boolean {
  return ask.allowOther !== false;
}

/**
 * Does this answer fit this ask? The ONE rule, pure — the pod's answer door and
 * every client call it, so a client never offers what the pod would refuse.
 *
 * `value` must already be a parsed {@link AskAnswerValue} (form values are then
 * already bounded and redacted). `text` is the accompanying free text: required
 * for a `text` answer, an optional note otherwise.
 *
 * - a refusal (`{ type: "declined" }`) ⇒ accepted for EVERY mode and for no
 *   ask, before anything else: the person may always say no, and an `act`
 *   ask is refused through the answer door, never attested.
 * - no ask ⇒ only free text (today's behaviour).
 * - `act` ⇒ refused (`wrong_door`): it resolves through the attest door.
 * - `confirm` ⇒ a confirm value, or the person's own words unless the ask is
 *   closed (`confirmTakesOwnAnswer`).
 * - `choose` ⇒ one of the OFFERED options (matched by value, else label), or
 *   the person's own words unless the ask is closed (`chooseTakesOwnAnswer`).
 * - `form` ⇒ keys the spec declares, every required field present, enum
 *   constraints honoured.
 * - `provide` ⇒ a reference of the kind the ask asked for.
 */
export function validateAnswerAgainstAsk(
  ask: Ask | null | undefined,
  value: AskAnswerValue,
  text?: string | null
): AskAnswerValidation {
  if (value.type === DECLINED_ANSWER_TYPE) {
    const reason = value.reason?.trim();
    return {
      ok: true,
      value: reason
        ? { type: DECLINED_ANSWER_TYPE, reason }
        : { type: DECLINED_ANSWER_TYPE },
    };
  }
  const hasText = typeof text === "string" && text.trim().length > 0;
  if (value.type === "text" && !hasText) {
    return refuse("text_required", "A free-text answer needs its text.");
  }
  if (!ask) {
    return value.type === "text"
      ? { ok: true, value }
      : refuse(
          "type_mismatch",
          "This slot asks for a free-text answer — there is no typed ask on it."
        );
  }
  switch (ask.mode) {
    case "act":
      return refuse(
        "wrong_door",
        'This ask is something to DO — say "I did this" (attest), not an answer.'
      );
    case "confirm":
      if (value.type === "confirm") return { ok: true, value };
      if (value.type === "text") {
        return confirmTakesOwnAnswer(ask)
          ? { ok: true, value }
          : refuse(
              "other_not_allowed",
              "Answer yes or no — this ask does not take another answer."
            );
      }
      return refuse("type_mismatch", "This ask takes a yes or a no.");
    case "choose": {
      if (value.type === "text") {
        return chooseTakesOwnAnswer(ask)
          ? { ok: true, value }
          : refuse(
              "other_not_allowed",
              "Pick one of the offered options — this ask does not take another answer."
            );
      }
      if (value.type !== "chip") {
        return refuse("type_mismatch", "This ask takes one of its options.");
      }
      const wanted = askOptionKey(value.chip);
      const offered = ask.options.find((o) => askOptionKey(o) === wanted);
      if (!offered) {
        return refuse(
          "not_offered",
          `"${value.chip.label}" is not one of the offered options.`
        );
      }
      // The decision tree, one level: an option that opens a follow-up needs
      // its answer; one that opens none takes no `then`.
      const { followUp, ...chip } = offered;
      if (!followUp) {
        return value.then
          ? refuse(
              "not_offered",
              `"${offered.label}" asks nothing further: send the option alone.`
            )
          : { ok: true, value: { type: "chip", chip } };
      }
      if (!value.then) {
        return refuse(
          "follow_up_required",
          `"${offered.label}" asks a follow-up: ${followUp.prompt}`
        );
      }
      const thenKey = askOptionKey(value.then);
      const picked = followUp.options.find((o) => askOptionKey(o) === thenKey);
      if (!picked) {
        return refuse(
          "not_offered",
          `"${value.then.label}" is not one of the follow-up's options.`
        );
      }
      return { ok: true, value: { type: "chip", chip, then: picked } };
    }
    case "form": {
      if (value.type !== "form") {
        return refuse("type_mismatch", "This ask takes the form's values.");
      }
      const fields = new Map(ask.form.fields.map((f) => [f.key, f]));
      for (const key of Object.keys(value.values)) {
        if (!fields.has(key)) {
          return refuse(
            "unknown_field",
            `"${key}" is not a field of this form.`
          );
        }
      }
      for (const field of ask.form.fields) {
        const v = value.values[field.key];
        if (field.required && isBlank(v)) {
          return refuse(
            "missing_field",
            `"${field.label || field.key}" is required.`
          );
        }
        const allowed = field.constraints?.enum;
        if (allowed && !isBlank(v)) {
          const picked = Array.isArray(v) ? v : [v];
          if (
            !picked.every((p) => typeof p === "string" && allowed.includes(p))
          ) {
            return refuse(
              "invalid_field",
              `"${field.label || field.key}" must be one of: ${allowed.join(", ")}.`
            );
          }
        }
      }
      return { ok: true, value };
    }
    case "provide":
      if (value.type !== "provide") {
        return refuse(
          "type_mismatch",
          "This ask takes a reference, not a value."
        );
      }
      return value.ref.kind === ask.provide.kind
        ? { ok: true, value }
        : refuse(
            "provide_mismatch",
            `This ask wants a ${ask.provide.kind}, not a ${value.ref.kind}.`
          );
  }
}

// ─── The ask as answered (frozen snapshot) ──────────────────────────────────

/**
 * The ask AS IT WAS POSED, frozen onto the answer the moment it lands
 * (`SlotAnswer.askSnapshot`, `@synap/playbooks`).
 *
 * WHY. Answering hands a human slot back to the agent, and the hand-back
 * clears `ask` / `why` (`stampUnblocked`) — so the option set, the option the
 * agent RECOMMENDED and what it looked at were gone the moment the person
 * chose. "The AI recommended EU, the person picked US" is exactly the signal a
 * decision mesh learns from, and it was the first thing thrown away.
 *
 * `chosenKey` is the picked option's identity (`askOptionKey`) for a choose,
 * `"yes"` / `"no"` for a confirm, and `null` for anything else (a free-text
 * "Other…", a room reply in words, a form, a provide). `recommendedKey` uses the
 * same keys (a confirm's recommended `yes` / `no`, decision 2026-10-26).
 * `followedRecommendation` is `null` when there was no recommendation to
 * follow — NEVER `false`, which
 * would read as the person overruling advice nobody gave.
 *
 * `lookedAt` is stored as `{kind, id}` only: the server-resolved `title` the
 * owed read adds is a per-viewer projection, never data.
 */
export const AskSnapshotSchema = z.object({
  mode: z.enum(ASK_MODES),
  /** A confirm's own question line. */
  prompt: z.string().max(ASK_LIMITS.promptMaxChars).optional(),
  /** The slot's `why` when it was asked (cleared by the hand-back). */
  why: z.string().max(500).optional(),
  /** A choose's FULL option list, `recommended` flag and follow-ups included. */
  options: z.array(AskChooseOptionSchema).max(ASK_LIMITS.optionsMax).optional(),
  chosenKey: z.string().nullable(),
  /**
   * The picked FOLLOW-UP option's identity (`askOptionKey`), when the chosen
   * option opened one: the path is `chosenKey` → `thenKey`. Absent otherwise.
   */
  thenKey: z.string().optional(),
  recommendedKey: z.string().nullable(),
  followedRecommendation: z.boolean().nullable(),
  lookedAt: z
    .array(AskLookedAtRefSchema)
    .max(ASK_LIMITS.lookedAtMax)
    .optional(),
});
export type AskSnapshot = z.infer<typeof AskSnapshotSchema>;

/** The confirm arm's two keys — what `chosenKey` holds for a yes / a no. */
export const ASK_CONFIRM_KEYS = { yes: "yes", no: "no" } as const;

/** The confirm answer the agent recommends (`yes` / `no`), else `null`. */
export function confirmRecommendedKey(
  ask: Ask | null | undefined
): string | null {
  if (ask?.mode !== "confirm") return null;
  if (ask.yes?.recommended) return ASK_CONFIRM_KEYS.yes;
  if (ask.no?.recommended) return ASK_CONFIRM_KEYS.no;
  return null;
}

/**
 * Freeze an ask + the answer given to it. Pure. `value` absent ⇒ an answer in
 * words (the room-reply entrance), whose pick is unknown.
 */
export function buildAskSnapshot(
  ask: Ask,
  value: AskAnswerValue | null | undefined,
  why?: string | null
): AskSnapshot {
  const options = ask.mode === "choose" ? ask.options : undefined;
  const recommended = options?.find((o) => o.recommended === true);
  const recommendedKey = recommended
    ? askOptionKey(recommended)
    : confirmRecommendedKey(ask);
  const chosenKey =
    value?.type === "chip"
      ? askOptionKey(value.chip)
      : value?.type === "confirm"
        ? value.confirmed
          ? ASK_CONFIRM_KEYS.yes
          : ASK_CONFIRM_KEYS.no
        : null;
  // Unknown pick (words, not a chip) ⇒ unknown, not "overruled".
  const followedRecommendation =
    recommendedKey === null
      ? null
      : value?.type === "chip" || value?.type === "confirm"
        ? chosenKey === recommendedKey
        : value?.type === "text"
          ? false
          : null;
  const prompt = askPromptOf(ask);
  const trimmedWhy = typeof why === "string" ? why.trim() : "";
  return {
    mode: ask.mode,
    ...(prompt ? { prompt } : {}),
    ...(trimmedWhy ? { why: trimmedWhy.slice(0, 500) } : {}),
    ...(options ? { options: options.map((o) => ({ ...o })) } : {}),
    chosenKey,
    ...(value?.type === "chip" && value.then
      ? { thenKey: askOptionKey(value.then) }
      : {}),
    recommendedKey,
    followedRecommendation,
    ...(ask.lookedAt?.length
      ? { lookedAt: ask.lookedAt.map(({ kind, id }) => ({ kind, id })) }
      : {}),
  };
}

function formatFormValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(formatFormValue).join(", ");
  return JSON.stringify(v);
}

/**
 * The human-readable line that stays on `SlotAnswer.text` — so every reader
 * that predates the typed value (the CLI's `session wait`, the room post, the
 * agent's continuation packet) keeps reading a sentence. What keeps a secret
 * OFF it is upstream, and it is a floor, not a guarantee: credential-named or
 * -typed form fields are dropped when the ask is parsed, tagged secrets and
 * values under credential-named keys are redacted when the values are parsed,
 * and a `provide` answer names the KIND of thing handed over, never a
 * reference's contents. A key a person pastes into an ordinary field ("Notes")
 * is not detectable here and WILL be summarised.
 *
 * `text` (the free text or note) is appended after an em dash when present.
 */
export function summarizeAnswer(
  ask: Ask | null | undefined,
  value: AskAnswerValue,
  text?: string | null,
  /**
   * The provided thing's DISPLAY name, when the caller resolved it (the pod's
   * answer door reads the file's title after checking it is visible). Never a
   * reference, never a value.
   */
  opts?: {
    refName?: string | null;
    /**
     * Who can now read a handed-over secret — the receipt's second half
     * (`provideSecretAccessLine`, `./provide.ts`). The pod passes it with the
     * moment the receipt is written.
     */
    secretAccess?: { grant: ProvideSecretGrant; now: number };
  }
): string {
  const note = typeof text === "string" ? text.trim() : "";
  const withNote = (head: string) => (note ? `${head} — ${note}` : head);
  switch (value.type) {
    case "text":
      return note;
    case "confirm":
      return withNote(value.confirmed ? "Yes" : "No");
    case "chip":
      return withNote(
        value.then
          ? `${value.chip.label} → ${value.then.label}`
          : value.chip.label
      );
    case "form": {
      const labels = new Map(
        ask?.mode === "form"
          ? ask.form.fields.map((f) => [f.key, f.label || f.key])
          : []
      );
      const parts = Object.entries(value.values)
        .filter(([, v]) => !isBlank(v))
        .map(([k, v]) => `${labels.get(k) ?? k}: ${formatFormValue(v)}`);
      return withNote(parts.join("; ") || "Submitted the form");
    }
    case DECLINED_ANSWER_TYPE:
      // "Refused: <reason>", the agent's words to act on (`./declined.ts`).
      return withNote(declinedAnswerText(value.reason));
    case "provide": {
      const head =
        value.ref.kind === "secret"
          ? `Stored the secret${ask?.mode === "provide" && ask.provide.kind === "secret" ? ` "${ask.provide.name}"` : ""} in the vault`
          : value.ref.kind === "connection"
            ? `Connected${ask?.mode === "provide" && ask.provide.kind === "connection" ? ` ${resolveServiceName(ask.provide.service)}` : " the account"}`
            : opts?.refName?.trim()
              ? `Attached "${opts.refName.trim()}"`
              : "Attached a file";
      const access =
        value.ref.kind === "secret" && opts?.secretAccess
          ? ` · ${provideSecretAccessLine(opts.secretAccess.grant, opts.secretAccess.now)}`
          : "";
      return withNote(head + access);
    }
  }
}

// ─── Door helpers (shared by the pod's doors and every client) ──────────────

/**
 * Can this ask be answered IN the row, without opening anything? A yes/no, or
 * a pick among ≤ 3 fixed options. Anything wider (a form, a provide, "Other…",
 * a long option list) needs its own sheet. An absent ask is a free-text answer
 * and is never inline. A choose whose option opens a follow-up is never
 * inline either: a one-tap row cannot send the follow-up's pick (`then`).
 */
export function askAnswersInline(ask: Ask | null | undefined): boolean {
  if (!ask) return false;
  if (ask.mode === "confirm") return true;
  return (
    ask.mode === "choose" &&
    ask.options.length <= 3 &&
    ask.allowOther !== true &&
    !ask.options.some((o) => o.followUp)
  );
}

/** JSON with object keys SORTED at every depth and `undefined` dropped. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * A stable fingerprint of an ask — what a client answered AGAINST. The client
 * sends it with its answer; the pod compares it with the slot's CURRENT ask and
 * refuses with `ask_changed:` when the agent re-asked in between (so a person
 * never answers a question they were not shown).
 *
 * Key-order independent on purpose: the ask is stored in JSONB, which does NOT
 * preserve key order, so a client that fingerprints the ask it READ must get
 * the same value the pod computes from the same row. `undefined` members are
 * ignored for the same reason (JSON never carries them). An absent ask is
 * `"none"`. The hash is 53-bit cyrb53 — a change detector, not a MAC.
 *
 * `lookedAt` is OUTSIDE the fingerprint: it is provenance, not the question.
 * The owed read resolves each ref's `title` into it for the viewer, so a client
 * fingerprinting the ask it READ would otherwise never match the stored one.
 * The hand-back (`did`, `show`) is outside for the same two reasons: it is
 * what the agent did and what to look at, not the question, and `show` is
 * named for the viewer the same way.
 */
export function askFingerprint(ask: Ask | null | undefined): string {
  if (!ask) return "none";
  const { lookedAt: _provenance, did: _did, show: _show, ...question } = ask;
  const text = canonicalJson(question);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Message prefixes the pod's answer / attest doors put on the two ask
 * refusals, so a client can tell them apart without parsing prose:
 *   `ask_changed:` — CONFLICT: the slot's ask is no longer the one answered.
 *   `ask_invalid:` — BAD_REQUEST: the answer does not fit the ask (or the ask
 *                   resolves through the other door).
 */
export const ASK_CHANGED_PREFIX = "ask_changed:";
export const ASK_INVALID_PREFIX = "ask_invalid:";

/**
 * The phrases the slot doors use when the slot MOVED ON under the person —
 * delivered, retired, no longer declared, or no longer theirs. The doors build
 * their refusal messages FROM these, so {@link askRefusalIsStale} matches the
 * pod's own words rather than a copy of them.
 */
export const SLOT_MOVED_ON_PHRASES = {
  alreadyDone: "is already delivered",
  retired: "was retired",
  unknownLabel: "declares no output labelled",
  notOwedByYou: "is not blocked on you",
} as const;

/**
 * Is this refusal STALE — the ask changed or the slot moved on — as opposed to
 * a wrong answer? A stale refusal means "re-read the slot and re-render, keep
 * the draft"; a wrong answer means "fix the input".
 */
export function askRefusalIsStale(message: string | null | undefined): boolean {
  if (typeof message !== "string") return false;
  if (message.startsWith(ASK_CHANGED_PREFIX)) return true;
  if (message.startsWith(ASK_INVALID_PREFIX)) return false;
  return Object.values(SLOT_MOVED_ON_PHRASES).some((p) => message.includes(p));
}

/** Re-exported beside the form-values schema that applies it. */
export { redactSecretValues } from "../vault/index.js";

/** A playbook param as an ask — see `./param.ts`. */
export {
  PLAYBOOK_PARAM_TYPES,
  PLAYBOOK_PARAM_FIELD_TYPE,
  playbookParamFieldType,
  playbookParamAsk,
  playbookParamField,
  type PlaybookParamTypeName,
  type PlaybookParamLike,
} from "./param.js";

/** Handing something over for a `provide` ask — see `./provide.ts`. */
export {
  PROVIDE_SECRET_GRANT_MINUTES,
  PROVIDE_SECRET_ONCE_MINUTES,
  PROVIDE_SECRET_USES,
  provideSecretUsesMinutes,
  provideSecretAccessLine,
  provideGrantNote,
  provideExpectedGranteeId,
  provideAccountChoices,
  providePrePickedAccount,
  provideFileAccepts,
  provideAcceptAttribute,
  type ProvideSecretGrant,
  type ProvideSecretGrantRefusal,
  type ProvideSecretGrantOffer,
  type ProvideSecretUses,
  type ProvideSecretGrantUses,
  type ProvideStandingGrant,
  type ProvideConnectUnavailableReason,
  type ProvideConnectionRowLite,
  type ProvideAccountChoice,
} from "./provide.js";

/** The ask card's words as catalogs (en + fr) — see `./copy.ts`. */
export { askCopyCatalogs, askT } from "./copy.js";

/** The Ask card's shared surface rules and copy — see `./card.ts`. */
export {
  ASK_COPY,
  askCopy,
  type AskCopy,
  LOOKED_AT_ROW_CAP,
  askSlotStanding,
  classifyAskRefusal,
  askRowRegion,
  askOptionChips,
  askOptionForChip,
  followUpChips,
  askRiskView,
  askIsSwipeSafe,
  askSwipeAnswer,
  type AskSwipeInput,
  actView,
  askNextTimeView,
  type AskNextTimeView,
  askRecommendationOutcome,
  answerProvenanceMark,
  ASK_MODES_ENDING_WITH_SESSION,
  askCardView,
  askCardDue,
  askEndsWithSession,
  askFate,
  isAskReviewLater,
  effectiveAskCause,
  effectiveSlotUnblocks,
  ASK_UNBLOCKS_DEFAULT,
  ASK_TEMPLATE_TEXTS,
  isAskTemplateText,
  describeResolvesWhen,
  describeAskClosed,
  askClosedLine,
  askClosedRoomLine,
  requestEndsLine,
  askLapsedRoomLine,
  askNotAskedAgainRoomLine,
  askNotAskedOnFileRoomLine,
  askNotAskedLine,
  type AskClosedReceipt,
  stripAskVerbPrefix,
  askTextRestates,
  stripLeadingRestatement,
  askCardSlotOf,
  slotAwaitsTap,
  relayRecordedAnswer,
  roomQuestionConfirmDoor,
  type AskCardSlotSource,
  type AskCardPendingRelay,
  type AskTapSlot,
  type RelayRecordedAnswer,
  type RoomQuestionConfirmDoor,
  type AskCardAnswer,
  type AskCardAsker,
  type AskCardDue,
  type AskCardRefuse,
  type AskCardSlot,
  type AskCardView,
  type AskCardViewOptions,
  type AskFate,
  type AnswerProvenanceMark,
  type AskRecommendationOutcome,
  type AskRecommendationOutcomeKind,
  type AskSlotLite,
  type AskSlotStanding,
  type AskRefusal,
  type AskRefusalKind,
  type AskRowRegion,
  type AskRowRegionOptions,
  type AskOptionChip,
  chooseRecommendation,
  type ChooseRecommendation,
  type ActView,
  askAllowedRoomLine,
} from "./card.js";

/**
 * The question's own life as slot fields (subject key, resolvesWhen, lapse,
 * the two receipts) — see `./slot-fields.ts`. The envelope built on them is
 * `@synap-core/types/ask/envelope`, never re-exported here (`./envelope.ts`).
 */
export {
  ASK_SUBJECT_KEY_MAX_CHARS,
  ASK_SUBJECT_KEY_PATTERN,
  ASK_ON_LAPSE,
  RESOLVES_WHEN_MOVES_MAX_CHARS,
  AskSubjectKeySchema,
  AskResolvesWhenSchema,
  AskLapsesAtSchema,
  AskOnLapseSchema,
  AskResolvedBySchema,
  AskMergedIntoSchema,
  askCauseKeyOf,
  isAskSubjectKey,
  normalizeAskSubjectKey,
  type AskResolvesWhen,
  type AskOnLapse,
  type AskResolvedBy,
  type AskMergedInto,
} from "./slot-fields.js";

/** A room post's marker and its one reader — see `./room-post.ts`. */
export {
  ROOM_POST_KINDS,
  ROOM_POST_META_KEY,
  ROOM_POST_SLOT_LABEL_MAX,
  readRoomPostMeta,
  type RoomPostRecord,
  type RoomPostDecision,
  type RoomPostKind,
  type RoomPostMeta,
  type AskSettledBy,
} from "./room-post.js";

/** A decision's card in the room, as text and as data — see `./decision-room.ts`. */
export {
  decisionRoomOptions,
  decisionChoiceLabel,
  decisionCardText,
  decisionDecidedLine,
  decisionTapRoomLine,
} from "./decision-room.js";

/** A decision entity's ask record → the shared outcome rule — see `./decision-record.ts`. */
export {
  decisionAskSnapshot,
  decisionRecordView,
  type DecisionRecordOption,
  type DecisionRecordView,
} from "./decision-record.js";

/** The `:::synap-ask` embed's one read model, receipt rules and copy — see `./embed.ts`. */
export {
  ASK_EMBED_HIDDEN_CODES,
  askCardReceipt,
  askEmbedRead,
  askSlotAnswer,
  type AskSlotAnswer,
  askEmbedRef,
  askEmbedUnfiled,
  askFailedLine,
  findAskSlot,
  receiptStands,
  type AskCardEvent,
  type AskEmbedSource,
  type AskReadFailure,
  type AskReceipt,
  type AskSettleKind,
  type EmbedAskRead,
  type StoredAskSlot,
} from "./embed.js";
export { askEmbedCopy } from "./embed-copy.js";
export { askAboutOf, type AskAbout, type SlotAnchor } from "./slot-anchor.js";
