/**
 * What the step panel never draws: the ONE home of its masking. Every value
 * of an automation node goes through here before it is drawn, whatever its
 * field is called.
 *
 * DISPLAY ONLY. The raw node is in the `automations.get` answer of every
 * reader of the automation; this keeps a credential off the SCREEN (a
 * screenshot, a screen share, a reader over the shoulder), nothing more.
 *
 * It masks by default where it cannot tell: a false mask reads "Set, not
 * shown" (or the mark inside a text), a miss shows a credential. A secret is
 * never shown in part.
 *
 * The names (`SECRET_KEY`) follow the pod's own key rules, pinned by
 * `__tripwires__/step-secret-names.test.ts`: `SECRET_PAYLOAD_KEY`
 * (`packages/types/src/property-render/secret-key.ts`) and `SECRET_KEY_NAME`
 * (`packages/shared-utils/src/redact-secrets.ts`), widened. Not the pod's
 * `isSecretPayloadKey` itself: it lets a pointer to a credential through
 * (`npmTokenVaultRef`), and knows no `pin`, `signature` or connection. The
 * words are mirrored, never narrowed.
 */

import { isUuid } from "@synap-core/types/property-render";

/** What stands where a secret sits inside a value drawn as one text. */
export const HIDDEN_MARK = "•••";

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row =>
  !!v && typeof v === "object" && !Array.isArray(v);

// ── Names ───────────────────────────────────────────────────────────────────

/**
 * A field that holds a secret by its NAME. A connection id is a `secrets` row
 * id: named, not drawn. `auth` is the word, never the start of `author`.
 */
const SECRET_KEY = new RegExp(
  [
    "secret|token|passw(or)?d|passwd|passphrase|passcode",
    "authori[sz]ation|credential|cookie|bearer|signature|jwt|hmac",
    "api[-_ ]?key|private[-_ ]?key",
    "(access|secret|signing|sign|auth|licen[cs]e|encryption|master|service|client|app|consumer|webhook|shared|session|subscription|function|ssh|pgp|gpg)[-_ ]?key",
    "(auth|access|verification|verify|security|one[-_ ]?time)[-_ ]?code",
    "^connection(id)?$",
    "^(sig|code|otp|totp|pin|pat|sas|auth|apikey)$",
    "[-_ ](sig|otp|pin|auth)$",
    "^(x-)?auth[-_ ]",
  ].join("|"),
  "i"
);
/** `authHeader`, `basicAuth`. Case counts: `author` is not `auth`. */
const SECRET_KEY_CAMEL = /^auth[A-Z]|[a-z]Auth$/;

export function isSecretField(key: string): boolean {
  return SECRET_KEY.test(key) || SECRET_KEY_CAMEL.test(key);
}

/**
 * A field named exactly `key`: a credential in a query, a body or a mapping
 * (`?key=AIza…`), and the claim's own name on a node (`key` beside
 * `namespace`). So it is a secret everywhere but as a node's own field, where
 * its value is still read like any text.
 */
const BARE_KEY = /^key$/i;

/** How many tokens a model may use is a setting: `maxTokens: 2000`. */
const TOKEN_COUNT =
  /^(max|min|num|total|input|output|prompt|completion)[-_ ]?\w*tokens?$|tokens?[-_ ]?(limit|count|budget|max|min)$/i;

/**
 * Whether `value` under `key` is never drawn, whatever it holds. A yes/no is
 * a setting whatever its field is called; a number is one only under a name
 * that counts tokens. `nested`: inside a mapping, a body or a query.
 */
export function isSecretEntry(
  key: string,
  value: unknown,
  nested: boolean
): boolean {
  if (typeof value === "boolean") return false;
  if (typeof value === "number" && TOKEN_COUNT.test(key)) return false;
  return isSecretField(key) || (nested && BARE_KEY.test(key));
}

// ── Token shapes ────────────────────────────────────────────────────────────

