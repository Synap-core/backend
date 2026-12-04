/**
 * The BRAND CARD: a few lines that tell an agent its project's brand at session
 * start, so it never has to go looking (founder, 4 Dec 2026, option A).
 *
 * Two readers, one card:
 *   - `synap_orient` returns it as `brand` for the project in focus
 *     (`readOrientBrand`);
 *   - `GET /brand/kit` returns it as `card`, which the Intelligence Service
 *     appends to the brand block of in-pod agents (`brandCardFor`).
 *
 * The card is a RENDERING of the brand door's own output: the `json`,
 * `synap-css` and `dtcg` renders of exactly the rows `resolveBrand` chose
 * (`exportResolvedBrandKit`). It stores nothing and copies no value anywhere.
 *
 * Only a PROJECT's own brand gets a card. No project, or a brand that was not
 * resolved for the project (`resolvedVia !== "project"`), gives no card: some
 * repos and sites keep their own branding outside the pod by founder decision,
 * so the pod's default brand must never be handed to them.
 *
 * The card stays under {@link BRAND_CARD_MAX_CHARS}: orient has a fit budget.
 * Over it, the sonic logo line (the long one: two devbox paths) becomes a
 * pointer to the kit's `dtcg`; every other part is clipped per value, so the
 * cap always holds.
 */
import { db, eq, and, focusSessions } from "@synap/database";
import {
  BRAND_KIT_FORMATS,
  type BrandKitSourceEntity,
  type BrandResolution,
} from "@synap-core/types/brand-kit";

import { getAgentFocusProjectId } from "../agent-identity-service.js";
import { readLibraries } from "../libraries/read.js";
import { exportResolvedBrandKit, resolveBrand } from "./brand-kit-service.js";

/** The card's ceiling, in characters. */
export const BRAND_CARD_MAX_CHARS = 600;

/** How long orient waits for the card before saying it is unavailable. */
export const BRAND_CARD_TIMEOUT_MS = 2_500;

/** The item kind of a brand-asset library (`synap_search_library`). */
const BRAND_ASSET_KIND = "brand-asset";

/** At most this many sonic logo parts (sting, resolve, …). */
const SONIC_PARTS_MAX = 3;

/** A sonic logo value longer than this is not a path: never rendered. */
const SONIC_PATH_MAX = 300;

/** The sonic logo line when the paths would break the cap. */
export const SONIC_POINTER =
  "Sonic logo: its paths are in the kit's dtcg (sound.sonic-logo)";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One line, clipped with "…": every value here reaches a prompt. */
