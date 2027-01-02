/**
 * The frame a stored HTML page runs in: its sandbox, its Content Security
 * Policy, its size cap, and the wrapping that puts the policy FIRST.
 */

import { CELL_BRIDGE_SDK } from "./sdk.js";
import { CELL_FRAME_LINK_DOOR } from "./frame-links.js";
import { CELL_FRAME_CHANNEL_SCRIPT } from "./frame-channel.js";
import { CELL_FRAME_HOTKEY_SCRIPT } from "./frame-hotkeys.js";
import { frameExternalOrigins } from "./external-origins.js";
import { frameTokensWithBrand } from "./surface-context.js";

/**
 * The iframe `sandbox` value, exactly. Scripts run; nothing else is granted:
 * NEVER `allow-same-origin` (the frame would share the console's origin, its
 * cookies and storage, and could reach into the parent), `allow-forms`,
 * `allow-popups`, `allow-modals` or `allow-top-navigation*`.
 */
export const CELL_FRAME_SANDBOX = "allow-scripts";

export { CELL_FRAME_MAX_BYTES, htmlByteLength } from "./frame-size.js";

/**
 * THE frame policy (decision R3, 3 Nov 2026: one policy everywhere, the
 * desktop's). Every frame that runs stored code, on every client, reads it
 * from here: a stored HTML page (pod admin's `html-frame`, the web and desktop
 * srcdoc frames) and, through `buildCellModuleFrameCsp`, a module cell whose
 * React and kit the host supplies as `blob:` modules (ViewFrame).
 *
 * No remote origin, for anything: no script CDN, no font or style host, no
 * image host. What a page needs it carries inline; what a cell needs the host
 * supplies (React, react-dom, the JSX runtimes, `@synap/kit`). Until 3 Nov this
 * leaf allowed three script CDNs and Google Fonts while the desktop allowed
 * none, so one page ran in pod admin and was refused on the desktop.
 * `frameNetworkLoads` says which stored pages that change stops.
 *
 * It is the desktop's `SRCDOC_CSP` plus an explicit `frame-src 'none'`
 * (which `default-src 'none'` already implies): a host adopting it only
 * tightens.
 */
export const CELL_FRAME_CSP_DIRECTIVES: ReadonlyArray<
  readonly [directive: string, sources: string]
> = [
  ["default-src", "'none'"],
  ["script-src", "'unsafe-inline'"],
  ["style-src", "'unsafe-inline'"],
  ["img-src", "data: blob:"],
  ["font-src", "data:"],
  // The page has NO network path of its own: every read goes through the
  // host bridge (postMessage), answered with the viewer's own permissions.
  ["connect-src", "'none'"],
  ["form-action", "'none'"],
  // base-uri has no default-src fallback: absent, a page could re-point
  // every relative URL with a <base> tag.
  ["base-uri", "'none'"],
  ["frame-src", "'none'"],
];

/** The Content-Security-Policy value the frame's `<meta>` carries. */
export function buildCellFrameCsp(): string {
  return CELL_FRAME_CSP_DIRECTIVES.map(([d, s]) => `${d} ${s}`).join("; ");
}

/**
 * The same policy for a page being PRINTED: no script at all, and pictures
 * only as `data:`. Paper needs nothing else.
 */
export function buildPrintedPageCsp(): string {
  return CELL_FRAME_CSP_DIRECTIVES.map(([d, s]) => {
    if (d === "script-src") return `${d} 'none'`;
    if (d === "img-src") return `${d} data:`;
    return `${d} ${s}`;
  }).join("; ");
}

/**
 * The same policy for a MODULE cell (ViewFrame): the host decodes React, the
 * kit and the cell's own module into `blob:` URLs inside the frame, so
 * `script-src` and `connect-src` add `blob:` (Chromium counts an `import()` of
 * a module URL as a connect). An approved cell's `externalHosts` are added to
 * `connect-src` and `img-src`, and to nothing else. Never a remote script
 * origin. Every other directive is `CELL_FRAME_CSP_DIRECTIVES`, unchanged.
 *
 * `media`: the cell plays a video or a sound it is handed (`files.media`),
 * so `media-src blob:` is added. Only for an installed cell of Synap's own
 * bundle (`cellPlaysMedia`), never for every frame: a `blob:` can hold a
 * playlist (HLS) that names addresses, and whether Safari holds those to this
 * policy is not known, so code nobody vouches for is not given the way.
 */