/** `isUuid` as a plain yes/no: its guard would narrow a string to nothing. */
const isUuidText = (text: string): boolean => isUuid(text);
/** The pod's own ids are not credentials: read around them. */
const UUID_INSIDE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TEMPLATE_ONLY = /^(\{\{[^{}]*\}\})+$/;
/** `release2026`, `2024edition`: a word with a short number is a name. */
const WORD_WITH_NUMBER = /^[A-Za-z]+\d{1,4}$|^\d{1,4}[A-Za-z]+$/;

/** A run of characters that reads as a generated credential, not as words. */
function looksLikeToken(run: string, minPart: number): boolean {
  return run
    .split(/[-_.:/+=~]/)
    .some(
      (part) =>
        part.length >= 32 ||
        (part.length >= minPart &&
          /\d/.test(part) &&
          /[A-Za-z]/.test(part) &&
          !WORD_WITH_NUMBER.test(part))
    );
}

/** A credential that says what it is by its own shape, anywhere in a text. */
const VENDOR_TOKENS: readonly RegExp[] = [
  /\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g,
  /\bAIza[\w-]{20,}/g,
  /\b(sk|pk|rk)[-_][\w-]{16,}/gi,
  /\b(ghp|gho|ghs|ghu|ghr|github_pat|glpat|shpat|whsec|hf|npm|dop_v1)[-_][\w-]{16,}/gi,
  /\bxox[abeprs]-[\w-]{10,}/gi,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bSG\.[\w-]{16,}\.[\w-]{16,}/g,
  /\bya29\.[\w-]{16,}/g,
];

// ── URLs ────────────────────────────────────────────────────────────────────

/** Query names whose values say nothing of who is calling. */
const PLAIN_QUERY =
  /^(page|per_page|page_size|pagesize|limit|offset|sort|order|format|lang|locale|v|version|fields|include|expand)$/i;
/** Hosts whose whole path is the credential (an incoming webhook). */
const HOOK_HOST =
  /(^|\.)(hooks\.slack\.com|hooks\.zapier\.com|maker\.ifttt\.com|webhook\.site|webhook\.office\.com|make\.com|integromat\.com|pipedream\.net)$/i;
/** The fixed words of such a path. */
const HOOK_WORD = /^(services|hooks|catch|api|webhooks?|trigger|with|key)$/i;
/** A path word after which what follows is a credential. */
const PATH_LEAD =
  /^(webhook\w*|hooks?|services|catch|incomingwebhook|key|token|secret|sig|signature|auth)$/i;

const decodeSafe = (v: string): string => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};

function maskPath(path: string, hookHost: boolean): string {
  let after = false;
  return path
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      const said = decodeSafe(segment);
      if (TEMPLATE_ONLY.test(said)) return segment;
      if (hookHost) return HOOK_WORD.test(said) ? segment : HIDDEN_MARK;
      if (after) return HIDDEN_MARK;
      if (PATH_LEAD.test(said)) {
        after = true;
        return segment;
      }
      const secret =
        isUuidText(said) ||
        (said.includes(":") && said.length >= 12) ||
        (said.length >= 24 && /\d/.test(said)) ||
        looksLikeToken(said, 8) ||
        maskTokens(said) !== said;
      return secret ? HIDDEN_MARK : segment;
    })
    .join("/");
}

function maskQuery(query: string): string {
  return query
    .split("&")
    .map((pair) => {
      if (!pair) return pair;
      const eq = pair.indexOf("=");
      if (eq < 0) return TEMPLATE_ONLY.test(pair) ? pair : HIDDEN_MARK;
      const name = decodeSafe(pair.slice(0, eq));
      const value = decodeSafe(pair.slice(eq + 1));
      if (value === "") return pair;
      const named = isSecretEntry(name, value, true);
      const plain =
        !named &&
        (TEMPLATE_ONLY.test(value) ||
          (PLAIN_QUERY.test(name) &&
            !looksLikeToken(value, 8) &&
            maskTokens(value) === value));
      return plain ? pair : `${pair.slice(0, eq + 1)}${HIDDEN_MARK}`;
    })
    .join("&");
}

/**
 * A URL without what it may carry of a secret: its sign-in part, every query
 * value but the plainly harmless ones, its fragment, and the parts of its
 * path that read as a credential. Templates stay: they name, they do not hold.
 */