function oneLine(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const line = v.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/** The first family of a CSS font stack (`Fraunces, Georgia, serif` → `Fraunces`). */
function firstFamily(stack: unknown): string {
  const first = oneLine(stack, 200).split(",")[0] ?? "";
  return first.replace(/^["']|["']$/g, "").trim();
}

interface KitJson {
  identity?: { name?: unknown };
  colors?: Array<{ role?: unknown; hex?: unknown }>;
  fonts?: Array<{ role?: unknown; family?: unknown }>;
}

export interface BrandCardInput {
  /** Exactly the rows `resolveBrand` chose. */
  kitSource: BrandKitSourceEntity[];
  /** The chosen `brand-identity` entity. */
  brandIdentityId: string;
  /** The brand-asset library to search, when one is known. */
  assetLibraryId?: string | null;
}

/**
 * PURE: the card text from the brand door's renders. Null when the kit names
 * nothing an agent could use (no name, colour, font or sound).
 */
export function buildBrandCard(input: BrandCardInput): string | null {
  const render = (f: "json" | "synap-css" | "dtcg") =>
    parseJson(exportResolvedBrandKit(input.kitSource, f).content);
  const kit = render("json") as KitJson;
  const css = render("synap-css");
  const dtcg = render("dtcg");
  const dark = obj(css.dark);
  const light = obj(css.light);
  const vars = obj(css.vars);
  const v = (mode: Record<string, unknown>, name: string) =>
    oneLine(mode[`--synap-${name}`] ?? vars[`--synap-${name}`], 40);

  const lines: string[] = [];
  const name = oneLine(kit.identity?.name, 80);
  if (name) lines.push(`Brand: ${name}`);

  // Colours: the token set's grounds and primary per mode, else the kit's
  // colour rows by role.
  const colours: string[] = [];
  const darkGround = v(dark, "background");
  const lightGround = v(light, "background");
  if (darkGround && darkGround === lightGround) {
    colours.push(`Ground: ${darkGround}.`);
  } else if (darkGround || lightGround) {
    const grounds = [
      darkGround && `dark ${darkGround}`,
      lightGround && `light ${lightGround}`,
    ].filter(Boolean);
    colours.push(`Grounds: ${grounds.join(", ")}.`);
  } else {
    const rows = (kit.colors ?? []).filter((c) => c.role === "background");
    const hexes = rows.map((c) => oneLine(c.hex, 12)).filter(Boolean);
    if (hexes.length) colours.push(`Grounds: ${hexes.slice(0, 2).join(", ")}.`);
  }
  const darkPrimary = v(dark, "primary");
  const lightPrimary = v(light, "primary");
  const primary =
    darkPrimary || lightPrimary
      ? `${darkPrimary || lightPrimary}${darkPrimary && lightPrimary && lightPrimary !== darkPrimary ? ` (light ${lightPrimary})` : ""}`
      : oneLine((kit.colors ?? []).find((c) => c.role === "primary")?.hex, 12);
  if (primary) colours.push(`Primary: ${primary}`);
  if (colours.length) lines.push(colours.join(" "));

  // Fonts: the kit's font rows by role, else the token set's stacks.
  const font = (role: "heading" | "body") =>
    oneLine((kit.fonts ?? []).find((f) => f.role === role)?.family, 40) ||
    oneLine(firstFamily(vars[`--synap-font-${role}`]), 40);
  const heading = font("heading");
  const body = font("body");
  const fonts = [heading && `heading ${heading}`, body && `body ${body}`]
    .filter(Boolean)
    .join(", ");
  if (fonts) lines.push(`Fonts: ${fonts}`);

  // The sonic logo: each part's name and devbox path, never bytes.
  const sonic = obj(obj(dtcg.sound)["sonic-logo"]);
  const parts = Object.entries(sonic)
    .filter(([k]) => !k.startsWith("$"))
    .map(([k, t]) => [k, obj(t).$value] as const)
    .filter(
      (e): e is readonly [string, string] =>
        typeof e[1] === "string" &&
        e[1].trim() !== "" &&
        e[1].length <= SONIC_PATH_MAX &&
        !/^data:/i.test(e[1].trim())
    )
    .slice(0, SONIC_PARTS_MAX)
    .map(([k, path]) => `${oneLine(k, 20)} ${oneLine(path, SONIC_PATH_MAX)}`);
  const sonicLine = parts.length ? `Sonic logo: ${parts.join(" · ")}` : null;

  if (!lines.length && !sonicLine) return null;

  const library = input.assetLibraryId ?? null;
  const more =
    `More: kit formats ${BRAND_KIT_FORMATS.join("|")}` +
    (library && library === input.brandIdentityId
      ? `; brand + asset library (search_library): ${library}`
      : `${library ? `; asset library (search_library): ${library}` : ""}; brand: ${input.brandIdentityId}`);

  const card = (sonicPart: string | null) =>
    [...lines, ...(sonicPart ? [sonicPart] : []), more].join("\n");
  const whole = card(sonicLine);
  if (whole.length <= BRAND_CARD_MAX_CHARS) return whole;
  const pointed = card(sonicLine ? SONIC_POINTER : null);
  return pointed.length <= BRAND_CARD_MAX_CHARS
    ? pointed
    : `${pointed.slice(0, BRAND_CARD_MAX_CHARS - 1)}…`;
}

/**
 * The brand-asset library of a brand: the identity itself when it wears the
 * library role for brand assets. A failed read gives none (the card still
 * names the brand entity); it never fails the card.
 */
async function assetLibraryOf(
  userId: string,
  brandIdentityId: string
): Promise<string | null> {
  try {
    const [row] = await readLibraries({
      userId,
      ids: [brandIdentityId],
      itemKinds: [BRAND_ASSET_KIND],
    });
    return row?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * The card for a resolution the brand door already made, or null when it is
 * not a project's own brand. Used by `GET /brand/kit` (`card`).
 */
export async function brandCardFor(args: {
  userId: string;
  resolution: BrandResolution;
  kitSource: BrandKitSourceEntity[];
}): Promise<string | null> {
  const { resolution } = args;
  if (!resolution.ok || resolution.resolvedVia !== "project") return null;
  return buildBrandCard({
    kitSource: args.kitSource,
    brandIdentityId: resolution.brandIdentityId,
    assetLibraryId: await assetLibraryOf(
      args.userId,
      resolution.brandIdentityId
    ),
  });
}

/** Where the project of the card came from. */
export type BrandCardProjectSource = "orient" | "session" | "focus";

/**
 * The project in focus for orient's card: the `projectId` orient was given,
 * else the project of the caller's session, else the agent's project focus.
 * Never guessed from a workspace. Null = no project, so no card.
 */
export async function brandCardProject(args: {
  userId: string;
  projectId?: string | null;
  sessionId?: string | null;
  agentUserId?: string | null;
}): Promise<{ projectId: string; from: BrandCardProjectSource } | null> {
  if (args.projectId && UUID_RE.test(args.projectId)) {
    return { projectId: args.projectId, from: "orient" };
  }
  if (args.sessionId && UUID_RE.test(args.sessionId)) {
    const [row] = await db
      .select({ projectId: focusSessions.projectId })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, args.sessionId),
          eq(focusSessions.userId, args.userId)
        )
      )
      .limit(1);
    if (row?.projectId) return { projectId: row.projectId, from: "session" };
  }
  if (args.agentUserId) {
    const focus = await getAgentFocusProjectId(args.agentUserId);
    if (focus && UUID_RE.test(focus))
      return { projectId: focus, from: "focus" };
  }
  return null;
}

/** Orient's `brand` block. */
export type OrientBrand =
  | { projectId: string; from: BrandCardProjectSource; card: string }
  | { projectId: string | null; unavailable: string };

export const BRAND_CARD_UNAVAILABLE =
  "The brand could not be read this time: do not treat it as no brand; read the brand kit before inventing brand values.";

/**
 * Orient's `brand` block: the card for the project in focus, or undefined
 * when there is no project or the project has no brand of its own. A failed
 * or slow read says so (`unavailable`), never "no brand".
 */
export async function readOrientBrand(args: {
  userId: string;
  projectId?: string | null;
  sessionId?: string | null;
  agentUserId?: string | null;
  timeoutMs?: number;
}): Promise<OrientBrand | undefined> {
  let project: Awaited<ReturnType<typeof brandCardProject>> = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = async (): Promise<OrientBrand | undefined> => {
    project = await brandCardProject(args);
    if (!project) return undefined;
    const { resolution, kitSource } = await resolveBrand({
      userId: args.userId,
      projectId: project.projectId,
    });
    const card = await brandCardFor({
      userId: args.userId,
      resolution,
      kitSource,
    });
    return card
      ? { projectId: project.projectId, from: project.from, card }
      : undefined;
  };
  try {
    const result = await Promise.race([
      read(),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(
          () => resolve("timeout"),
          args.timeoutMs ?? BRAND_CARD_TIMEOUT_MS
        );
      }),
    ]);
    if (result !== "timeout") return result;
  } catch {
    // Fall through: a failed read is reported, never folded into "no brand".
  } finally {
    if (timer) clearTimeout(timer);
  }
  const p = project as Awaited<ReturnType<typeof brandCardProject>>;
  return {
    projectId: p?.projectId ?? null,
    unavailable: BRAND_CARD_UNAVAILABLE,
  };
}
