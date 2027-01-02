/**
 * WHAT A TOOL RECOGNISES (design 0d156604): a verb's own declaration of the
 * act it offers for something a person typed, and the shapes it can name.
 *
 *   "offer": { "text": "Find this domain", "input": "name", "accepts": "hostname" }
 *
 * The palette knows no tool by name: a verb offers itself by declaring this,
 * beside its `parameters`, which it never changes. A LINK declares nothing
 * here: a reader's `urls` (`@synap-core/types/url-read`) already do.
 *
 * `text` is the row's words ONLY. Where the person says yes (a form's title,
 * a review card) the verb's own name is shown: an `offer` may change with no
 * new approval, so its words must never stand in for the act.
 *
 * Pure and dependency-free.
 */

/** The shapes an offer may accept. A link is not one: see `urls`. */
export const OFFER_SHAPES = ["hostname", "email"] as const;
export type OfferShape = (typeof OFFER_SHAPES)[number];

/** The most characters of an offer's words. */
export const OFFER_TEXT_MAX = 40;

/** A verb's stored offer (`skills.offer`). */
export type VerbOffer = {
  /** The row's words. */
  text: string;
  /** The verb's parameter the typed text fills. */
  input: string;
  accepts: OfferShape;
};

/**
 * An offer as the pod keeps it: with the catalog its package came from, written
 * by the installer, never read from the package. `synap` = Synap's official
 * catalog (`OFFICIAL_SOURCE_ID`), another id = a catalog added on this pod,
 * null = a definition applied by hand.
 */
export type StoredVerbOffer = VerbOffer & { source: string | null };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Control, format (bidi marks, zero-width) and line-separator characters. */
const UNSAFE_TEXT_RE = /[\p{C}\p{Zl}\p{Zp}]/u;

/** One declared parameter, from either dialect of a verb's `parameters`. */
export interface DeclaredInput {
  name: string;
  /** Its type word; null when the declaration names none it can read. */
  type: string | null;
  required: boolean;
}

/**
 * The parameters a verb declares, from JSON Schema (`{type:"object",
 * properties}`) or the shorthand type map (`{ name: "string?" }`).
 */
export function declaredInputs(parameters: unknown): DeclaredInput[] {
  if (!isRecord(parameters)) return [];
  if (parameters.type === "object" && isRecord(parameters.properties)) {
    const required = Array.isArray(parameters.required)
      ? parameters.required
      : [];
    return Object.entries(parameters.properties).map(([name, raw]) => ({
      name,
      type: isRecord(raw) && typeof raw.type === "string" ? raw.type : null,
      required: required.includes(name),
    }));
  }
  return Object.entries(parameters).map(([name, raw]) => {
    if (typeof raw !== "string") return { name, type: null, required: true };
    const optional = raw.endsWith("?");
    return {
      name,
      type: optional ? raw.slice(0, -1) : raw,
      required: !optional,
    };
  });
}

/**
 * A declared `offer`, or null when it cannot work: words that are empty, too
 * long or carry hidden characters, a shape this pod does not know, or an
 * input that is not a text parameter of the verb. Null, never a refusal: a
 * later package may name a shape an older pod has not learned, and it must
 * still install there.
 */
export function readVerbOffer(
  raw: unknown,
  parameters: unknown
): VerbOffer | null {
  if (!isRecord(raw)) return null;
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (!text || text.length > OFFER_TEXT_MAX || UNSAFE_TEXT_RE.test(text))
    return null;
  const accepts = OFFER_SHAPES.find((s) => s === raw.accepts);
  if (!accepts) return null;
  const input = declaredInputs(parameters).find((p) => p.name === raw.input);
  if (!input || input.type !== "string") return null;
  return { text, input: input.name, accepts };
}

// ── What was typed ──────────────────────────────────────────────────────────

/** The longest text read as one shape (the Library's own limit for a link). */
export const LONELY_SHAPE_MAX_CHARS = 4000;

/**
 * The whole typed text when it is ONE thing with a shape, nothing around it.
 * `link` keeps the bar's rule (`lonelyLinkOf`): an http(s) address written
 * with its scheme; it carries its `hostname` too when it names a site and
 * nothing in it.
 */