export function buildCellModuleFrameCsp(
  externalHosts: readonly string[] = [],
  options: { media?: boolean } = {}
): string {
  const hosts = frameExternalOrigins(externalHosts);
  const extra = hosts.length > 0 ? ` ${hosts.join(" ")}` : "";
  const directives = CELL_FRAME_CSP_DIRECTIVES.map(([d, s]) => {
    if (d === "script-src") return `${d} blob: ${s}`;
    if (d === "img-src") return `${d} ${s}${extra}`;
    if (d === "connect-src") return `${d} blob:${extra}`;
    return `${d} ${s}`;
  });
  if (options.media) directives.push("media-src blob:");
  return directives.join("; ");
}

/**
 * What a host may ask of the frame beyond the shared policy. OFF by default,
 * so a host that does not handle the message keeps its frame as it was.
 */
export interface CellFrameOptions {
  /**
   * Hand a clicked link to the host (`synap:navigate`, `frame-links.ts`)
   * instead of letting it navigate the frame itself. Only a host that listens
   * for the message may ask for this: otherwise its links go nowhere.
   */
  links?: boolean;
  /**
   * Hand the command bar's chord (⌘K / Ctrl+K) to the host (`synap:hotkey`,
   * `frame-hotkeys.ts`) instead of letting the frame keep it. Only a host
   * that opens its bar on the message may ask for this.
   */
  hotkeys?: boolean;
  /**
   * The host's design tokens, as CSS (`frameTokensCss`): written as the
   * frame's first `<style>`, so a page draws with `var(--synap-…)` in the
   * reader's theme and its own styles still win. The policy names no style
   * host (decision R3), so a page cannot link a stylesheet: the host hands
   * the tokens in.
   */
  tokens?: string;
  /**
   * The project's brand, as CSS (`SurfaceContext.brand.css`, built by the pod
   * with `brandFrameCss`): written right after the host's tokens in the same
   * `<style>` (`frameTokensWithBrand`), so the brand's values win where it
   * sets one and the host's stay everywhere else.
   */
  brand?: string | null;
  /**
   * The person's theme, as CSS (`themeFrameCss`): written between the host's
   * tokens and the brand (`frameTokensWithBrand`), so the reader's own look
   * wins over Synap's values and a project's brand still wins over it.
   */
  themeCss?: string | null;
}

/**
 * The page's base when it wears the host's theme: the reader's surface behind
 * it, the reader's text colour and body font. The host owns the frame, the
 * author owns the content: `:where()` has no specificity, so ANY rule the
 * author writes on `html` (or a later `*` rule) wins, and a `body` the author
 * paints keeps its own colour over this one.
 *
 * Until 7 Dec 2026 a page that did as the skill said (`body { background:
 * transparent; color: var(--synap-…) }`) had nothing behind it: pod admin
 * painted the frame white, so in the dark console its pale token text sat on
 * white (diagnosis 906929e9-7620-4ad7-af76-7fca174cc56b, section 3a).
 */
export const CELL_FRAME_THEMED_BASE =
  ":where(html){background:var(--synap-background);color:var(--synap-color);font-family:var(--synap-font-body)}";

/**
 * Whether a page draws with the host's tokens (`var(--synap-…)`): the cue
 * that it was written to wear the reader's theme. A page that reads no token
 * was written for a browser's plain white page and is framed as it always was.
 */