export function maskUrl(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(
    url
  );
  if (!m) return url;
  const [, scheme, authority = "", path = "", query, fragment] = m;
  const at = authority.lastIndexOf("@");
  const host = at < 0 ? authority : authority.slice(at + 1);
  return [
    scheme,
    at < 0 ? host : `${HIDDEN_MARK}@${host}`,
    maskPath(path, HOOK_HOST.test(host.replace(/:\d+$/, ""))),
    query ? `?${maskQuery(query.slice(1))}` : "",
    fragment && fragment.length > 1 ? `#${HIDDEN_MARK}` : (fragment ?? ""),
  ].join("");
}

// ── Free text ───────────────────────────────────────────────────────────────

/** The names a `name: value` pair inside a TEXT is masked for. */
const TEXT_NAME =
  "[\\w.-]{0,40}?(?:token|secret|password|passwd|passphrase|passcode|private[_-]?key|api[_-]?key|apikey|access[_-]?key|credentials?|signature|authorization|cookie)[\\w-]{0,40}";
/** `name: value`, `name=value`, `"name":"value"`, and the same inside a JSON string. */
const TEXT_PAIR = new RegExp(
  `(${TEXT_NAME})((?:\\\\?["'])?\\s*[:=]\\s*)` +
    `(\\\\"[\\s\\S]*?\\\\"|"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s,;&]+)`,
  "gi"
);
/** `--token abc`: a flag that names a credential, and what it is given. */
const TEXT_FLAG =
  /(^|[^\w-])(--?[\w-]*(?:token|secret|password|passwd|key|auth|credential)[\w-]*[ \t]+)(?!-)\S+/gi;

function maskTokens(text: string): string {
  let said = text;
  for (const shape of VENDOR_TOKENS) said = said.replace(shape, HIDDEN_MARK);
  return said;
}

/** Whether what follows `Bearer` / `Basic` reads as a credential, not a word. */
const isSchemeCredential = (run: string): boolean =>
  run.length >= 24 ||
  /[\d._~+/=-]/.test(run) ||
  /[a-z][A-Z]|[A-Z]{2}[a-z]/.test(run);

/**
 * A text with every secret inside it replaced by the mark: a key block, an
 * `Authorization` or `Cookie` line, a URL's secret parts, a `name: value`
 * pair named after a credential, a Bearer or Basic credential, a token that
 * says what it is by its shape, and any long generated-looking run.
 */