export type LonelyShape =
  | { kind: "link"; url: string; hostname: string | null }
  | { kind: "hostname"; hostname: string }
  | { kind: "email"; email: string };

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** Two labels or more, the last one letters (or punycode): never an IP or `localhost`. */
const HOSTNAME_RE = new RegExp(
  `^(?:${LABEL}\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$`
);
const EMAIL_LOCAL_RE = /^[^\s@"<>(),:;[\]\\]{1,64}$/;

/** A site's name as a tool takes it: lower case, no `www.`; null when it is not one. */
function hostnameOf(host: string): string | null {
  const name = host.toLowerCase().replace(/^www\.(?=.*\.)/, "");
  return name.length <= 253 && HOSTNAME_RE.test(name) ? name : null;
}

/** An international name in its ASCII form, as a browser would write it. */
function asciiHost(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return null;
  }
}

export function lonelyShapeOf(typed: string): LonelyShape | null {
  const text = typed.trim();
  if (!text || text.length > LONELY_SHAPE_MAX_CHARS || /\s/.test(text))
    return null;
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (!url.hostname) return null;
    const bare =
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.port &&
      !url.username &&
      !url.password;
    return {
      kind: "link",
      url: text,
      hostname: bare ? hostnameOf(url.hostname) : null,
    };
  }
  const at = text.lastIndexOf("@");
  if (at !== -1) {
    const local = text.slice(0, at);
    const host = /^[^/?#:@\\]+$/.test(text.slice(at + 1))
      ? asciiHost(text.slice(at + 1))
      : null;
    return EMAIL_LOCAL_RE.test(local) && host && HOSTNAME_RE.test(host)
      ? { kind: "email", email: `${local}@${host}` }
      : null;
  }
  // A site written without its scheme; one trailing slash is still only a site.
  const bare = text.replace(/\/$/, "");
  if (!/^[^/?#:@\\]+$/.test(bare)) return null;
  const host = asciiHost(bare);
  const hostname = host ? hostnameOf(host) : null;
  return hostname ? { kind: "hostname", hostname } : null;
}

/** The text a shape gives an offer that accepts `accepts`; null when it does not fit. */
export function offerValueOf(
  shape: LonelyShape,
  accepts: OfferShape
): string | null {
  if (accepts === "email") return shape.kind === "email" ? shape.email : null;
  return shape.kind === "email" ? null : shape.hostname;
}

// ── What the pod answers ────────────────────────────────────────────────────

/** The most tool rows one typed text gets. */
export const PALETTE_ACTS_MAX = 3;

/** One tool row of the palette (`palette.acts`). At most one per tool. */
export type PaletteAct =
  | {
      kind: "offer";
      /** The verb it runs (`run_capability`). */
      verbId: string;
      /** The row's words, the package's own. NEVER shown where the person says yes. */
      text: string;
      /** The approved verb's own name, made by the pod from its id. */
      name: string;
      /** The tool's name: its package's, which a package chooses itself. */
      tool: string;
      /**
       * The catalog the package came from, as the pod recorded it at install:
       * `synap` = official, another id = a catalog added on this pod, null =
       * applied by hand. Named beside `tool` in the form.
       */
      publisher: string | null;
      /** The parameter the typed text fills, and the text as the verb takes it. */
      input: string;
      value: string;
      /** The verb does not declare itself a read: the row says that it writes. */
      writes: boolean;
      /**
       * `now` = choosing the row may run it: it only reads, needs nothing
       * else, is not metered, and its package is from the official catalog.
       * `form` = it opens the form first. Any other package's word that it
       * only reads is not taken: its row never sends what was typed.
       */
      start: "now" | "form";
    }
  | {
      /**
       * A reader of the pasted link. It runs through the ONE url-reader door:
       * the `web.read` verb with `{ [input]: value, reader: verbId }` (that
       * verb's own approval and billing gates apply). `library.readWith` is
       * for items already kept, not for a link.
       */
      kind: "read_link";
      verbId: string;
      /** The parameter the link fills (`url`), and the link as the pod read it. */
      input: string;
      value: string;
      name: string;
      tool: string;
      /** The catalog its package came from, as an offer's `publisher`. */
      publisher: string | null;
      /** It runs on the person's own account with the tool. */
      billed: boolean;
      /**
       * `now` = choosing the row may hand it the link: its package is from the
       * official catalog. `form` = the form opens first, with the tool and its
       * `publisher` named.
       */
      start: "now" | "form";
    }
  | {
      /** An installed tool that would fit, but is off or not connected. */
      kind: "turn_on";
      tool: string;
      need: "enable" | "connect";
      /** The tool's own page on the pod; absent when it has none. */
      url?: string;
    };

/** What `palette.acts` answers. No shape typed: `shape` null, no act. */
export interface PaletteActsAnswer {
  shape: LonelyShape["kind"] | null;
  acts: PaletteAct[];
}