export function frameUsesTokens(html: string): boolean {
  return /var\(\s*--synap-/i.test(html);
}

/**
 * The block injected ahead of everything the author wrote: the policy, the
 * tokens (and the themed base, `themed`), the reply channel
 * (`frame-channel.ts`: it says hello before any other script runs), the SDK,
 * and the link and hotkey doors when asked.
 *
 * `themed`: write {@link CELL_FRAME_THEMED_BASE} after the tokens. Only with
 * tokens: a base with no token values would paint nothing honest.
 * `wrapHtmlForFrame` sets it for a page that reads the tokens.
 */
export function cellFrameHeadBlock(
  options: CellFrameOptions = {},
  themed = false
): string {
  // `<\/` is the same text to CSS, and cannot end the element.
  const tokens = frameTokensWithBrand(
    options.tokens ?? "",
    options.brand,
    options.themeCss
  );
  return (
    `<meta http-equiv="Content-Security-Policy" content="${buildCellFrameCsp()}">` +
    (tokens ? `<style data-synap-tokens>${tokens}</style>` : "") +
    (tokens && themed
      ? `<style data-synap-base>${CELL_FRAME_THEMED_BASE}</style>`
      : "") +
    `<script>${CELL_FRAME_CHANNEL_SCRIPT}</script>` +
    `<script>${CELL_BRIDGE_SDK}</script>` +
    (options.links ? `<script>${CELL_FRAME_LINK_DOOR}</script>` : "") +
    (options.hotkeys ? `<script>${CELL_FRAME_HOTKEY_SCRIPT}</script>` : "")
  );
}

/** The token names a frame receives: the design tokens' own prefix. */
export const FRAME_TOKEN_PREFIX = "--synap-";

/**
 * The slice of a CSS rule read here: a style rule (`style`, the names it
 * declares) or a group of rules (`cssRules`: a media, supports or layer
 * block). Any other rule has neither and is passed over.
 */
interface FrameTokenRule {
  readonly style?: ArrayLike<string>;
  readonly cssRules?: ArrayLike<unknown>;
}

/** The slice of a stylesheet read here (a `CSSStyleSheet`). */
interface FrameTokenSheet {
  readonly cssRules: ArrayLike<unknown>;
}

/**
 * The host's design tokens as CSS for a frame (`CellFrameOptions.tokens`):
 * every `--synap-*` custom property the host's stylesheets declare, with the
 * value the host computes for it NOW (`computed`, the host element's computed
 * style). So a page gets the reader's theme (light, dark, a theme overlay)
 * with no copy of the token files: the values are the ones the host draws
 * with. Empty when the host declares none.
 *
 * A stylesheet the host cannot read (another origin's) declares no token of
 * ours and is passed over.
 */
export function frameTokensCss(
  sheets: ArrayLike<FrameTokenSheet>,
  computed: { getPropertyValue(name: string): string }
): string {
  const names = new Set<string>();
  const walk = (rules: ArrayLike<unknown>) => {
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i] as FrameTokenRule | null | undefined;
      if (!rule) continue;
      if (rule.style) {
        for (let j = 0; j < rule.style.length; j += 1) {
          const name = rule.style[j]!;
          if (name.startsWith(FRAME_TOKEN_PREFIX)) names.add(name);
        }
      }
      if (rule.cssRules) walk(rule.cssRules);
    }
  };
  for (let i = 0; i < sheets.length; i += 1) {
    let rules: ArrayLike<unknown>;
    try {
      rules = sheets[i]!.cssRules;
    } catch {
      continue;
    }
    walk(rules);
  }
  const declarations: string[] = [];
  for (const name of names) {
    const value = computed.getPropertyValue(name).trim();
    if (value) declarations.push(`${name}:${value}`);
  }
  return declarations.length > 0 ? `:root{${declarations.join(";")}}` : "";
}

const LEADING_DOCTYPE = /^(\uFEFF?\s*<!doctype[^>]*>)/i;

/**
 * The page as the frame's `srcdoc`: the policy `<meta>` and the SDK FIRST,
 * before any byte the author wrote — only a leading `<!doctype>` stays ahead
 * of them, so the page keeps its rendering mode.
 *
 * Why not "after `<head>`": a search for the author's `<head>` can be fooled
 * (`<!-- <head> -->` before the real one would put the policy in a comment).
 * Writing it first needs no parsing: the HTML parser opens `<html>` and
 * `<head>` for the `<meta>` itself, so the policy is the head's first child
 * and governs everything after it; the author's own `<html>` attributes are
 * merged onto that element and their `<head>` tag is ignored, as the parser
 * always does. A page with no `<head>` (a fragment) gets the same.
 *
 * A policy cannot be loosened from below: a second CSP the page declares is
 * enforced IN ADDITION (both must allow), and removing our `<meta>` from the
 * DOM does not lift a policy already in force.
 *
 * A page that draws with the host's tokens (`frameUsesTokens`) also gets the
 * themed base (`CELL_FRAME_THEMED_BASE`) when the host hands its tokens in;
 * any other page is framed byte for byte as before.
 */
export function wrapHtmlForFrame(
  html: string,
  options: CellFrameOptions = {}
): string {
  const doctype = LEADING_DOCTYPE.exec(html);
  const head = cellFrameHeadBlock(options, frameUsesTokens(html));
  if (!doctype) return head + html;
  const lead = doctype[1]!;
  return lead + head + html.slice(lead.length);
}