export function maskText(text: string): string {
  const said = text
    .replace(
      /-----BEGIN [A-Z0-9 ]*KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*KEY(?: BLOCK)?-----|$)/g,
      HIDDEN_MARK
    )
    .replace(
      /\b((?:proxy-)?authorization\s*[:=]\s*)(?:[A-Za-z][\w-]*[ \t]+)?[^\s"',;]+/gi,
      `$1${HIDDEN_MARK}`
    )
    .replace(/\b((?:set-)?cookie\s*:\s*)[^\r\n"]+/gi, `$1${HIDDEN_MARK}`)
    .replace(/\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'<>`\\)\]]+/gi, maskUrl)
    .replace(TEXT_PAIR, (all, name: string, sep: string, value: string) => {
      const bare = value.replace(/^\\?["']|\\?["']$/g, "");
      if (bare === "" || bare === HIDDEN_MARK) return all;
      if (TOKEN_COUNT.test(name) && /^\d{1,7}$/.test(bare)) return all;
      const quote = /^\\?["']/.exec(value)?.[0] ?? "";
      return `${name}${sep}${quote}${HIDDEN_MARK}${quote}`;
    })
    .replace(TEXT_FLAG, `$1$2${HIDDEN_MARK}`)
    .replace(
      /\b(bearer|basic)([ \t]+)([\w.~+/=:-]{12,})/gi,
      (all, scheme: string, gap: string, run: string) =>
        isSchemeCredential(run) ? `${scheme}${gap}${HIDDEN_MARK}` : all
    );
  // A template names a value, it does not hold one: the last, widest rule
  // reads around it.
  return maskTokens(said)
    .split(/(\{\{[^{}]*\}\})/)
    .map((piece, i) =>
      i % 2 === 1
        ? piece
        : piece.replace(/[A-Za-z0-9_\-+/=.:~]{20,}/g, (run) =>
            looksLikeToken(run.replace(UUID_INSIDE, ""), 12) ? HIDDEN_MARK : run
          )
    )
    .join("");
}

// ── Values ──────────────────────────────────────────────────────────────────

/** Past this depth nothing is read: it is masked whole. */
const DEPTH_LIMIT = 6;

/** `a=1&token=x`: a form body, read pair by pair. */
const FORM_BODY = /^[\w.%[\]-]+=[^&\s]*(&[\w.%[\]-]+=[^&\s]*)+$/;

function maskForm(form: string): string {
  return form
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      const name = decodeSafe(pair.slice(0, eq));
      const value = decodeSafe(pair.slice(eq + 1).replace(/\+/g, " "));
      if (value === "") return pair;
      const shown =
        !isSecretEntry(name, value, true) && maskText(value) === value;
      return shown ? pair : `${pair.slice(0, eq + 1)}${HIDDEN_MARK}`;
    })
    .join("&");
}

/**
 * A string as it may be drawn. One that is a JSON object or list, or a form
 * body, is read like the object it is (its fields' names count); anything
 * else is read as a text. Unchanged when it holds no secret.
 */
export function maskString(value: string, depth = 0): string {
  if (depth > DEPTH_LIMIT) return HIDDEN_MARK;
  const said = value.trim();
  if (/^[[{]/.test(said)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(said);
    } catch {
      parsed = undefined;
    }
    if (parsed && typeof parsed === "object") {
      const masked = maskValue(parsed, "", depth + 1, true);
      return JSON.stringify(masked) === JSON.stringify(parsed)
        ? said
        : JSON.stringify(masked, null, said.includes("\n") ? 2 : undefined);
    }
  }
  if (FORM_BODY.test(said)) return maskForm(said);
  return maskText(said);
}

/**
 * Whether a masked text still says something: null when all that is left
 * around the mark is the scheme's own word ("Bearer •••").
 */
export function saidOrNull(masked: string): string | null {
  if (!masked.includes(HIDDEN_MARK)) return masked;
  const rest = masked
    .split(HIDDEN_MARK)
    .join(" ")
    .replace(/\b(bearer|basic|token|key|authorization)\b/gi, " ")
    .replace(/[\s:="'@/-]+/g, "");
  return rest === "" ? null : masked;
}

/** A flag that names a credential: the list item after it is one. */
const isSecretFlag = (v: unknown): boolean =>
  typeof v === "string" &&
  /^--?[\w-]+$/.test(v.trim()) &&
  isSecretEntry(v.trim().replace(/^-+/, ""), "", true);

/**
 * A stored value with every secret inside it replaced by the mark, to draw
 * as one text. `key`: the field it sits under; `nested`: inside a mapping.
 */
export function maskValue(
  value: unknown,
  key: string,
  depth = 0,
  nested = false
): unknown {
  if (value === null || value === undefined || typeof value === "boolean") {
    return value;
  }
  if (isSecretEntry(key, value, nested)) return HIDDEN_MARK;
  if (typeof value === "string") {
    const said = maskString(value, depth);
    return said === value.trim() ? value : said;
  }
  if (typeof value !== "object") return value;
  if (depth > DEPTH_LIMIT) return HIDDEN_MARK;
  if (Array.isArray(value)) {
    return value.map((v, i) =>
      i > 0 && isSecretFlag(value[i - 1]) && v !== null && v !== ""
        ? HIDDEN_MARK
        : maskValue(v, key, depth + 1, nested)
    );
  }
  if (isRow(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        maskValue(v, k, depth + 1, true),
      ])
    );
  }
  return HIDDEN_MARK;
}

/** The items of a list of plain values, each as it may be drawn. */
export function maskList(items: ReadonlyArray<string | number | boolean>) {
  return (maskValue([...items], "") as unknown[]).map((v) =>
    typeof v === "string" ? (saidOrNull(v) ?? HIDDEN_MARK) : String(v)
  );
}
